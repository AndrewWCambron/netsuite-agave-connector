import { handle } from '@hono/aws-lambda';
import credentialsJson from '../seed/credentials.json' with { type: 'json' };
import { openDb } from './db.js';
import { seed } from './seed.js';
import { createMockApp, parseMockCredentials } from './server.js';

/**
 * The deployed demo's mock NetSuite (infra/lib/mock-stack.ts), behind a Lambda function URL.
 * Each cold start seeds a fresh in-memory database (seed() is deterministic), so demo writes
 * last only as long as the instance; reserved concurrency 1 keeps a single instance.
 */
const db = openDb(':memory:', { delaySeconds: () => 0 });
seed(db);
const app = createMockApp(db, {
  credentials: parseMockCredentials(credentialsJson as Record<string, unknown>),
  rate429: 0,
  latencyMs: 0,
  visibilityDelaySeconds: 0,
});

export const handler = handle(app);
