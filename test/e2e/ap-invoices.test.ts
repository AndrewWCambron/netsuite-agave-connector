import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApInvoice, ApInvoiceCreate, ApInvoiceLineItem } from '../../src/agave/schemas/ap-invoice.js';
import { stableJsonHash } from '../../src/lib/hash.js';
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

// ---------------------------------------------------------------------------------------------
// POST /ap-invoices (M7)

describe('POST /ap-invoices', () => {
  const body = (number: string, over: Record<string, unknown> = {}) => ({
    vendor_id: stack.agaveId('vendor', '101'),
    number,
    issue_date: '2026-12-01',
    due_date: '2026-12-31',
    description: 'Progress billing #3',
    line_items: [
      { amount: '10000.00', ledger_account_id: 'source_id:7', customer_id: 'source_id:301', cost_code_id: 'source_id:505', cost_type_id: 'source_id:603', status: 'Billable' },
      { amount: '310.00', item_id: 'source_id:404', quantity: '5', unit_cost: '62.00', customer_id: 'source_id:301' },
      { amount: '-1031.00', ledger_account_id: retainageAccount, description: 'Retainage 10%' },
    ],
    total_amount: '9279.00',
    ...over,
  });
  const post = (b: unknown, key?: string) => stack.json<ApInvoice & ErrorResponse>('/ap-invoices', {
    method: 'POST', body: b, ...(key ? { headers: { 'Idempotency-Key': key } } : {}),
  });
  const billsNumbered = (n: string) => stack.db.prepare(`SELECT id, externalid FROM ns_transaction WHERE tranid = ?`).all(n) as Array<{ id: number; externalid: string }>;
  const transactionCount = () => (stack.db.prepare('SELECT COUNT(*) AS n FROM ns_transaction').get() as { n: number }).n;

  it('creates a bill with retainage and returns it read back from NetSuite', async () => {
    const { status, body: created } = await post(body('E2E-1'), 'e2e-create-1');
    expect(status).toBe(201);
    expect(ApInvoice.safeParse(created).success).toBe(true);
    expect(created).toMatchObject({ number: 'E2E-1', type: 'Vendor Bill', status: 'Open', total_amount: '9279.00', issue_date: '2026-12-01' });
    expect(created.id).toBe(stack.agaveId('ap_invoice', created.source_id));
    const retainage = created.line_items.filter((l) => isRetainageLine(l, retainageAccount));
    expect(retainage).toEqual([expect.objectContaining({ amount: '-1031.00', description: 'Retainage 10%' })]);
    expect(sumMoney(created.line_items.map((l) => l.amount))).toBe(created.total_amount);
    expect(billsNumbered('E2E-1')).toEqual([{ id: Number(created.source_id), externalid: 'agave-e2e-create-1' }]);

    // Readable through the SuiteQL paths, by both ID forms, with the same line IDs.
    const shown = (await stack.json<ApInvoice>(`/ap-invoices/${created.id}`)).body;
    expect(shown.line_items.map((l) => [l.id, l.amount]).sort()).toEqual(created.line_items.map((l) => [l.id, l.amount]).sort());
    const line = created.line_items[0] as ApInvoiceLineItem;
    expect((await stack.json<ApInvoiceLineItem>(`/ap-invoices/source_id:${created.source_id}/line-items/${line.id}`)).status).toBe(200);
  });

  it('creates exactly one bill when the same Idempotency-Key is sent twice', async () => {
    const first = await stack.call('/ap-invoices', { method: 'POST', body: body('E2E-2'), headers: { 'Idempotency-Key': 'e2e-dup' } });
    const second = await stack.call('/ap-invoices', { method: 'POST', body: body('E2E-2'), headers: { 'Idempotency-Key': 'e2e-dup' } });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.headers.get('Idempotent-Replayed')).toBe('true');
    const [a, b] = [(await first.json()) as ApInvoice, (await second.json()) as ApInvoice];
    expect(b.id).toBe(a.id);
    expect(billsNumbered('E2E-2')).toHaveLength(1);

    const conflict = await post(body('E2E-2-other'), 'e2e-dup');
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe('idempotency_conflict');
  });

  it('creates one bill for concurrent duplicates', async () => {
    const results = await Promise.all([1, 2, 3].map(() => stack.call('/ap-invoices', { method: 'POST', body: body('E2E-3'), headers: { 'Idempotency-Key': 'e2e-race' } })));
    expect(results.map((r) => r.status).sort()).toEqual(expect.arrayContaining([201]));
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(billsNumbered('E2E-3')).toHaveLength(1);
  });

  it('deduplicates an identical body without an Idempotency-Key', async () => {
    const a = await post(body('E2E-4'));
    const b = await post(body('E2E-4'));
    expect(b.body.id).toBe(a.body.id);
    expect(billsNumbered('E2E-4')).toHaveLength(1);
    expect(billsNumbered('E2E-4')[0]?.externalid).toMatch(/^agave-auto-[0-9a-f]{40}$/);
  });

  it('recovers when an earlier attempt created the bill but never finished', async () => {
    const created = await post(body('E2E-5'), 'e2e-crash');
    // The Lambda died after NetSuite's create: the key is still in progress, long ago.
    const rec = stack.idempotency.records.get('acct_e2e#e2e-crash');
    if (!rec) throw new Error('no idempotency record');
    const { result: _done, ...inProgress } = rec;
    stack.idempotency.records.set('acct_e2e#e2e-crash', { ...inProgress, status: 'in_progress', claimedAt: Date.now() - 120_000 });
    const again = await post(body('E2E-5'), 'e2e-crash');
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(created.body.id);
    expect(billsNumbered('E2E-5')).toHaveLength(1);

    // The record expired from the table but the bill exists: NetSuite's duplicate externalId points at it.
    stack.idempotency.records.delete('acct_e2e#e2e-crash');
    const third = await post(body('E2E-5'), 'e2e-crash');
    expect(third.body.id).toBe(created.body.id);
    expect(billsNumbered('E2E-5')).toHaveLength(1);
  });

  it('answers 409 while the same request is still running', async () => {
    const requestHash = stableJsonHash({ path: '/ap-invoices', body: ApInvoiceCreate.parse(body('E2E-6')) });
    stack.idempotency.records.set('acct_e2e#e2e-busy', {
      pk: 'acct_e2e#e2e-busy', status: 'in_progress', requestHash, claimedAt: Date.now(), expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const res = await post(body('E2E-6'), 'e2e-busy');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('request_in_progress');
    expect(billsNumbered('E2E-6')).toHaveLength(0);
  });

  it('returns 422 naming a missing vendor and writes nothing', async () => {
    const before = transactionCount();
    const res = await post(body('E2E-7', { vendor_id: 'source_id:99999' }));
    expect(res.status).toBe(422);
    expect(res.body.error).toEqual({ code: 'missing_reference', message: 'vendor_id "source_id:99999" not found' });
    const unknownAgave = await post(body('E2E-7', { vendor_id: '00000000-0000-5000-8000-000000000000' }));
    expect(unknownAgave.body.error.message).toBe('vendor_id "00000000-0000-5000-8000-000000000000" not found');
    expect(transactionCount()).toBe(before);
  });

  it('returns 422 naming missing line references, and references of the wrong kind', async () => {
    const b = body('E2E-8');
    const missingItem = await post({ ...b, line_items: [b.line_items[0], { amount: '310.00', item_id: 'source_id:99999' }] });
    expect(missingItem.body.error).toMatchObject({ code: 'missing_reference', message: 'line_items[1].item_id "source_id:99999" not found' });
    // A vendor ID is not a project.
    const wrongKind = await post({ ...b, line_items: [{ amount: '1.00', customer_id: 'source_id:101' }] });
    expect(wrongKind.body.error.message).toBe('line_items[0].customer_id "source_id:101" not found');
  });

  it('returns 422 for a retainage line on the wrong account', async () => {
    const before = transactionCount();
    const b = body('E2E-9');
    const res = await post({ ...b, line_items: [b.line_items[0], { amount: '-1000.00', ledger_account_id: 'source_id:6', description: 'Retainage 10%' }], total_amount: '9000.00' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('invalid_retainage');
    expect(res.body.error.message).toContain('line_items[1]');
    expect(transactionCount()).toBe(before);
  });

  it('accepts a retainage release (positive line on Retainage Payable)', async () => {
    const res = await post({ vendor_id: 'source_id:101', number: 'E2E-10', line_items: [{ amount: '1031.00', ledger_account_id: retainageAccount, description: 'Retainage release' }] });
    expect(res.status).toBe(201);
    expect(res.body.total_amount).toBe('1031.00');
  });

  it('rejects mismatched totals, contracts and malformed bodies', async () => {
    expect((await post(body('E2E-11', { total_amount: '9279.01' }))).body.error.code).toBe('totals_mismatch');
    expect((await post(body('E2E-11', { contract: { id: 'source_id:1', type: 'subcontract' } }))).body.error.code).toBe('unsupported_field');
    const bad = await post(body('E2E-11', { line_items: [{ amount: 'ten' }] }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_request');
    expect((await stack.call('/ap-invoices', { method: 'POST', body: '{nope' })).status).toBe(400);
    expect((await post(body('E2E-11'), 'bad key with spaces')).status).toBe(400);
  });

  it('logs the create without record data', async () => {
    stack.logs.length = 0;
    await post(body('E2E-12'), 'e2e-log');
    const text = stack.logs.join('\n');
    expect(text).not.toMatch(/E2E-12|Progress billing|10000/);
    expect(text).toContain('"status":201');
  });
});

describe('POST /ap-invoices with other cost code designs', () => {
  it('other_charge_item: the cost code is the line item', async () => {
    const items = await startStack({ settings: { costCodeDesign: 'other_charge_item' } });
    try {
      const res = await items.json<ApInvoice>('/ap-invoices', {
        method: 'POST',
        body: { vendor_id: 'source_id:101', line_items: [{ amount: '500.00', cost_code_id: 'source_id:451', customer_id: 'source_id:301', quantity: '1', unit_cost: '500' }] },
      });
      expect(res.status).toBe(201);
      expect(res.body.line_items[0]).toMatchObject({
        type: 'ItemBasedExpenseLineDetail', item_id: items.agaveId('item', '451'), cost_code_id: items.agaveId('cost_code', '451'),
      });
      // Reading it back through SuiteQL finds the same cost code.
      const shown = await items.json<ApInvoice>(`/ap-invoices/${res.body.id}`);
      expect(shown.body.line_items[0]?.cost_code_id).toBe(items.agaveId('cost_code', '451'));
    } finally {
      await items.close();
    }
  });
});
