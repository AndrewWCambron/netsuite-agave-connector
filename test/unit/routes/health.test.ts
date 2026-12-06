import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { testDeps } from '../../support/deps.js';

const app = createApp(testDeps());

describe('GET /health', () => {
  it('returns ok', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('requires auth for every other path, including unknown ones', async () => {
    const res = await app.request('/nope');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'unauthorized', message: 'Missing API-Version header' } });
  });
});
