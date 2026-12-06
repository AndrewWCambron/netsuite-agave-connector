import { serve, type ServerType } from '@hono/node-server';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, type Database } from '../../mock-netsuite/src/db.js';
import { seed } from '../../mock-netsuite/src/seed.js';
import { createMockApp, loadMockCredentials, type MockOptions } from '../../mock-netsuite/src/server.js';
import { toAgaveId, type ObjectType } from '../../src/agave/ids.js';
import { createApp, netsuiteFactoryFor } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { sha256Hex } from '../../src/lib/hash.js';
import { createLogger } from '../../src/lib/logger.js';
import type { AccountSettings } from '../../src/mappers/types.js';
import { memoryAccountStore } from '../../src/store/accounts.js';
import { memoryIdMapStore } from '../../src/store/id-map.js';
import { memoryIdempotencyStore } from '../../src/store/idempotency.js';
import { memorySecretStore } from '../../src/store/secrets.js';

export const ACCOUNT_ID = 'acct_e2e';
export const SETTINGS: AccountSettings = {
  subsidiaryId: '1',
  timeZone: 'America/Los_Angeles',
  costCodeDesign: 'custom_segment',
  costCodeSegmentId: 'cseg_cost_code',
  costTypeSegmentId: 'cseg_cost_type',
  retainageAccountId: '4',
  defaultJobCostAccountId: '5',
  costTypeAccounts: { L: '5', M: '6', S: '7', E: '8', O: '9' },
  subcontractFormId: null,
  paymentMethodField: null,
};

export const HEADERS = {
  'API-Version': '2021-11-21',
  'Client-Id': 'e2e-client',
  'Client-Secret': 'e2e-secret',
  'Account-Token': 'e2e-account-token',
} as const;

export interface Stack {
  url: string;
  mockUrl: string;
  db: Database;
  logs: string[];
  idempotency: ReturnType<typeof memoryIdempotencyStore>;
  agaveId(objectType: ObjectType, netsuiteId: string): string;
  /** GET/POST to the connector with the account's headers (override or drop any with `headers`). */
  call(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string | null> }): Promise<Response>;
  json<T>(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string | null> }): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
}

/** fetch() refuses a body on GET, but Agave callers send filters that way; use node:http for those. */
function getWithBody(url: string, headers: Record<string, string>, body: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'GET', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 500 })));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

function listen(fetchFn: (req: Request) => Response | Promise<Response>): Promise<{ server: ServerType; url: string }> {
  return new Promise((resolve) => {
    const server = serve({ fetch: fetchFn, port: 0, hostname: '127.0.0.1' }, () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

/** Starts mock NetSuite and the connector on random ports with memory stores and one seeded account. */
export async function startStack(opts: {
  mock?: Partial<MockOptions>;
  visibilityDelaySeconds?: number;
  env?: NodeJS.ProcessEnv;
  settings?: Partial<AccountSettings>;
} = {}): Promise<Stack> {
  const credentials = loadMockCredentials();
  const delay = opts.visibilityDelaySeconds ?? 0;
  const db = openDb(':memory:', { delaySeconds: () => delay });
  seed(db);
  const mock = await listen(createMockApp(db, { credentials, rate429: 0, latencyMs: 0, visibilityDelaySeconds: delay, ...opts.mock }).fetch);

  const logs: string[] = [];
  const config = loadConfig({ STAGE: 'local', NETSUITE_BASE_URL_OVERRIDE: mock.url, ...opts.env });
  const logger = createLogger({}, (l) => logs.push(l));
  const secretArn = `local:netsuite/${ACCOUNT_ID}`;
  const idempotency = memoryIdempotencyStore();
  const app = createApp({
    config,
    logger,
    accounts: memoryAccountStore({
      [sha256Hex(HEADERS['Account-Token'])]: {
        accountId: ACCOUNT_ID,
        clientId: HEADERS['Client-Id'],
        clientSecretHash: sha256Hex(HEADERS['Client-Secret']),
        netsuiteAccountId: credentials.accountId,
        secretArn,
        settings: { ...SETTINGS, ...opts.settings },
      },
    }),
    secrets: memorySecretStore({ [secretArn]: credentials }),
    idMap: memoryIdMapStore(),
    idempotency,
    netsuiteFactory: netsuiteFactoryFor(config, logger),
    now: () => new Date(),
  });
  const connector = await listen(app.fetch);

  const call: Stack['call'] = (path, init = {}) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...HEADERS, ...init.headers })) if (v !== null) headers[k] = v;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const method = init.method ?? 'GET';
    if (method === 'GET' && init.body !== undefined) {
      return getWithBody(`${connector.url}${path}`, headers, typeof init.body === 'string' ? init.body : JSON.stringify(init.body));
    }
    return fetch(`${connector.url}${path}`, {
      method,
      headers,
      ...(init.body !== undefined ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) } : {}),
    });
  };

  return {
    url: connector.url,
    mockUrl: mock.url,
    db,
    logs,
    idempotency,
    agaveId: (objectType, netsuiteId) => toAgaveId(ACCOUNT_ID, objectType, netsuiteId),
    call,
    async json<T>(path: string, init?: Parameters<Stack['call']>[1]) {
      const res = await call(path, init);
      return { status: res.status, body: (await res.json()) as T };
    },
    close: async () => {
      await Promise.all([connector, mock].map(({ server }) => new Promise<void>((r) => server.close(() => r()))));
      db.close();
    },
  };
}

export interface ErrorResponse { error: { code: string; message: string; source_error?: string } }
