import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../context.js';
import type { Logger } from '../lib/logger.js';

/** One line per request: method, route, account, status, duration, NetSuite calls and time. No bodies. */
export function requestLogMiddleware(logger: Logger, now: () => number = Date.now): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = now();
    try {
      await next();
    } finally {
      const ctx = c.get('ctx');
      logger.info('request', {
        method: c.req.method,
        route: c.req.routePath,
        status: c.res.status,
        durationMs: now() - started,
        accountId: ctx?.account.accountId ?? null,
        requestId: ctx?.requestId ?? null,
        netsuiteCalls: ctx?.netsuite.stats.calls ?? 0,
        netsuiteMs: ctx?.netsuite.stats.totalMs ?? 0,
      });
    }
  };
}
