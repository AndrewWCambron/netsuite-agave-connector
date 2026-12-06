import { Hono } from 'hono';
import type { Config } from './config.js';
import type { Logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { registerHealthRoutes } from './routes/health.js';

/**
 * Milestone 1 shape. Milestone 4 adds accounts, secrets, idMap, idempotency and
 * netsuiteFactory (see docs/file-plan.md) and moves AppEnv to src/context.ts.
 */
export interface Deps {
  config: Config;
  logger: Logger;
  now: () => Date;
}

export type AppEnv = { Variables: { deps: Deps } };

export function createApp(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });

  registerHealthRoutes(app);

  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
