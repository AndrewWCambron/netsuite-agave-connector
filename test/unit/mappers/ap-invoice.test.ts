import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { ApInvoice, ApInvoiceCreate, ApInvoiceLineItem } from '../../../src/agave/schemas/ap-invoice.js';
import {
  apInvoiceFromRecord, apInvoiceLineMapper, apInvoiceMapper, apInvoiceReferences, apInvoiceToNetSuite, expenseAccountOf, lineAmount,
  lineTypeOf, restDateTime, splitLineId, validateApInvoice,
} from '../../../src/mappers/ap-invoice.js';
import type { AccountSettings, MapContext, ResolvedRefs } from '../../../src/mappers/types.js';
import type { NsBillLineRow, NsBillRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = {
  timeZone: 'America/Los_Angeles', subsidiaryId: '1', costCodeDesign: 'custom_segment',
  costCodeSegmentId: 'cseg_cost_code', costTypeSegmentId: 'cseg_cost_type',
} as AccountSettings;
const ctx = (s = settings): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings: s, includeSourceData: false });
const times = { datecreated: '2026-02-06 13:40:48', lastmodifieddate: '2026-02-06 13:40:48' };

const bill: NsBillRow = {
  id: '1001', type: 'VendBill', tranid: 'INV-1001', entity: '101', trandate: '2026-02-06', duedate: '2026-03-08', memo: 'Bill',
  foreigntotal: '4600.8', status: 'Open', ...times,
};
const itemLine: NsBillLineRow = {
  bill: '1001', billtype: 'VendBill', id: '1', linesequencenumber: '1', item: '404', expenseaccount: null, entity: '304', memo: 'Labor',
  quantity: '26', rate: '62', netamount: '-1612', isbillable: 'T', costcode: '505', costtype: '601', ...times,
};
const retainageLine: NsBillLineRow = {
  ...itemLine, id: '3', linesequencenumber: '3', item: null, expenseaccount: '4', memo: 'Retainage 10%', quantity: null, rate: null,
  netamount: '511.2', isbillable: 'F', costcode: null, costtype: null,
};

describe('apInvoiceMapper', () => {
  it('maps the header; lines are filled by the service', () => {
    const inv = apInvoiceMapper.toAgave(bill, ctx());
    expect(inv).toMatchObject({
      id: toAgaveId('acct1', 'ap_invoice', '1001'), number: 'INV-1001', type: 'Vendor Bill', total_amount: '4600.80',
      vendor_id: toAgaveId('acct1', 'vendor', '101'), issue_date: '2026-02-06', line_items: [], contract: null,
    });
    expect(ApInvoice.parse(inv)).toEqual(inv);
    expect(apInvoiceMapper.toAgave({ ...bill, type: 'VendCred', foreigntotal: null }, ctx())).toMatchObject({ type: 'Vendor Credit', total_amount: null });
  });

  it('queries bills and credits only', () => {
    expect(apInvoiceMapper.byIdQuery('1001', settings).build()).toContain("WHERE t.type IN ('VendBill', 'VendCred') AND t.subsidiary = 1 AND t.id = 1001");
  });
});

describe('apInvoiceLineMapper', () => {
  const m = apInvoiceLineMapper(settings);

  it('maps item lines with the bill sign flipped', () => {
    const l = m.toAgave(itemLine, ctx());
    expect(l).toMatchObject({
      id: toAgaveId('acct1', 'ap_invoice_line_item', '1001:1'), source_id: '1', ap_invoice_id: toAgaveId('acct1', 'ap_invoice', '1001'),
      type: 'ItemBasedExpenseLineDetail', amount: '1612.00', quantity: '26', unit_cost: '62', item_id: toAgaveId('acct1', 'item', '404'),
      ledger_account_id: null, customer_id: toAgaveId('acct1', 'project', '304'), cost_code_id: toAgaveId('acct1', 'cost_code', '505'),
      cost_type_id: toAgaveId('acct1', 'cost_type', '601'), status: 'Billable', source_update_time: '2026-02-06T21:40:48Z',
    });
    expect(ApInvoiceLineItem.parse(l)).toEqual(l);
  });

  it('maps a retainage line as a negative account-based line', () => {
    expect(m.toAgave(retainageLine, ctx())).toMatchObject({
      type: 'AccountBasedExpenseLineDetail', amount: '-511.20', ledger_account_id: toAgaveId('acct1', 'ledger_account', '4'),
      item_id: null, quantity: null, unit_cost: null, cost_code_id: null, status: 'NotBillable',
    });
  });

  it('keeps vendor credit signs and treats missing amounts as zero', () => {
    expect(lineAmount({ billtype: 'VendCred', netamount: '250' })).toBe('250.00');
    expect(lineAmount({ billtype: 'VendBill', netamount: null })).toBe('0.00');
    expect(lineAmount({ billtype: 'VendBill', netamount: '-0.1' })).toBe('0.10');
  });

  it('selects cost code columns per design', () => {
    expect(m.linesQuery(['1001', '1002'], settings).build()).toMatch(
      /tl\.cseg_cost_code AS costcode, tl\.cseg_cost_type AS costtype.*WHERE tl\.mainline = 'F' AND tl\.taxline = 'F' AND t\.type IN \('VendBill', 'VendCred'\) AND tl\.transaction IN \(1001, 1002\)$/,
    );
    const items = { ...settings, costCodeDesign: 'other_charge_item' as const };
    const itemSql = apInvoiceLineMapper(items).linesQuery(['1'], items).build();
    expect(itemSql).toContain("CASE WHEN ci.itemtype = 'OthCharge' AND cj.id IS NOT NULL");
    expect(itemSql).toContain('LEFT JOIN job cj ON SUBSTR(ci.itemid, 1, LENGTH(cj.entityid)) = cj.entityid AND tl.entity = cj.id');
    const tasks = { ...settings, costCodeDesign: 'project_task' as const, costTypeSegmentId: null };
    expect(apInvoiceLineMapper(tasks).linesQuery(['1'], tasks).build()).toContain('tl.projecttask AS costcode, NULL AS costtype');
    expect(apInvoiceLineMapper(tasks).filterFields).not.toHaveProperty('cost_type_id');
  });

  it('looks lines up by bill and line', () => {
    expect(m.byIdQuery('1001:3', settings).build()).toMatch(/tl\.transaction = 1001 AND tl\.id = 3$/);
    expect(splitLineId('1001:3')).toEqual({ bill: '1001', line: '3' });
    expect(() => splitLineId('1001')).toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
// Writes (M7)


const writeSettings = {
  ...settings, retainageAccountId: '4', defaultJobCostAccountId: '5', costTypeAccounts: { L: '5', M: '6', S: '7' },
} as AccountSettings;

const create = (over: Partial<ApInvoiceCreate> = {}): ApInvoiceCreate => ApInvoiceCreate.parse({
  vendor_id: 'source_id:101', number: 'B-1', issue_date: '2026-12-01',
  line_items: [
    { amount: '1000.00', ledger_account_id: 'source_id:7', customer_id: 'source_id:301', cost_code_id: 'source_id:505', cost_type_id: 'source_id:603', status: 'Billable' },
    { amount: 330, item_id: 'source_id:404', quantity: 5, unit_cost: '66' },
    { amount: '-100.00', ledger_account_id: 'source_id:4' },
  ],
  ...over,
});

function refsFor(body: ApInvoiceCreate, s = writeSettings, rows: Record<string, unknown> = {}): ResolvedRefs {
  return new Map(apInvoiceReferences(body, s).map((r) => [r.field, { netsuiteId: r.rawId.replace('source_id:', ''), row: rows[r.field] ?? {} }]));
}
const errorCode = (fn: () => unknown): string | undefined => {
  try { fn(); } catch (e) { return (e as { code?: string }).code; }
  return undefined;
};

describe('ApInvoiceCreate', () => {
  it('accepts the collection shapes and rejects bad input', () => {
    expect(create().line_items[1]).toMatchObject({ amount: '330', quantity: '5' });
    expect(ApInvoiceCreate.safeParse({ vendor_id: 'source_id:1', line_items: [] }).success).toBe(false);
    expect(ApInvoiceCreate.safeParse({ vendor_id: '101', line_items: [{ amount: '1' }] }).success).toBe(false);
    expect(ApInvoiceCreate.safeParse({ vendor_id: 'source_id:1', line_items: [{ amount: '1.005' }] }).success).toBe(false);
  });
});

describe('apInvoiceReferences', () => {
  it('lists every reference with its JSON path', () => {
    expect(apInvoiceReferences(create(), writeSettings).map((r) => [r.field, r.target.objectType])).toEqual([
      ['vendor_id', 'vendor'],
      ['line_items[0].ledger_account_id', 'ledger_account'],
      ['line_items[0].customer_id', 'project'],
      ['line_items[0].cost_code_id', 'cost_code'],
      ['line_items[0].cost_type_id', 'cost_type'],
      ['line_items[1].item_id', 'item'],
      ['line_items[2].ledger_account_id', 'ledger_account'],
    ]);
  });

  it('accepts account_id as an alias and rejects conflicting values', () => {
    const body = create({ line_items: [{ amount: '1.00', account_id: 'source_id:6' }] });
    expect(apInvoiceReferences(body, writeSettings).map((r) => r.field)).toContain('line_items[0].ledger_account_id');
    const both = create({ line_items: [{ amount: '1.00', account_id: 'source_id:6', ledger_account_id: 'source_id:7' }] });
    expect(errorCode(() => apInvoiceReferences(both, writeSettings))).toBe('invalid_line');
  });

  it('rejects cost types when none are configured', () => {
    expect(errorCode(() => apInvoiceReferences(create(), { ...writeSettings, costTypeSegmentId: null }))).toBe('unsupported_field');
  });
});

describe('validateApInvoice', () => {
  const ok = create();
  it('passes a bill with retainage', () => {
    expect(() => validateApInvoice(ok, refsFor(ok), writeSettings)).not.toThrow();
  });

  it('rejects retainage on the wrong account, mismatched totals, contracts, credits and wrong line types', () => {
    const wrong = create({ line_items: [{ amount: '100.00', ledger_account_id: 'source_id:7' }, { amount: '-10.00', ledger_account_id: 'source_id:6' }] });
    expect(errorCode(() => validateApInvoice(wrong, refsFor(wrong), writeSettings))).toBe('invalid_retainage');
    // A negative line without an account falls back to a job cost account, which is not retainage.
    const noAccount = create({ line_items: [{ amount: '100.00' }, { amount: '-10.00' }] });
    expect(errorCode(() => validateApInvoice(noAccount, refsFor(noAccount), writeSettings))).toBe('invalid_retainage');
    const totals = create({ total_amount: '1230.01' });
    expect(errorCode(() => validateApInvoice(totals, refsFor(totals), writeSettings))).toBe('totals_mismatch');
    expect(() => validateApInvoice(create({ total_amount: '1230' }), refsFor(ok), writeSettings)).not.toThrow();
    for (const body of [create({ contract: { id: 'x', type: 'subcontract' } }), create({ type: 'Vendor Credit' })]) {
      expect(errorCode(() => validateApInvoice(body, refsFor(body), writeSettings))).toBe('unsupported_field');
    }
    const typed = create({ line_items: [{ amount: '1.00', type: 'ItemBasedExpenseLineDetail', ledger_account_id: 'source_id:7' }] });
    expect(errorCode(() => validateApInvoice(typed, refsFor(typed), writeSettings))).toBe('invalid_line');
    const itemWithAccount = create({ line_items: [{ amount: '1.00', item_id: 'source_id:404', ledger_account_id: 'source_id:7' }] });
    expect(errorCode(() => validateApInvoice(itemWithAccount, refsFor(itemWithAccount), writeSettings))).toBe('invalid_line');
  });
});

describe('expenseAccountOf', () => {
  it('uses the line account, else the cost type account, else the default', () => {
    const body = create({ line_items: [{ amount: '1.00', ledger_account_id: 'source_id:9' }, { amount: '1.00', cost_type_id: 'source_id:602' }, { amount: '1.00' }] });
    const refs = refsFor(body, writeSettings, { 'line_items[1].cost_type_id': { name: 'M' } });
    expect([0, 1, 2].map((i) => expenseAccountOf(i, refs, writeSettings))).toEqual(['9', '6', '5']);
  });
});

describe('apInvoiceToNetSuite', () => {
  it('builds item and expense sublists with segments, without externalId', () => {
    const body = create({ description: 'Memo', due_date: '2026-12-31' });
    expect(apInvoiceToNetSuite(body, refsFor(body), writeSettings)).toEqual({
      entity: { id: '101' }, subsidiary: { id: '1' }, tranId: 'B-1', tranDate: '2026-12-01', dueDate: '2026-12-31', memo: 'Memo',
      item: { items: [{ item: { id: '404' }, quantity: 5, rate: 66, amount: 330 }] },
      expense: { items: [
        { customer: { id: '301' }, isBillable: true, cseg_cost_type: { id: '603' }, cseg_cost_code: { id: '505' }, account: { id: '7' }, amount: 1000 },
        { account: { id: '4' }, amount: -100 },
      ] },
    });
  });

  it('copies source_data on top, except externalId', () => {
    const body = create({ source_data: { approvalStatus: { id: '2' }, externalId: 'hijack' } });
    const ns = apInvoiceToNetSuite(body, refsFor(body), writeSettings);
    expect(ns).toMatchObject({ approvalStatus: { id: '2' } });
    expect(ns).not.toHaveProperty('externalId');
  });

  it('writes cost codes per design', () => {
    const items = { ...writeSettings, costCodeDesign: 'other_charge_item' as const };
    const body = create({ line_items: [{ amount: '50.00', cost_code_id: 'source_id:451', customer_id: 'source_id:301' }] });
    expect(lineTypeOf(body.line_items[0] as never, items)).toBe('ItemBasedExpenseLineDetail');
    expect(apInvoiceToNetSuite(body, refsFor(body, items), items)).toMatchObject({ item: { items: [{ item: { id: '451' }, amount: 50 }] } });
    const tasks = { ...writeSettings, costCodeDesign: 'project_task' as const };
    const taskBody = create({ line_items: [{ amount: '50.00', cost_code_id: 'source_id:702' }] });
    expect(apInvoiceToNetSuite(taskBody, refsFor(taskBody, tasks), tasks)).toMatchObject({ expense: { items: [{ projectTask: { id: '702' }, account: { id: '5' } }] } });
  });
});

describe('apInvoiceFromRecord', () => {
  it('maps the REST record, ordering lines by line number', () => {
    const record = {
      id: '5000', tranId: 'B-1', tranDate: '2026-12-01', total: 1230, memo: 'Memo', entity: { id: '101' }, status: { id: 'A', refName: 'Open' },
      createdDate: '2026-12-06T20:47:04Z', lastModifiedDate: '2026-12-06T20:47:04Z',
      item: { items: [{ line: 2, item: { id: '404' }, quantity: 5, rate: 66, amount: 330, description: 'Labor' }] },
      expense: { items: [
        { line: 1, account: { id: '7' }, amount: 1000, isBillable: true, customer: { id: '301' }, cseg_cost_code: { id: '505' }, cseg_cost_type: { id: '603' } },
        { line: 3, account: { id: '4' }, amount: -100, memo: 'Retainage' },
      ] },
    };
    const inv = apInvoiceFromRecord(record, ctx(writeSettings), new Map());
    expect(ApInvoice.parse(inv)).toEqual(inv);
    expect(inv).toMatchObject({ source_id: '5000', total_amount: '1230.00', status: 'Open', source_create_time: '2026-12-06T20:47:04Z' });
    expect(inv.line_items.map((l) => [l.source_id, l.amount, l.type])).toEqual([
      ['1', '1000.00', 'AccountBasedExpenseLineDetail'], ['2', '330.00', 'ItemBasedExpenseLineDetail'], ['3', '-100.00', 'AccountBasedExpenseLineDetail'],
    ]);
    expect(inv.line_items[0]).toMatchObject({
      id: toAgaveId('acct1', 'ap_invoice_line_item', '5000:1'), cost_code_id: toAgaveId('acct1', 'cost_code', '505'), status: 'Billable',
    });
  });

  it('reads datetimes with or without an offset', () => {
    expect(restDateTime('2026-12-06T12:47:04-08:00', ctx())).toBe('2026-12-06T20:47:04Z');
    expect(restDateTime('2026-12-06 12:47:04', ctx())).toBe('2026-12-06T20:47:04Z');
    expect(restDateTime(undefined, ctx())).toBeNull();
  });
});
