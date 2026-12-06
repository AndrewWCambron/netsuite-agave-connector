import { serve } from '@hono/node-server';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp, netsuiteFactoryFor } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { fileAccountStore } from './store/accounts.js';
import { memoryIdMapStore } from './store/id-map.js';
import { memoryIdempotencyStore } from './store/idempotency.js';
import { fileSecretStore } from './store/secrets.js';

/** Where `npm run setup-account -- --target local` writes accounts and NetSuite credentials. */
export const LOCAL_DIR = resolve(process.env.LOCAL_STATE_DIR ?? '.local');
export const LOCAL_ACCOUNTS_FILE = resolve(LOCAL_DIR, 'accounts.json');
export const LOCAL_SECRETS_FILE = resolve(LOCAL_DIR, 'secrets.json');

/**
 * Runs the connector on Node for `npm run dev`: accounts and secrets from .local/ files,
 * IdMap in memory (Agave IDs resolve again after the records are listed once), and
 * NetSuite = the mock on MOCK_PORT unless NETSUITE_BASE_URL_OVERRIDE says otherwise.
 */
export async function startLocal(port = Number(process.env.PORT ?? 3000)): Promise<void> {
  const config = loadConfig({ NETSUITE_BASE_URL_OVERRIDE: `http://localhost:${process.env.MOCK_PORT ?? 4010}`, ...process.env });
  const logger = createLogger({ service: 'netsuite-agave-connector', stage: config.stage });
  const app = createApp({
    config,
    logger,
    accounts: fileAccountStore(LOCAL_ACCOUNTS_FILE),
    secrets: fileSecretStore(LOCAL_SECRETS_FILE),
    idMap: memoryIdMapStore(),
    idempotency: memoryIdempotencyStore(),
    netsuiteFactory: netsuiteFactoryFor(config, logger),
    now: () => new Date(),
  });

  await new Promise<void>((resolveStarted) => {
    serve({ fetch: app.fetch, port }, (info) => {
      logger.info('server_started', { port: info.port, netsuite: config.netsuiteBaseUrlOverride ?? 'netsuite' });
      resolveStarted();
    });
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startLocal().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
