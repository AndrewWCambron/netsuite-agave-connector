import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { NetSuiteCredentials } from '../../src/netsuite/auth.js';
import { verifyOAuth } from './auth.js';
import { chaosMiddleware } from './chaos.js';
import { type Database, openDb } from './db.js';
import { nsError } from './errors.js';
import { registerRecordRoutes } from './routes/records.js';
import { registerSuiteQLRoute } from './routes/suiteql.js';
import { seed } from './seed.js';

export interface MockOptions {
  credentials: NetSuiteCredentials;
  rate429: number;
  latencyMs: number;
  /** Read by the SuiteQL views through openDb's visibility option. */
  visibilityDelaySeconds: number;
  now?: () => number;
  random?: () => number;
}

export function loadMockCredentials(path = new URL('../seed/credentials.json', import.meta.url)): NetSuiteCredentials {
  return parseMockCredentials(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>);
}

/** The mock's (public, made-up) NetSuite credentials from seed/credentials.json's content. */
export function parseMockCredentials(raw: Record<string, unknown>): NetSuiteCredentials {
  const get = (k: keyof NetSuiteCredentials): string => {
    const v = raw[k];
    if (typeof v !== 'string' || v === '') throw new Error(`credentials.json: missing ${k}`);
    return v;
  };
  return {
    accountId: get('accountId'),
    consumerKey: get('consumerKey'),
    consumerSecret: get('consumerSecret'),
    tokenId: get('tokenId'),
    tokenSecret: get('tokenSecret'),
  };
}

export function mockOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): MockOptions {
  const number = (name: string, min: number, max: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return 0;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be a number from ${min} to ${max}`);
    return n;
  };
  return {
    credentials: loadMockCredentials(),
    rate429: number('MOCK_429_RATE', 0, 1),
    latencyMs: number('MOCK_LATENCY_MS', 0, 60_000),
    visibilityDelaySeconds: number('MOCK_VISIBILITY_DELAY_SECONDS', 0, 3600),
  };
}

export function createMockApp(db: Database, opts: MockOptions): Hono {
  const app = new Hono();
  const now = opts.now ?? Date.now;

  app.get('/health', (c) => c.json({ status: 'ok' }));

  app.use('/services/*', async (c, next) => {
    if (!verifyOAuth(c, opts.credentials, Math.floor(now() / 1000))) {
      return nsError(c, 401, 'INVALID_LOGIN',
        'Invalid login attempt. For more details, see the Login Audit Trail in the NetSuite UI at Setup > Users/Roles > User Management > View Login Audit Trail.');
    }
    await next();
    return undefined;
  });
  app.use('/services/*', chaosMiddleware({
    rate429: opts.rate429,
    latencyMs: opts.latencyMs,
    ...(opts.random ? { random: opts.random } : {}),
  }));

  registerSuiteQLRoute(app, db);
  registerRecordRoutes(app, db, now);

  app.notFound((c) => nsError(c, 404, 'NONEXISTENT_ID', `No resource at ${c.req.method} ${c.req.path}.`));
  app.onError((err, c) => nsError(c, 500, 'UNEXPECTED_ERROR', `An unexpected error occurred: ${err.message}`));
  return app;
}

/** Opens a fresh in-memory database, seeds it, and serves the mock. */
export async function startMock(port = Number(process.env.MOCK_PORT ?? 4010)): Promise<void> {
  const opts = mockOptionsFromEnv();
  const db = openDb(':memory:', { delaySeconds: () => opts.visibilityDelaySeconds });
  const summary = seed(db);
  const app = createMockApp(db, opts);
  await new Promise<void>((resolve) => {
    serve({ fetch: app.fetch, port }, (info) => {
      process.stdout.write(`${JSON.stringify({ service: 'mock-netsuite', event: 'server_started', port: info.port, seeded: summary })}\n`);
      resolve();
    });
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMock().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
