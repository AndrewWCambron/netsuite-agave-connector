import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { ApInvoice, ApInvoiceLineItem } from '../../../src/agave/schemas/ap-invoice.js';
import { apInvoiceLineMapper, apInvoiceMapper, lineAmount, splitLineId } from '../../../src/mappers/ap-invoice.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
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
