import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApInvoice, ApInvoiceLineItem } from '../../src/agave/schemas/ap-invoice.js';
import { sumMoney } from '../../src/lib/money.js';
import { isRetainageLine } from '../../src/mappers/retainage.js';
import { SEED_IDS } from '../../mock-netsuite/src/seed.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

let stack: Stack;
let retainageAccount: string;
beforeAll(async () => {
  stack = await startStack();
  retainageAccount = stack.agaveId('ledger_account', String(SEED_IDS.accounts.retainagePayable));
});
afterAll(async () => { await stack.close(); });

const ids = (rows: Array<{ source_id: string }>) => rows.map((r) => r.source_id);

describe('GET /ap-invoices', () => {
  it('lists 15 bills and 1 vendor credit, each with lines that add up to the header total', async () => {
    const { status, body } = await stack.json<ApInvoice[]>('/ap-invoices?per_page=1000');
    expect(status).toBe(200);
    expect(body).toHaveLength(16);
    for (const inv of body) {
      expect(ApInvoice.safeParse(inv).success, inv.source_id).toBe(true);
      expect(inv.line_items.length, inv.source_id).toBeGreaterThan(0);
      expect(sumMoney(inv.line_items.map((l) => l.amount)), inv.source_id).toBe(inv.total_amount);
      for (const l of inv.line_items) expect(l.ap_invoice_id).toBe(inv.id);
    }
  });

  it('returns the negative retainage line on Retainage Payable for bills with retainage', async () => {
    const { body } = await stack.json<ApInvoice>(`/ap-invoices/source_id:${SEED_IDS.bills.withRetainage[0]}`);
    const retainage = body.line_items.filter((l) => isRetainageLine(l, retainageAccount));
    expect(retainage).toHaveLength(1);
    const [line] = retainage;
    expect(line).toMatchObject({ type: 'AccountBasedExpenseLineDetail', description: 'Retainage 10%', item_id: null, cost_code_id: null });
    expect(line?.amount.startsWith('-')).toBe(true);
    // 10% of the gross (the other lines), rounded to cents.
    const gross = sumMoney(body.line_items.filter((l) => l !== line).map((l) => l.amount));
    expect(Math.abs(Number(line?.amount) * 100)).toBe(Math.round(Math.round(Number(gross) * 100) / 10));
    expect(sumMoney(body.line_items.map((l) => l.amount))).toBe(body.total_amount);

    for (const id of SEED_IDS.bills.withRetainage) {
      const bill = (await stack.json<ApInvoice>(`/ap-invoices/source_id:${id}`)).body;
      expect(bill.line_items.filter((l) => isRetainageLine(l, retainageAccount) && l.amount.startsWith('-')), String(id)).toHaveLength(1);
    }
    const release = (await stack.json<ApInvoice>(`/ap-invoices/source_id:${SEED_IDS.bills.retainageRelease}`)).body;
    expect(release.line_items).toEqual([expect.objectContaining({ ledger_account_id: retainageAccount, amount: '4825.00' })]);
    expect(release.total_amount).toBe('4825.00');
  });

  it('maps item and expense lines, cost codes and the job', async () => {
    const { body } = await stack.json<ApInvoice[]>('/ap-invoices?per_page=1000');
    const lines = body.flatMap((b) => b.line_items).filter((l) => !isRetainageLine(l, retainageAccount));
    for (const l of lines) {
      expect(ApInvoiceLineItem.safeParse(l).success).toBe(true);
      expect(l.cost_code_id).not.toBeNull();
      expect(l.customer_id).not.toBeNull();
      if (l.type === 'ItemBasedExpenseLineDetail') expect(l).toMatchObject({ item_id: expect.any(String), ledger_account_id: null, quantity: expect.any(String) });
      else expect(l).toMatchObject({ item_id: null, ledger_account_id: expect.any(String), quantity: null, unit_cost: null });
    }
    expect(new Set(lines.map((l) => l.type))).toEqual(new Set(['ItemBasedExpenseLineDetail', 'AccountBasedExpenseLineDetail']));
    // Line cost codes resolve at /cost-codes.
    const cc = await stack.json<{ code: string }>(`/cost-codes/${lines[0]?.cost_code_id}`);
    expect(cc.status).toBe(200);
  });

  it('maps the vendor credit with positive amounts', async () => {
    const { body } = await stack.json<ApInvoice[]>('/ap-invoices?type=Vendor Credit');
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ source_id: '1101', type: 'Vendor Credit', number: 'CR-1101', total_amount: '250.00' });
    expect(body[0]?.line_items).toEqual([expect.objectContaining({ amount: '250.00', description: 'Returned rebar' })]);
  });

  it('filters and orders like the collection', async () => {
    const paid = await stack.json<ApInvoice[]>('/ap-invoices', { body: { filters: [{ field: 'status', operator: '=', value: 'Paid In Full' }] } });
    expect(paid.body.length).toBeGreaterThan(0);
    for (const b of paid.body) expect(b.status).toBe('Paid In Full');
    const byNumber = await stack.json<ApInvoice[]>('/ap-invoices', { body: { filters: [{ field: 'number', operator: '=', value: 'INV-1004' }] } });
    expect(ids(byNumber.body)).toEqual(['1004']);
    const desc = await stack.json<ApInvoice[]>('/ap-invoices?per_page=5', { body: { order_by: [{ field: 'due_date', dir: 'DESC' }] } });
    const due = desc.body.map((b) => b.due_date ?? '');
    expect(due).toEqual([...due].sort().reverse());
    const vendor = byNumber.body[0]?.vendor_id as string;
    const byVendor = await stack.json<ApInvoice[]>('/ap-invoices', { body: { filters: [{ field: 'vendor_id', operator: '=', value: vendor }] } });
    for (const b of byVendor.body) expect(b.vendor_id).toBe(vendor);
    expect((await stack.call('/ap-invoices?amount=1')).status).toBe(400);
  });

  it('loads a page of bills with two NetSuite queries', async () => {
    stack.logs.length = 0;
    await stack.call('/ap-invoices?per_page=10');
    const request = stack.logs.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'request');
    expect(request).toMatchObject({ status: 200, netsuiteCalls: 2 });
  });
});

describe('GET /ap-invoices/:id/line-items', () => {
  it('lists and shows lines by Agave ID and by source_id', async () => {
    const bill = stack.agaveId('ap_invoice', '1001');
    await stack.call('/ap-invoices/source_id:1001');
    const { status, body } = await stack.json<ApInvoiceLineItem[]>(`/ap-invoices/${bill}/line-items`);
    expect(status).toBe(200);
    expect(ids(body)).toEqual(['1', '2', '3']);
    const third = body[2] as ApInvoiceLineItem;
    expect(third.id).toBe(stack.agaveId('ap_invoice_line_item', '1001:3'));
    expect((await stack.json<ApInvoiceLineItem>(`/ap-invoices/${bill}/line-items/source_id:3`)).body).toEqual(third);
    expect((await stack.json<ApInvoiceLineItem>(`/ap-invoices/source_id:1001/line-items/${third.id}`)).body).toEqual(third);
  });

  it('filters lines', async () => {
    const { body } = await stack.json<ApInvoiceLineItem[]>(`/ap-invoices/source_id:1001/line-items?ledger_account_id=${retainageAccount}`);
    expect(ids(body)).toEqual(['3']);
    expect((await stack.call('/ap-invoices/source_id:1001/line-items?amount=1')).status).toBe(400);
  });

  it('404s for unknown bills, unknown lines and lines of another bill', async () => {
    expect((await stack.json<ErrorResponse>('/ap-invoices/source_id:99999/line-items')).status).toBe(404);
    expect((await stack.call('/ap-invoices/source_id:1001/line-items/source_id:99')).status).toBe(404);
    await stack.call('/ap-invoices/source_id:1002/line-items');
    const otherLine = stack.agaveId('ap_invoice_line_item', '1002:1');
    expect((await stack.call(`/ap-invoices/source_id:1001/line-items/${otherLine}`)).status).toBe(404);
    // Payments are not AP invoices.
    expect((await stack.call('/ap-invoices/source_id:2001')).status).toBe(404);
  });
});

describe('line cost codes follow costCodeDesign', () => {
  it('custom segment columns are not used for the other designs', async () => {
    const tasks = await startStack({ settings: { costCodeDesign: 'project_task' } });
    try {
      const { body } = await tasks.json<ApInvoice>('/ap-invoices/source_id:1001');
      expect(body.line_items.every((l) => l.cost_code_id === null)).toBe(true);
      expect(body.line_items.some((l) => l.cost_type_id !== null)).toBe(true);
    } finally {
      await tasks.close();
    }
  });
});
