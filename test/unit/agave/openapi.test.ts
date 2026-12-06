import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../../src/agave/openapi.js';
import { createApp } from '../../../src/app.js';
import { testDeps } from '../../support/deps.js';

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as { openapi: string; paths: Record<string, Json>; components: { schemas: Record<string, Json> } };

function refsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) refsIn(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else refsIn(v, out);
    }
  }
  return out;
}

describe('buildOpenApiDocument', () => {
  it('documents every route the app serves, and nothing else', () => {
    const app = createApp(testDeps());
    const served = new Set(app.routes
      .filter((r) => r.method !== 'ALL' && !['/docs', '/openapi.json'].includes(r.path))
      .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, '{$1}')}`));
    const documented = new Set(Object.entries(doc.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`)));
    expect([...documented].sort()).toEqual([...served].sort());
  });

  it('is OpenAPI 3.1 with every $ref resolving to a component', () => {
    expect(doc.openapi).toBe('3.1.0');
    const names = new Set(Object.keys(doc.components.schemas));
    for (const r of refsIn(doc)) {
      expect(r).toMatch(/^#\/components\/schemas\//);
      expect(names.has(r.replace('#/components/schemas/', ''))).toBe(true);
    }
    expect(JSON.stringify(doc)).not.toContain('"$schema"');
  });

  it('describes money as a decimal string and writes with the Idempotency-Key header', () => {
    const invoice = doc.components.schemas.ApInvoice as { properties: Record<string, Json> };
    expect(JSON.stringify(invoice.properties.total_amount)).toContain('"type":"string"');
    const post = (doc.paths['/ap-invoices'] as { post: { parameters: Json[]; responses: Json } }).post;
    expect(post.parameters.map((p) => p.name)).toContain('Idempotency-Key');
    expect(Object.keys(post.responses)).toEqual(expect.arrayContaining(['200', '409', '422']));
  });
});
