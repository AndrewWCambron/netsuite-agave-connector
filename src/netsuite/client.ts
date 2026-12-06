import { randomBytes } from 'node:crypto';
import type { Logger } from '../lib/logger.js';
import { buildAuthorizationHeader, type NetSuiteCredentials } from './auth.js';
import { DeadlineExceededError, NETWORK_ERROR_STATUS, NetSuiteError, parseNetSuiteError } from './errors.js';
import { DEFAULT_RETRY, withRetry } from './retry.js';
import { semaphoreFor, type Semaphore } from './semaphore.js';
import type { SuiteQLPage } from './types.js';

export interface NetSuiteClientOptions {
  baseUrl: string;
  credentials: NetSuiteCredentials;
  maxConcurrency: number;
  fetch?: typeof fetch;
  nonce?: () => string;
  now?: () => number;
  logger: Logger;
  /** Epoch ms after which no call or retry is started (the request budget). */
  deadline?: number;
  retry?: { attempts?: number; baseMs?: number; capMs?: number; sleep?: (ms: number) => Promise<void>; random?: () => number };
  /** Defaults to the per-account semaphore for this Lambda instance. */
  semaphore?: Semaphore;
}

const SUITEQL_PATH = '/services/rest/query/v1/suiteql';
const RECORD_PATH = '/services/rest/record/v1';
export const SUITEQL_MAX_LIMIT = 1000;

const RECORD_TYPE = /^[A-Za-z][A-Za-z0-9_]*$/;
/** An internal ID, or `eid:<externalId>` (NetSuite REST addresses records by external ID this way). */
const RECORD_ID = /^(\d+|eid:[A-Za-z0-9._:-]{1,128})$/;

interface RawSuiteQLResponse {
  items?: Array<Record<string, unknown>>;
  hasMore?: boolean;
  totalResults?: number;
  offset?: number;
  count?: number;
}

function assertRecordRef(type: string, id?: string): void {
  if (!RECORD_TYPE.test(type)) throw new TypeError(`Invalid NetSuite record type: ${JSON.stringify(type)}`);
  if (id !== undefined && !RECORD_ID.test(id)) throw new TypeError(`Invalid NetSuite internal ID: ${JSON.stringify(id)}`);
}

/** NetSuite account IDs are uppercase with '_' (TSTDRV123_SB1); hostnames use lowercase and '-'. */
export function baseUrlFor(accountId: string, override: string | null): string {
  if (override !== null && override !== '') return override.replace(/\/+$/, '');
  return `https://${accountId.toLowerCase().replace(/_/g, '-')}.suitetalk.api.netsuite.com`;
}

export class NetSuiteClient {
  readonly stats = { calls: 0, totalMs: 0 };

  private readonly fetchFn: typeof fetch;
  private readonly nonce: () => string;
  private readonly now: () => number;
  private readonly semaphore: Semaphore;
  private readonly baseUrl: string;

  constructor(private readonly opts: NetSuiteClientOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.nonce = opts.nonce ?? (() => randomBytes(16).toString('hex'));
    this.now = opts.now ?? Date.now;
    this.semaphore = opts.semaphore ?? semaphoreFor(opts.credentials.accountId, opts.maxConcurrency);
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  }

  /**
   * One SuiteQL page. `columns` lists the selected column names (lowercase); any the
   * response omitted (NetSuite drops nulls) are set to null.
   */
  async suiteql<T>(query: string, page: { limit: number; offset: number }, columns?: readonly string[]): Promise<SuiteQLPage<T>> {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > SUITEQL_MAX_LIMIT) {
      throw new RangeError(`SuiteQL limit must be 1..${SUITEQL_MAX_LIMIT}`);
    }
    if (!Number.isInteger(page.offset) || page.offset < 0) throw new RangeError('SuiteQL offset must be a non-negative integer');

    const res = await this.call('POST', `${SUITEQL_PATH}?limit=${page.limit}&offset=${page.offset}`, { q: query }, { Prefer: 'transient' });
    const body = (await res.json()) as RawSuiteQLResponse;
    const items = (body.items ?? []).map((raw) => {
      const { links, ...row } = raw;
      if (columns) for (const c of columns) if (!(c in row)) row[c] = null;
      return row as T;
    });
    return {
      items,
      hasMore: body.hasMore === true,
      totalResults: body.totalResults ?? items.length,
      offset: body.offset ?? page.offset,
      count: body.count ?? items.length,
    };
  }

  async suiteqlOne<T>(query: string, columns?: readonly string[]): Promise<T | null> {
    const page = await this.suiteql<T>(query, { limit: 1, offset: 0 }, columns);
    return page.items[0] ?? null;
  }

  async getRecord<T>(type: string, id: string, opts: { expandSubResources?: boolean } = {}): Promise<T> {
    assertRecordRef(type, id);
    const query = opts.expandSubResources ? '?expandSubResources=true' : '';
    const res = await this.call('GET', `${RECORD_PATH}/${type}/${id}${query}`);
    return (await res.json()) as T;
  }

  /** NetSuite answers a create with 204 and `Location: …/record/v1/{type}/{id}`. */
  async createRecord(type: string, body: Record<string, unknown>): Promise<{ id: string }> {
    assertRecordRef(type);
    const res = await this.call('POST', `${RECORD_PATH}/${type}`, body);
    const location = res.headers.get('Location') ?? '';
    const id = /\/(\d+)\/?$/.exec(location)?.[1];
    if (id === undefined) throw new NetSuiteError(502, 'MISSING_LOCATION', 'NetSuite created a record but sent no usable Location header');
    return { id };
  }

  /** The record with this externalId, or null. REST reads are consistent at once (SuiteQL may lag). */
  async findByExternalId(type: string, externalId: string): Promise<{ id: string } | null> {
    try {
      const record = await this.getRecord<{ id?: unknown }>(type, `eid:${externalId}`);
      return { id: String(record.id) };
    } catch (err) {
      if (err instanceof NetSuiteError && err.status === 404) return null;
      throw err;
    }
  }

  async updateRecord(type: string, id: string, body: Record<string, unknown>): Promise<void> {
    assertRecordRef(type, id);
    await this.call('PATCH', `${RECORD_PATH}/${type}/${id}`, body);
  }

  /** Signs, sends, retries 429/5xx/network errors, and throws NetSuiteError on any non-2xx. */
  private async call(method: string, pathAndQuery: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const url = `${this.baseUrl}${pathAndQuery}`;
    const logPath = pathAndQuery.split('?')[0] ?? pathAndQuery;
    const deadline = this.opts.deadline ?? Number.POSITIVE_INFINITY;
    const r = this.opts.retry ?? {};

    return withRetry(
      (attempt) => this.semaphore.run(async () => {
        const remaining = deadline - this.now();
        if (remaining <= 0) throw new DeadlineExceededError();
        const started = this.now();
        const authorization = buildAuthorizationHeader({
          method, url, credentials: this.opts.credentials, nonce: this.nonce(), timestamp: Math.floor(started / 1000),
        });
        let res: Response;
        try {
          res = await this.fetchFn(url, {
            method,
            headers: {
              Authorization: authorization,
              Accept: 'application/json',
              ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
              ...headers,
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            ...(Number.isFinite(remaining) ? { signal: AbortSignal.timeout(remaining) } : {}),
          });
        } catch (err) {
          this.record(started);
          if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new DeadlineExceededError();
          this.opts.logger.warn('netsuite_call', { method, path: logPath, attempt, status: NETWORK_ERROR_STATUS, error: err instanceof Error ? err.name : 'unknown' });
          throw new NetSuiteError(NETWORK_ERROR_STATUS, 'NETWORK_ERROR', 'Could not reach NetSuite');
        }
        const durationMs = this.record(started);
        this.opts.logger.info('netsuite_call', { method, path: logPath, attempt, status: res.status, durationMs });
        if (!res.ok) throw await parseNetSuiteError(res);
        return res;
      }),
      {
        attempts: r.attempts ?? DEFAULT_RETRY.attempts,
        baseMs: r.baseMs ?? DEFAULT_RETRY.baseMs,
        capMs: r.capMs ?? DEFAULT_RETRY.capMs,
        deadline,
        now: this.now,
        ...(r.sleep ? { sleep: r.sleep } : {}),
        ...(r.random ? { random: r.random } : {}),
      },
    );
  }

  private record(started: number): number {
    const ms = this.now() - started;
    this.stats.calls++;
    this.stats.totalMs += ms;
    return ms;
  }
}
