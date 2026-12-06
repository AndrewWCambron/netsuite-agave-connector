import type { ApInvoice, ApInvoiceLineItem } from '../agave/schemas/ap-invoice.js';
import { formatMoney, parseMoney } from '../lib/money.js';
import { condition, escapeLiteral, expr, SuiteQLBuilder, type SuiteQLCondition, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsBillLineRow, NsBillRow } from '../netsuite/types.js';
import { lineCostColumns } from './cost-code.js';
import {
  baseFields, codeNames, decimalOrNull, nullIfEmpty, refId, selectDate, selectDateTime, toUtc,
} from './shared.js';
import type { AccountSettings, LineItemMapper, Mapper } from './types.js';

export const BILL_TYPES = codeNames({ VendBill: 'Vendor Bill', VendCred: 'Vendor Credit' });
const TYPE_LITERALS = [escapeLiteral('VendBill'), escapeLiteral('VendCred')];

function money(v: string | null): string | null {
  return nullIfEmpty(v) === null ? null : formatMoney(parseMoney(v as string));
}

/** NetSuite stores bill expense/item lines with the opposite sign; vendor credit lines keep theirs. (verify credits) */
export function lineAmount(row: Pick<NsBillLineRow, 'netamount' | 'billtype'>): string {
  const cents = nullIfEmpty(row.netamount) === null ? 0 : parseMoney(row.netamount as string);
  return formatMoney(row.billtype === 'VendBill' ? -cents : cents);
}

// ---------------------------------------------------------------------------------------------
// Lines

const LINE_COLUMNS = [
  'bill', 'billtype', 'id', 'linesequencenumber', 'item', 'expenseaccount', 'entity', 'memo', 'quantity', 'rate', 'netamount',
  'isbillable', 'costcode', 'costtype', 'datecreated', 'lastmodifieddate',
] as const;
const LINE_ORDER: SuiteQLOrder[] = [{ column: 'tl.transaction', dir: 'ASC' }, { column: 'tl.id', dir: 'ASC' }];

/** `${billId}:${lineId}` → parts; anything else is a programming error (IdMap only holds what we wrote). */
export function splitLineId(netsuiteId: string): { bill: string; line: string } {
  const m = /^(\d{1,18}):(\d{1,9})$/.exec(netsuiteId);
  if (!m) throw new Error('Malformed line ID');
  return { bill: m[1] as string, line: m[2] as string };
}

function linesBase(settings: AccountSettings): SuiteQLBuilder {
  const cost = lineCostColumns(settings);
  const q = new SuiteQLBuilder()
    .select(
      'tl.transaction AS bill', 't.type AS billtype', 'tl.id', 'tl.linesequencenumber', 'tl.item', 'tl.expenseaccount', 'tl.entity',
      'tl.memo', 'tl.quantity', 'tl.rate', 'tl.netamount', 'tl.isbillable', cost.costCodeSelect, cost.costTypeSelect,
      selectDateTime('t.createddate', 'datecreated'), selectDateTime('t.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('transactionline', 'tl')
    .leftJoin('transaction', 't', 't.id = tl.transaction');
  for (const j of cost.joins) q.leftJoin(j.table, j.alias, j.on);
  return q.where(
    condition('tl.mainline', '=', escapeLiteral('F')),
    condition('tl.taxline', '=', escapeLiteral('F')),
    condition('t.type', 'IN', TYPE_LITERALS),
  );
}

export function apInvoiceLineMapper(settings: AccountSettings): LineItemMapper<NsBillLineRow, ApInvoiceLineItem> {
  const cost = lineCostColumns(settings);
  return {
    objectType: 'ap_invoice_line_item',
    parentObjectType: 'ap_invoice',
    netsuiteRecordType: 'transactionline',
    columns: LINE_COLUMNS,
    defaultOrder: LINE_ORDER,
    filterFields: {
      description: { column: 'tl.memo', type: 'string' },
      item_id: { column: 'tl.item', type: 'id', objectType: 'item' },
      ledger_account_id: { column: 'tl.expenseaccount', type: 'id', objectType: 'ledger_account' },
      customer_id: { column: 'tl.entity', type: 'id', objectType: 'project' },
      cost_code_id: { column: cost.costCodeColumn, type: 'id', objectType: 'cost_code' },
      ...(cost.costTypeColumn === null ? {} : { cost_type_id: { column: cost.costTypeColumn, type: 'id' as const, objectType: 'cost_type' as const } }),
      status: {
        column: 'tl.isbillable', type: 'string',
        toNetSuite: (v) => (v === 'Billable' ? 'T' : v === 'NotBillable' ? 'F' : null),
      },
      source_id: { column: 'tl.id', type: 'number' },
    },
    parentIdOf: (row) => row.bill,
    linesQuery: (parentIds, s) => linesBase(s).where(condition('tl.transaction', 'IN', parentIds.map((id) => escapeLiteral(Number(id))))),
    listQuery: (where, order, s) => linesBase(s).where(...where).orderBy(...order),
    byIdQuery: (netsuiteId, s) => {
      const { bill, line } = splitLineId(netsuiteId);
      return linesBase(s).where(
        condition('tl.transaction', '=', escapeLiteral(Number(bill))),
        condition('tl.id', '=', escapeLiteral(Number(line))),
      );
    },
    toAgave: (row, ctx) => {
      const isItem = nullIfEmpty(row.item) !== null;
      return {
        id: ctx.ids.agaveId('ap_invoice_line_item', `${row.bill}:${row.id}`) as string,
        source_id: row.id,
        source_create_time: toUtc(row.datecreated, ctx),
        source_update_time: toUtc(row.lastmodifieddate, ctx),
        ...(ctx.includeSourceData ? { source_data: row as unknown as Record<string, unknown> } : {}),
        ap_invoice_id: ctx.ids.agaveId('ap_invoice', row.bill) as string,
        number: nullIfEmpty(row.linesequencenumber),
        type: isItem ? 'ItemBasedExpenseLineDetail' : 'AccountBasedExpenseLineDetail',
        description: nullIfEmpty(row.memo),
        amount: lineAmount(row),
        quantity: isItem ? decimalOrNull(row.quantity) : null,
        unit_cost: isItem ? decimalOrNull(row.rate) : null,
        item_id: isItem ? refId(ctx, 'item', row.item) : null,
        ledger_account_id: isItem ? null : refId(ctx, 'ledger_account', row.expenseaccount),
        customer_id: refId(ctx, 'project', row.entity),
        cost_code_id: refId(ctx, 'cost_code', row.costcode),
        cost_type_id: refId(ctx, 'cost_type', row.costtype),
        status: row.isbillable === 'T' ? 'Billable' : 'NotBillable',
        contract: null,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Header

const BILL_COLUMNS = [
  'id', 'type', 'tranid', 'entity', 'trandate', 'duedate', 'memo', 'foreigntotal', 'status', 'datecreated', 'lastmodifieddate',
] as const;

function billBase(settings: AccountSettings): SuiteQLBuilder {
  const q = new SuiteQLBuilder()
    .select(
      't.id', 't.type', 't.tranid', 't.entity', selectDate('t.trandate', 'trandate'), selectDate('t.duedate', 'duedate'), 't.memo',
      't.foreigntotal', 'BUILTIN.DF(t.status) AS status',
      selectDateTime('t.createddate', 'datecreated'), selectDateTime('t.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('transaction', 't')
    .where(condition('t.type', 'IN', TYPE_LITERALS));
  if (settings.subsidiaryId !== null) q.where(condition('t.subsidiary', '=', escapeLiteral(Number(settings.subsidiaryId))));
  return q;
}

/** Read side; toNetSuite/referencesOf arrive with AP invoice writes (M7). */
export const apInvoiceMapper: Mapper<NsBillRow, ApInvoice> = {
  objectType: 'ap_invoice',
  netsuiteRecordType: 'vendorbill',
  columns: BILL_COLUMNS,
  defaultOrder: [{ column: 't.id', dir: 'ASC' }],
  filterFields: {
    number: { column: 't.tranid', type: 'string' },
    type: { column: 't.type', type: 'string', toNetSuite: BILL_TYPES.toCode },
    status: { column: expr('BUILTIN.DF(t.status)'), type: 'string' },
    issue_date: { column: 't.trandate', type: 'date' },
    due_date: { column: 't.duedate', type: 'date' },
    description: { column: 't.memo', type: 'string' },
    vendor_id: { column: 't.entity', type: 'id', objectType: 'vendor' },
    total_amount: { column: 't.foreigntotal', type: 'number' },
    source_id: { column: 't.id', type: 'number' },
    source_create_time: { column: 't.createddate', type: 'datetime' },
    source_update_time: { column: 't.lastmodifieddate', type: 'datetime' },
  },
  children: { field: 'line_items', mapperFor: apInvoiceLineMapper },
  listQuery: (where: SuiteQLCondition[], order, settings) => billBase(settings).where(...where).orderBy(...order),
  byIdQuery: (id, settings) => billBase(settings).where(condition('t.id', '=', escapeLiteral(Number(id)))),
  toAgave: (row, ctx) => ({
    ...baseFields(row, 'ap_invoice', ctx, row),
    number: nullIfEmpty(row.tranid),
    type: row.type === 'VendCred' ? 'Vendor Credit' : 'Vendor Bill',
    status: nullIfEmpty(row.status),
    issue_date: nullIfEmpty(row.trandate),
    due_date: nullIfEmpty(row.duedate),
    description: nullIfEmpty(row.memo),
    vendor_id: refId(ctx, 'vendor', row.entity),
    total_amount: money(row.foreigntotal),
    contract: null,
    // Filled by the service from one lines query per page (Mapper.children).
    line_items: [],
  }),
};
