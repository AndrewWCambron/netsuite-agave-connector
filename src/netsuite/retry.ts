import { NETWORK_ERROR_STATUS, NetSuiteError } from './errors.js';

export interface RetryOptions {
  attempts: number;
  baseMs: number;
  capMs: number;
  /** Epoch ms; no retry is started if its wait would end after this. */
  deadline: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

/** Defaults from src/netsuite/CLAUDE.md. */
export const DEFAULT_RETRY = { attempts: 3, baseMs: 200, capMs: 2000 } as const;

const RETRYABLE_STATUSES = new Set([NETWORK_ERROR_STATUS, 429, 500, 502, 503, 504]);

export function isRetryable(err: unknown): boolean {
  return err instanceof NetSuiteError && RETRYABLE_STATUSES.has(err.status);
}

function parseRetryAfterMs(header: string | null | undefined, nowMs: number): number | null {
  if (header === null || header === undefined || header.trim() === '') return null;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}

/** Exponential backoff with full jitter; a Retry-After header wins when present. */
export function backoffMs(attempt: number, opts: RetryOptions, retryAfterHeader?: string | null): number {
  const now = (opts.now ?? Date.now)();
  const retryAfter = parseRetryAfterMs(retryAfterHeader, now);
  if (retryAfter !== null) return retryAfter;
  const ceiling = Math.min(opts.capMs, opts.baseMs * 2 ** (attempt - 1));
  return Math.floor((opts.random ?? Math.random)() * ceiling);
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs fn up to opts.attempts times, retrying only 429, 5xx and network errors. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (!isRetryable(err) || attempt >= opts.attempts) throw err;
      const wait = backoffMs(attempt, opts, err instanceof NetSuiteError ? err.retryAfter : null);
      if (now() + wait >= opts.deadline) throw err;
      await sleep(wait);
    }
  }
}
