import { serve } from '@hono/node-server';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';

/**
 * Runs the connector on Node for `npm run dev`. Milestone 4 adds the in-memory
 * account, IdMap and idempotency stores and the file-based secret store here.
 */
export async function startLocal(port = Number(process.env.PORT ?? 3000)): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ service: 'netsuite-agave-connector', stage: config.stage });
  const app = createApp({ config, logger, now: () => new Date() });

  await new Promise<void>((resolve) => {
    serve({ fetch: app.fetch, port }, (info) => {
      logger.info('server_started', { port: info.port });
      resolve();
    });
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startLocal().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
