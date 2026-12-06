import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from './setup.js';

let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

describe('API docs', () => {
  it('serves /openapi.json and /docs without credentials', async () => {
    const noAuth = { 'Client-Id': null, 'Client-Secret': null, 'Account-Token': null };
    const spec = await stack.call('/openapi.json', { headers: noAuth });
    expect(spec.status).toBe(200);
    const doc = (await spec.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/ap-invoices/{id}/line-items/{lineId}');
    const page = await stack.call('/docs', { headers: noAuth });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain("SwaggerUIBundle({ url: 'openapi.json'");
    // Everything else still needs credentials.
    expect((await stack.call('/vendors', { headers: noAuth })).status).toBe(401);
  });

  it('accepts the comment-only GET bodies in Agave\'s collection', async () => {
    const res = await stack.call('/ap-invoices?per_page=1', { body: '// {\n//   "filters": []\n// }' });
    expect(res.status).toBe(200);
  });
});
