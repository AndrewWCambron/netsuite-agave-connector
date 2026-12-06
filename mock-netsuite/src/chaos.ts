import type { MiddlewareHandler } from 'hono';
import { nsError } from './errors.js';

export interface ChaosOptions {
  /** Share of requests (0 to 1) answered with 429. */
  rate429: number;
  /** Delay added to every request. */
  latencyMs: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function chaosMiddleware(opts: ChaosOptions): MiddlewareHandler {
  const random = opts.random ?? Math.random;
  const sleep = opts.sleep ?? defaultSleep;
  return async (c, next) => {
    if (opts.latencyMs > 0) await sleep(opts.latencyMs);
    if (opts.rate429 > 0 && random() < opts.rate429) {
      return nsError(c, 429, 'CONCURRENCY_LIMIT_EXCEEDED', 'Concurrent request limit exceeded. Request blocked.');
    }
    await next();
    return undefined;
  };
}
