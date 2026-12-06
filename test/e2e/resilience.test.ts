import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApInvoice } from '../../src/agave/schemas/ap-invoice.js';
import type { Vendor } from '../../src/agave/schemas/vendor.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

describe('NetSuite rejecting a write', () => {
  let stack: Stack;
  beforeAll(async () => { stack = await startStack(); });
  afterAll(async () => { await stack.close(); });

  it('passes NetSuite 400 through as source_error and frees the key for a retry', async () => {
    // source_data is copied onto the NetSuite body, so it can carry a value NetSuite rejects.
    const body = { vendor_id: 'source_id:101', number: 'RES-1', line_items: [{ amount: '1.00' }], source_data: { entity: { id: '99999' } } };
    const res = await stack.json<ErrorResponse>('/ap-invoices', { method: 'POST', body, headers: { 'Idempotency-Key': 'res-1' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'netsuite_rejected', message: 'NetSuite rejected the request', source_error: 'Invalid entity reference key 99999.' });
    expect(stack.idempotency.records.get('acct_e2e#res-1')).toEqual(expect.objectContaining({ status: 'failed', error: { code: 'netsuite_rejected', message: 'NetSuite rejected the request' } }));

    const fixed = await stack.json<ApInvoice>('/ap-invoices', { method: 'POST', body, headers: { 'Idempotency-Key': 'res-1' } });
    expect(fixed.status).toBe(400);
    expect(stack.db.prepare(`SELECT COUNT(*) AS n FROM ns_transaction WHERE tranid = 'RES-1'`).get()).toEqual({ n: 0 });
  });
});

describe('NetSuite answering 429 to 30% of calls', () => {
  let stack: Stack;
  beforeAll(async () => {
    // Deterministic "random" for the mock's 429 decisions (mulberry32).
    let a = 42;
    const random = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    stack = await startStack({ mock: { rate429: 0.3, random } });
  });
  afterAll(async () => { await stack.close(); });

  it('still reads and creates, with one bill per key', async () => {
    let ok = 0;
    for (let i = 0; i < 10; i++) if ((await stack.call('/vendors?per_page=5')).status === 200) ok++;
    expect(ok).toBeGreaterThanOrEqual(8);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await stack.json<Vendor>('/ap-invoices', {
        method: 'POST', headers: { 'Idempotency-Key': 'res-429' },
        body: { vendor_id: 'source_id:101', number: 'RES-429', line_items: [{ amount: '5.00' }] },
      });
      statuses.push(r.status);
    }
    expect(statuses).toContain(201);
    expect(stack.db.prepare(`SELECT COUNT(*) AS n FROM ns_transaction WHERE tranid = 'RES-429'`).get()).toEqual({ n: 1 });
  });
});
