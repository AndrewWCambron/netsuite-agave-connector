import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AppEnv } from '../../../src/app.js';
import { loadConfig } from '../../../src/config.js';
import { createLogger } from '../../../src/lib/logger.js';
import { ApiError, errorHandler } from '../../../src/middleware/errors.js';
import { DeadlineExceededError, NetSuiteError } from '../../../src/netsuite/errors.js';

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
    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ level: 'error', event: 'request_failed', status: 500 });
  });
});

describe('fromNetSuiteError via errorHandler', () => {
  const cases: Array<[NetSuiteError | DeadlineExceededError, number, string, string | undefined]> = [
    [new NetSuiteError(400, 'USER_ERROR', 'Invalid field value'), 400, 'netsuite_rejected', 'Invalid field value'],
    [new NetSuiteError(401, 'INVALID_LOGIN', 'Invalid login attempt'), 401, 'netsuite_auth_failed', 'Invalid login attempt'],
    [new NetSuiteError(404, 'NONEXISTENT_ID', 'missing'), 404, 'not_found', undefined],
    [new NetSuiteError(429, 'CONCURRENCY_LIMIT_EXCEEDED', 'busy'), 503, 'netsuite_unavailable', undefined],
    [new NetSuiteError(0, 'NETWORK_ERROR', 'down'), 503, 'netsuite_unavailable', undefined],
    [new DeadlineExceededError(), 504, 'timeout', undefined],
  ];
  for (const [err, status, code, sourceError] of cases) {
    it(`${err.message} → ${status} ${code}`, async () => {
      const res = await appThrowing(err).request('/x');
      expect(res.status).toBe(status);
      const body = (await res.json()) as { error: { code: string; source_error?: string } };
      expect(body.error.code).toBe(code);
      expect(body.error.source_error).toBe(sourceError);
    });
  }

  it('logs NetSuite failures without the NetSuite detail', async () => {
    const logs: string[] = [];
    await appThrowing(new NetSuiteError(503, 'X', "Vendor 'Secret Co' is locked"), logs).request('/x');
    expect(logs[0]).not.toContain('Secret');
    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ code: 'netsuite_unavailable', netsuiteStatus: 503 });
  });
});
