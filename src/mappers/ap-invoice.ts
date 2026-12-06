import type { ApInvoice, ApInvoiceCreate, ApInvoiceLineItem, ApInvoiceLineItemCreate } from '../agave/schemas/ap-invoice.js';
import { ApiError } from '../middleware/errors.js';
import { formatMoney, parseMoney } from '../lib/money.js';
import { condition, escapeLiteral, expr, SuiteQLBuilder, type SuiteQLCondition, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsBillLineRow, NsBillRow } from '../netsuite/types.js';
import { costCodeMapper, costTypeMapper, lineCostColumns } from './cost-code.js';
import { itemMapper } from './item.js';
import { ledgerAccountMapper } from './ledger-account.js';
import { projectMapper } from './project.js';
import { validateRetainage, validateTotals, type RetainageCheckLine } from './retainage.js';
import { vendorMapper } from './vendor.js';
import {
  baseFields, codeNames, copySourceData, decimalOrNull, nullIfEmpty, refId, selectDate, selectDateTime, toUtc,
} from './shared.js';
import type { AccountSettings, LineItemMapper, MapContext, ReferenceRequest, ResolvedRefs, WritableMapper } from './types.js';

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

export const apInvoiceMapper: WritableMapper<NsBillRow, ApInvoice, ApInvoiceCreate> = {
  objectType: 'ap_invoice',
  netsuiteRecordType: 'vendorbill',
  restRecordType: 'vendorBill',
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
  referencesOf: (body, settings) => apInvoiceReferences(body, settings),
  validate: (body, refs, settings) => validateApInvoice(body, refs, settings),
  toNetSuite: (body, refs, settings) => apInvoiceToNetSuite(body, refs, settings),
  fromRecord: (record, ctx, _body, refs) => apInvoiceFromRecord(record, ctx, refs),
};

// ---------------------------------------------------------------------------------------------
// Writes (M7)

type Line = ApInvoiceLineItemCreate;
type LineType = ApInvoiceLineItem['type'];
const linePath = (i: number, field: string): string => `line_items[${i}].${field}`;

/** The line's account reference: ledger_account_id, or account_id (Agave's collection uses both). */
function accountRawId(line: Line, i: number): string | null {
  const a = line.ledger_account_id ?? null;
  const b = line.account_id ?? null;
  if (a !== null && b !== null && a !== b) {
    throw new ApiError(422, 'invalid_line', `${linePath(i, 'ledger_account_id')} and account_id differ; send one`);
  }
  return a ?? b;
}

/** Item line when it names an item, or (other_charge_item design) a cost code, which is an item. */
export function lineTypeOf(line: Line, settings: AccountSettings): LineType {
  const costCodeIsItem = settings.costCodeDesign === 'other_charge_item' && (line.cost_code_id ?? null) !== null;
  return (line.item_id ?? null) !== null || costCodeIsItem ? 'ItemBasedExpenseLineDetail' : 'AccountBasedExpenseLineDetail';
}

export function apInvoiceReferences(body: ApInvoiceCreate, settings: AccountSettings): ReferenceRequest[] {
  const costCodes = costCodeMapper(settings);
  const costTypes = costTypeMapper(settings);
  const refs: ReferenceRequest[] = [{ field: 'vendor_id', rawId: body.vendor_id, target: vendorMapper }];
  body.line_items.forEach((line, i) => {
    const add = (field: string, rawId: string | null | undefined, target: ReferenceRequest['target']): void => {
      if (rawId !== null && rawId !== undefined) refs.push({ field: linePath(i, field), rawId, target });
    };
    add('item_id', line.item_id, itemMapper);
    add('ledger_account_id', accountRawId(line, i), ledgerAccountMapper);
    add('customer_id', line.customer_id, projectMapper);
    add('cost_code_id', line.cost_code_id, costCodes);
    if ((line.cost_type_id ?? null) !== null) {
      if (costTypes === null) throw new ApiError(422, 'unsupported_field', `${linePath(i, 'cost_type_id')}: this account has no cost types configured`);
      add('cost_type_id', line.cost_type_id, costTypes);
    }
  });
  return refs;
}

/** The NetSuite account an expense line posts to: its own, else the cost type's job cost account, else the default. */
export function expenseAccountOf(i: number, refs: ResolvedRefs, settings: AccountSettings): string {
  const own = refs.get(linePath(i, 'ledger_account_id'));
  if (own) return own.netsuiteId;
  const costType = refs.get(linePath(i, 'cost_type_id'))?.row as { name?: string } | undefined;
  const code = costType?.name;
  if (code !== undefined && Object.hasOwn(settings.costTypeAccounts, code)) return settings.costTypeAccounts[code] as string;
  return settings.defaultJobCostAccountId;
}

export function validateApInvoice(body: ApInvoiceCreate, refs: ResolvedRefs, settings: AccountSettings): void {
  const unsupported = (field: string, why: string): ApiError => new ApiError(422, 'unsupported_field', `${field}: ${why}`);
  if (body.contract !== undefined && body.contract !== null) throw unsupported('contract', 'subcontract and PO links are not supported yet');
  if (body.type === 'Vendor Credit') throw unsupported('type', 'vendor credits cannot be created yet');

  const checks: RetainageCheckLine[] = body.line_items.map((line, i) => {
    if (line.contract !== undefined && line.contract !== null) throw unsupported(linePath(i, 'contract'), 'subcontract and PO links are not supported yet');
    const type = lineTypeOf(line, settings);
    if (line.type !== undefined && line.type !== type) {
      throw new ApiError(422, 'invalid_line', `line_items[${i}].type is ${line.type} but the line ${type === 'ItemBasedExpenseLineDetail' ? 'names an item' : 'has no item'}`);
    }
    if (settings.costCodeDesign === 'other_charge_item' && (line.item_id ?? null) !== null && (line.cost_code_id ?? null) !== null) {
      throw new ApiError(422, 'invalid_line', `line_items[${i}]: cost codes are items in this account; send item_id or cost_code_id, not both`);
    }
    if (type === 'ItemBasedExpenseLineDetail' && accountRawId(line, i) !== null) {
      throw new ApiError(422, 'invalid_line', `line_items[${i}]: item lines take their account from the item; omit ledger_account_id`);
    }
    return {
      index: i,
      amount: line.amount,
      type,
      accountNetsuiteId: type === 'AccountBasedExpenseLineDetail' ? expenseAccountOf(i, refs, settings) : null,
    };
  });
  validateRetainage(checks, settings.retainageAccountId);
  validateTotals(body.total_amount, body.line_items.map((l) => l.amount));
}

const idRef = (id: string | undefined): { id: string } | undefined => (id === undefined ? undefined : { id });
function compactObj(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null));
}
const toNumber = (v: string | null | undefined): number | undefined => (v === null || v === undefined ? undefined : Number(v));
/** REST amounts are JSON numbers; cents → dollars is exact for amounts below 2^53 cents / 100. */
const restAmount = (money: string): number => parseMoney(money) / 100;

export function apInvoiceToNetSuite(body: ApInvoiceCreate, refs: ResolvedRefs, settings: AccountSettings): Record<string, unknown> {
  const items: Array<Record<string, unknown>> = [];
  const expenses: Array<Record<string, unknown>> = [];
  const nsId = (field: string): string | undefined => refs.get(field)?.netsuiteId;

  body.line_items.forEach((line, i) => {
    const costCode = nsId(linePath(i, 'cost_code_id'));
    const common: Record<string, unknown> = {
      customer: idRef(nsId(linePath(i, 'customer_id'))),
      isBillable: line.status === undefined || line.status === null ? undefined : line.status === 'Billable',
      ...(settings.costTypeSegmentId !== null ? { [settings.costTypeSegmentId]: idRef(nsId(linePath(i, 'cost_type_id'))) } : {}),
    };
    if (settings.costCodeDesign === 'custom_segment' && settings.costCodeSegmentId !== null) common[settings.costCodeSegmentId] = idRef(costCode);
    // (verify) the REST field for a line's project task.
    if (settings.costCodeDesign === 'project_task') common.projectTask = idRef(costCode);

    if (lineTypeOf(line, settings) === 'ItemBasedExpenseLineDetail') {
      const item = nsId(linePath(i, 'item_id')) ?? costCode;
      items.push(copySourceData(compactObj({
        ...common, item: idRef(item), quantity: toNumber(line.quantity), rate: toNumber(line.unit_cost),
        amount: restAmount(line.amount), description: line.description,
      }), line.source_data));
    } else {
      expenses.push(copySourceData(compactObj({
        ...common, account: idRef(expenseAccountOf(i, refs, settings)), amount: restAmount(line.amount), memo: line.description,
      }), line.source_data));
    }
  });

  const header = compactObj({
    entity: idRef(nsId('vendor_id')),
    subsidiary: idRef(settings.subsidiaryId ?? undefined),
    tranId: body.number,
    tranDate: body.issue_date,
    dueDate: body.due_date,
    memo: body.description,
    ...(items.length > 0 ? { item: { items } } : {}),
    ...(expenses.length > 0 ? { expense: { items: expenses } } : {}),
  });
  // externalId belongs to idempotency (rule 6), so source_data can't replace it.
  const { externalId: _ignored, ...sourceData } = body.source_data ?? {};
  return copySourceData(header, body.source_data === undefined ? undefined : sourceData);
}

// ---------------------------------------------------------------------------------------------
// Read-back from the REST record

type Rec = Record<string, unknown>;
const refOf = (v: unknown): string | null => {
  const id = (v as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
};
const textOf = (v: unknown): string | null => (typeof v === 'string' ? nullIfEmpty(v) : typeof v === 'number' ? String(v) : null);
const sublist = (v: unknown): Rec[] => {
  const items = (v as { items?: unknown } | undefined)?.items;
  return Array.isArray(items) ? (items as Rec[]) : [];
};

/** REST datetimes are ISO with an offset; a bare 'YYYY-MM-DD HH:MM:SS' is account-zone time. */
export function restDateTime(v: unknown, ctx: MapContext): string | null {
  const s = textOf(v);
  if (s === null) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 19)}Z`;
  }
  return toUtc(s.replace('T', ' ').slice(0, 19), ctx);
}

/** REST numbers → money string (via text, never float arithmetic). */
function restMoney(v: unknown): string {
  const s = textOf(v);
  return s === null ? '0.00' : formatMoney(parseMoney(s));
}

export function apInvoiceFromRecord(record: Rec, ctx: MapContext, refs: ResolvedRefs): ApInvoice {
  const { settings } = ctx;
  const billId = String(record.id);
  const created = restDateTime(record.createdDate, ctx);
  const updated = restDateTime(record.lastModifiedDate, ctx);
  // Under other_charge_item, an item line's item is its cost code when the caller sent it as one.
  const costCodeItems = new Set([...refs].filter(([k]) => k.endsWith('.cost_code_id')).map(([, v]) => v.netsuiteId));

  const lines = [
    ...sublist(record.item).map((l) => ({ l, isItem: true })),
    ...sublist(record.expense).map((l) => ({ l, isItem: false })),
  ].sort((a, b) => Number(a.l.line) - Number(b.l.line));

  const lineItems: ApInvoiceLineItem[] = lines.map(({ l, isItem }) => {
    const lineId = String(l.line);
    const item = isItem ? refOf(l.item) : null;
    let costCode: string | null = null;
    if (settings.costCodeDesign === 'custom_segment' && settings.costCodeSegmentId !== null) costCode = refOf(l[settings.costCodeSegmentId]);
    if (settings.costCodeDesign === 'project_task') costCode = refOf(l.projectTask);
    if (settings.costCodeDesign === 'other_charge_item' && item !== null && costCodeItems.has(item)) costCode = item;
    return {
      id: ctx.ids.agaveId('ap_invoice_line_item', `${billId}:${lineId}`) as string,
      source_id: lineId,
      source_create_time: created,
      source_update_time: updated,
      ...(ctx.includeSourceData ? { source_data: l } : {}),
      ap_invoice_id: ctx.ids.agaveId('ap_invoice', billId) as string,
      number: lineId,
      type: isItem ? 'ItemBasedExpenseLineDetail' : 'AccountBasedExpenseLineDetail',
      description: textOf(isItem ? l.description : l.memo),
      amount: restMoney(l.amount),
      quantity: isItem ? decimalOrNull(textOf(l.quantity)) : null,
      unit_cost: isItem ? decimalOrNull(textOf(l.rate)) : null,
      item_id: refId(ctx, 'item', item),
      ledger_account_id: isItem ? null : refId(ctx, 'ledger_account', refOf(l.account)),
      customer_id: refId(ctx, 'project', refOf(l.customer)),
      cost_code_id: refId(ctx, 'cost_code', costCode),
      cost_type_id: settings.costTypeSegmentId === null ? null : refId(ctx, 'cost_type', refOf(l[settings.costTypeSegmentId])),
      status: l.isBillable === true ? 'Billable' : 'NotBillable',
      contract: null,
    };
  });

  return {
    id: ctx.ids.agaveId('ap_invoice', billId) as string,
    source_id: billId,
    source_create_time: created,
    source_update_time: updated,
    ...(ctx.includeSourceData ? { source_data: record } : {}),
    number: textOf(record.tranId),
    type: 'Vendor Bill',
    status: textOf((record.status as { refName?: unknown } | undefined)?.refName),
    issue_date: textOf(record.tranDate)?.slice(0, 10) ?? null,
    due_date: textOf(record.dueDate)?.slice(0, 10) ?? null,
    description: textOf(record.memo),
    vendor_id: refId(ctx, 'vendor', refOf(record.entity)),
    total_amount: record.total === undefined || record.total === null ? null : restMoney(record.total),
    contract: null,
    line_items: lineItems,
  };
}
