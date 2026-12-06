import type { ApPayment, ApPaymentLineItem } from '../agave/schemas/ap-payment.js';
import { formatMoney, parseMoney } from '../lib/money.js';
import { condition, escapeLiteral, expr, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsPaymentApplyRow, NsPaymentRow } from '../netsuite/types.js';
import { splitLineId } from './ap-invoice.js';
import { baseFields, nullIfEmpty, refId, selectDate, selectDateTime, toUtc } from './shared.js';
import type { AccountSettings, LineItemMapper, Mapper } from './types.js';

const PAYMENT_TYPE = escapeLiteral('VendPymt');
const LINK_TYPE = escapeLiteral('Payment');

function money(v: string | null): string | null {
  return nullIfEmpty(v) === null ? null : formatMoney(parseMoney(v as string));
}

/**
 * docs/design-decisions.md §4: the configured field's value when the account has one;
 * otherwise Check when the payment is to be printed or carries a check number, else Electronic.
 */
export function paymentMethodOf(row: Pick<NsPaymentRow, 'tobeprinted' | 'tranid' | 'paymentmethod'>, settings: AccountSettings): string | null {
  if (settings.paymentMethodField !== null) return nullIfEmpty(row.paymentmethod);
  if (row.tobeprinted === 'T' || /^\d+$/.test(row.tranid ?? '')) return 'Check';
  return 'Electronic';
}

// ---------------------------------------------------------------------------------------------
// Lines: one per bill the payment was applied to

const LINE_COLUMNS = ['payment', 'line', 'bill', 'amount', 'datecreated', 'lastmodifieddate'] as const;
const LINE_ORDER: SuiteQLOrder[] = [{ column: 'l.nextdoc', dir: 'ASC' }, { column: 'l.nextline', dir: 'ASC' }];

function linesBase(): SuiteQLBuilder {
  return new SuiteQLBuilder()
    .select(
      'l.nextdoc AS payment', 'l.nextline AS line', 'l.previousdoc AS bill', 'l.foreignamount AS amount',
      selectDateTime('t.createddate', 'datecreated'), selectDateTime('t.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('previoustransactionlinelink', 'l')
    .leftJoin('transaction', 't', 't.id = l.nextdoc')
    .where(condition('l.linktype', '=', LINK_TYPE), condition('t.type', '=', PAYMENT_TYPE));
}

export function apPaymentLineMapper(_settings: AccountSettings): LineItemMapper<NsPaymentApplyRow, ApPaymentLineItem> {
  return {
    objectType: 'ap_payment_line_item',
    parentObjectType: 'ap_payment',
    netsuiteRecordType: 'previoustransactionlinelink',
    columns: LINE_COLUMNS,
    defaultOrder: LINE_ORDER,
    filterFields: {
      ap_invoice_id: { column: 'l.previousdoc', type: 'id', objectType: 'ap_invoice' },
      total_amount: { column: 'l.foreignamount', type: 'number' },
      source_id: { column: 'l.nextline', type: 'number' },
    },
    parentIdOf: (row) => row.payment,
    linesQuery: (parentIds) => linesBase().where(condition('l.nextdoc', 'IN', parentIds.map((id) => escapeLiteral(Number(id))))),
    listQuery: (where, order) => linesBase().where(...where).orderBy(...order),
    byIdQuery: (netsuiteId) => {
      const { bill: payment, line } = splitLineId(netsuiteId);
      return linesBase().where(
        condition('l.nextdoc', '=', escapeLiteral(Number(payment))),
        condition('l.nextline', '=', escapeLiteral(Number(line))),
      );
    },
    toAgave: (row, ctx) => ({
      id: ctx.ids.agaveId('ap_payment_line_item', `${row.payment}:${row.line}`) as string,
      source_id: row.line,
      source_create_time: toUtc(row.datecreated, ctx),
      source_update_time: toUtc(row.lastmodifieddate, ctx),
      ...(ctx.includeSourceData ? { source_data: row as unknown as Record<string, unknown> } : {}),
      ap_payment_id: ctx.ids.agaveId('ap_payment', row.payment) as string,
      ap_invoice_id: refId(ctx, 'ap_invoice', row.bill),
      total_amount: money(row.amount) ?? '0.00',
      discount_taken_amount: null,
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Header

const PAYMENT_COLUMNS = [
  'id', 'tranid', 'entity', 'trandate', 'memo', 'foreigntotal', 'status', 'tobeprinted', 'voided', 'bankaccount', 'paymentmethod',
  'datecreated', 'lastmodifieddate',
] as const;

function paymentBase(settings: AccountSettings): SuiteQLBuilder {
  // paymentMethodField is validated as a lowercase identifier when settings are loaded (src/store/accounts.ts).
  const method = settings.paymentMethodField === null ? 'NULL AS paymentmethod' : `BUILTIN.DF(t.${settings.paymentMethodField}) AS paymentmethod`;
  const q = new SuiteQLBuilder()
    .select(
      't.id', 't.tranid', 't.entity', selectDate('t.trandate', 'trandate'), 't.memo', 't.foreigntotal', 'BUILTIN.DF(t.status) AS status',
      't.tobeprinted', 't.voided', 'ml.account AS bankaccount', method,
      selectDateTime('t.createddate', 'datecreated'), selectDateTime('t.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('transaction', 't')
    // Every transaction has exactly one main line, which carries the bank account.
    .leftJoin('transactionline', 'ml', 'ml.transaction = t.id')
    .where(condition('t.type', '=', PAYMENT_TYPE), condition('ml.mainline', '=', escapeLiteral('T')));
  if (settings.subsidiaryId !== null) q.where(condition('t.subsidiary', '=', escapeLiteral(Number(settings.subsidiaryId))));
  return q;
}

export function apPaymentMapper(settings: AccountSettings): Mapper<NsPaymentRow, ApPayment> {
  return {
    objectType: 'ap_payment',
    netsuiteRecordType: 'vendorpayment',
    columns: PAYMENT_COLUMNS,
    defaultOrder: [{ column: 't.id', dir: 'ASC' }],
    filterFields: {
      number: { column: 't.tranid', type: 'string' },
      payment_date: { column: 't.trandate', type: 'date' },
      status: { column: expr('BUILTIN.DF(t.status)'), type: 'string' },
      description: { column: 't.memo', type: 'string' },
      vendor_id: { column: 't.entity', type: 'id', objectType: 'vendor' },
      bank_account_id: { column: 'ml.account', type: 'id', objectType: 'bank_account' },
      total_amount: { column: 't.foreigntotal', type: 'number' },
      source_id: { column: 't.id', type: 'number' },
      source_create_time: { column: 't.createddate', type: 'datetime' },
      source_update_time: { column: 't.lastmodifieddate', type: 'datetime' },
    },
    children: { field: 'line_items', mapperFor: apPaymentLineMapper },
    listQuery: (where, order) => paymentBase(settings).where(...where).orderBy(...order),
    byIdQuery: (id) => paymentBase(settings).where(condition('t.id', '=', escapeLiteral(Number(id)))),
    toAgave: (row, ctx) => ({
      ...baseFields(row, 'ap_payment', ctx, row),
      number: nullIfEmpty(row.tranid),
      payment_date: nullIfEmpty(row.trandate),
      payment_method: paymentMethodOf(row, ctx.settings),
      status: row.voided === 'T' ? 'Voided' : nullIfEmpty(row.status),
      description: nullIfEmpty(row.memo),
      vendor_id: refId(ctx, 'vendor', row.entity),
      bank_account_id: refId(ctx, 'bank_account', row.bankaccount),
      total_amount: row.voided === 'T' ? '0.00' : money(row.foreigntotal),
      // Filled by the service from one lines query per page (Mapper.children).
      line_items: [],
    }),
  };
}
