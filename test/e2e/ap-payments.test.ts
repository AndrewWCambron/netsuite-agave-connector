import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApPayment, ApPaymentLineItem } from '../../src/agave/schemas/ap-payment.js';
import { sumMoney } from '../../src/lib/money.js';
import { SEED_IDS } from '../../mock-netsuite/src/seed.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

describe('GET /ap-payments', () => {
  it('lists the 8 seeded payments with lines, valid against the schema', async () => {
    const { status, body } = await stack.json<ApPayment[]>('/ap-payments');
    expect(status).toBe(200);
    expect(body.map((p) => p.source_id)).toEqual(Array.from({ length: 8 }, (_, i) => String(SEED_IDS.payments.first + i)));
    for (const p of body) {
      expect(ApPayment.safeParse(p).success).toBe(true);
      expect(p.id).toBe(stack.agaveId('ap_payment', p.source_id));
      expect(p.bank_account_id).toBe(stack.agaveId('bank_account', '1'));
      expect(p.payment_method).toBe(Number(p.source_id) % 2 === 1 ? 'Check' : 'Electronic');
      if (p.status !== 'Voided') expect(sumMoney(p.line_items.map((l) => l.total_amount))).toBe(p.total_amount);
    }
  });

  it('returns a payment applied to two bills with both bills as line items (done-when)', async () => {
    const id = SEED_IDS.payments.appliedToTwoBills;
    const { status, body } = await stack.json<ApPayment>(`/ap-payments/source_id:${id}`);
    expect(status).toBe(200);
    expect(body.line_items.map((l) => l.ap_invoice_id)).toEqual([stack.agaveId('ap_invoice', '1001'), stack.agaveId('ap_invoice', '1009')]);
    expect(body.line_items.map((l) => [l.source_id, l.ap_payment_id])).toEqual([['1', body.id], ['2', body.id]]);
    // Each applied amount is that bill's total (paid in full).
    for (const line of body.line_items) {
      const bill = (await stack.json<{ total_amount: string; status: string }>(`/ap-invoices/${line.ap_invoice_id}`)).body;
      expect(line.total_amount).toBe(bill.total_amount);
      expect(bill.status).toBe('Paid In Full');
    }
    expect((await stack.json<ApPayment>(`/ap-payments/${body.id}`)).body).toEqual(body);
  });

  it('shows a voided payment with no applications', async () => {
    const { body } = await stack.json<ApPayment>(`/ap-payments/source_id:${SEED_IDS.payments.voided}`);
    expect(body).toMatchObject({ status: 'Voided', total_amount: '0.00', line_items: [] });
  });

  it('filters by vendor, status, date and bank account', async () => {
    const p = (await stack.json<ApPayment>(`/ap-payments/source_id:${SEED_IDS.payments.appliedToTwoBills}`)).body;
    const byVendor = (await stack.json<ApPayment[]>(`/ap-payments?vendor_id=${p.vendor_id}`)).body;
    expect(byVendor.map((x) => x.id)).toContain(p.id);
    expect(byVendor.every((x) => x.vendor_id === p.vendor_id)).toBe(true);
    expect((await stack.json<ApPayment[]>('/ap-payments?status=Voided')).body.map((x) => x.source_id)).toEqual([String(SEED_IDS.payments.voided)]);
    const dated = (await stack.json<ApPayment[]>(`/ap-payments?payment_date=${p.payment_date}`)).body;
    expect(dated.every((x) => x.payment_date === p.payment_date)).toBe(true);
    expect((await stack.json<ApPayment[]>('/ap-payments?bank_account_id=source_id:1')).body).toHaveLength(8);
    expect((await stack.json<ErrorResponse>('/ap-payments?foo=1')).status).toBe(400);
  });

  it('loads a page of payments with two NetSuite queries', async () => {
    stack.logs.length = 0;
    await stack.call('/ap-payments');
    const request = stack.logs.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'request');
    expect(request).toMatchObject({ status: 200, netsuiteCalls: 2 });
  });

  it('404s unknown payments and bills addressed as payments', async () => {
    expect((await stack.json<ErrorResponse>('/ap-payments/source_id:999999')).status).toBe(404);
    expect((await stack.json<ErrorResponse>('/ap-payments/source_id:1001')).status).toBe(404);
    expect((await stack.json<ErrorResponse>(`/ap-payments/${stack.agaveId('ap_invoice', '1001')}`)).status).toBe(404);
  });
});

describe('GET /ap-payments/:id/line-items', () => {
  const id = `source_id:${SEED_IDS.payments.appliedToTwoBills}`;

  it('lists, filters and shows lines by both ID forms', async () => {
    const lines = (await stack.json<ApPaymentLineItem[]>(`/ap-payments/${id}/line-items`)).body;
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(ApPaymentLineItem.safeParse(l).success).toBe(true);
    const filtered = (await stack.json<ApPaymentLineItem[]>(`/ap-payments/${id}/line-items?ap_invoice_id=source_id:1009`)).body;
    expect(filtered.map((l) => l.source_id)).toEqual(['2']);
    const first = lines[0] as ApPaymentLineItem;
    expect((await stack.json<ApPaymentLineItem>(`/ap-payments/${id}/line-items/${first.id}`)).body).toEqual(first);
    expect((await stack.json<ApPaymentLineItem>(`/ap-payments/${id}/line-items/source_id:1`)).body).toEqual(first);
  });

  it('404s lines of other payments, missing lines and missing payments', async () => {
    const first = (await stack.json<ApPaymentLineItem[]>(`/ap-payments/${id}/line-items`)).body[0] as ApPaymentLineItem;
    expect((await stack.json<ErrorResponse>(`/ap-payments/source_id:2002/line-items/${first.id}`)).status).toBe(404);
    expect((await stack.json<ErrorResponse>(`/ap-payments/${id}/line-items/source_id:9`)).status).toBe(404);
    expect((await stack.json<ErrorResponse>('/ap-payments/source_id:999999/line-items')).status).toBe(404);
    expect((await stack.json<ApPaymentLineItem[]>(`/ap-payments/source_id:${SEED_IDS.payments.voided}/line-items`)).body).toEqual([]);
  });
});
