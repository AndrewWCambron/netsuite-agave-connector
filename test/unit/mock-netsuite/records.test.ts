import { describe, expect, it } from 'vitest';
import { createHarness, type NsErrorResponse } from './helpers.js';

describe('mock record endpoints', () => {
  it('gets a vendor in REST record shape', async () => {
    const h = createHarness();
    const res = await h.request('/services/rest/record/v1/vendor/119');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id: '119', isPerson: true, firstName: 'Maria', lastName: 'Lopez', isInactive: false });
    expect(body).not.toHaveProperty('companyName');
  });

  it('gets a vendor bill with expanded sublists, amounts back in caller sign', async () => {
    const h = createHarness();
    const res = await h.request('/services/rest/record/v1/vendorBill/1001?expandSubResources=true');
    const bill = (await res.json()) as { total: number; expense: { items: Array<{ amount: number; account: { id: string } }> }; item: { items: Array<{ amount: number }> } };
    const lines = [...bill.expense.items, ...bill.item.items];
    const sum = lines.reduce((s, l) => s + Math.round(l.amount * 100), 0);
    expect(sum).toBe(Math.round(bill.total * 100));
    const retainage = bill.expense.items.filter((l) => l.account.id === '4');
    expect(retainage).toHaveLength(1);
    expect(retainage[0]?.amount).toBeLessThan(0);
  });

  it('returns 404 NONEXISTENT_ID for a missing record and 400 for an unknown type', async () => {
    const h = createHarness();
    const missing = await h.request('/services/rest/record/v1/vendor/99999');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as NsErrorResponse)['o:errorDetails'][0]?.['o:errorCode']).toBe('NONEXISTENT_ID');
    expect((await h.request('/services/rest/record/v1/vendorBill/2001')).status).toBe(404);
    expect((await h.request('/services/rest/record/v1/nosuchtype/1')).status).toBe(400);
  });

  it('rejects writes until milestone 7', async () => {
    const h = createHarness();
    expect((await h.request('/services/rest/record/v1/vendor', { method: 'POST', body: { companyName: 'X' } })).status).toBe(400);
  });
});
