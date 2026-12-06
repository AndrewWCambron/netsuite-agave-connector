import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AppEnv } from '../../../src/app.js';
import { loadConfig } from '../../../src/config.js';
import { createLogger } from '../../../src/lib/logger.js';
import { ApiError, errorHandler } from '../../../src/middleware/errors.js';

function appThrowing(err: Error, logs: string[] = []): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', { config: loadConfig({}), logger: createLogger({}, (l) => logs.push(l)), now: () => new Date(0) });
    await next();
  });
  app.get('/x', () => {
    throw err;
  });
  app.onError(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('renders ApiError with source_error', async () => {
    const res = await appThrowing(new ApiError(422, 'missing_reference', 'vendor_id "x" not found', 'NS detail')).request('/x');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: { code: 'missing_reference', message: 'vendor_id "x" not found', source_error: 'NS detail' },
    });
  });

  it('omits source_error when absent', async () => {
    const res = await appThrowing(new ApiError(401, 'unauthorized', 'Missing Client-Id')).request('/x');
    expect(await res.json()).toEqual({ error: { code: 'unauthorized', message: 'Missing Client-Id' } });
  });

  it('maps ZodError to 400 invalid_request', async () => {
    const parsed = z.object({ per_page: z.number().max(1000) }).safeParse({ per_page: 5000 });
    if (parsed.success) throw new Error('expected failure');
    const res = await appThrowing(parsed.error).request('/x');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.message).toContain('per_page');
  });

  it('hides unknown error details and logs without bodies', async () => {
    const logs: string[] = [];
    const res = await appThrowing(new Error('secret internals'), logs).request('/x');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: 'internal_error', message: 'Internal server error' } });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ level: 'error', event: 'unhandled_error', status: 500 });
  });
});
