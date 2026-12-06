import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { ApPayment, ApPaymentLineItem } from '../../../src/agave/schemas/ap-payment.js';
import { apPaymentLineMapper, apPaymentMapper, paymentMethodOf } from '../../../src/mappers/ap-payment.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import type { NsPaymentApplyRow, NsPaymentRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = { timeZone: 'America/Los_Angeles', subsidiaryId: '1', paymentMethodField: null } as AccountSettings;
const ctx = (s = settings): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings: s, includeSourceData: false });

const row: NsPaymentRow = {
  id: '2001', tranid: '5000', entity: '101', trandate: '2026-03-20', memo: 'Payment 2001', foreigntotal: '15230.5', status: 'Paid',
  tobeprinted: 'T', voided: 'F', bankaccount: '1', paymentmethod: null,
  datecreated: '2026-03-20 09:00:00', lastmodifieddate: '2026-03-20 09:00:00',
};
const line: NsPaymentApplyRow = { payment: '2001', line: '2', bill: '1009', amount: '1200', datecreated: row.datecreated, lastmodifieddate: row.lastmodifieddate };

describe('apPaymentMapper.toAgave', () => {
  it('maps a check payment', () => {
    const p = apPaymentMapper(settings).toAgave(row, ctx());
    expect(ApPayment.parse(p)).toEqual(p);
    expect(p).toEqual({
      id: toAgaveId('acct1', 'ap_payment', '2001'), source_id: '2001',
      source_create_time: '2026-03-20T16:00:00Z', source_update_time: '2026-03-20T16:00:00Z',
      number: '5000', payment_date: '2026-03-20', payment_method: 'Check', status: 'Paid', description: 'Payment 2001',
      vendor_id: toAgaveId('acct1', 'vendor', '101'), bank_account_id: toAgaveId('acct1', 'bank_account', '1'),
      total_amount: '15230.50', line_items: [],
    });
  });

  it('maps a voided payment to Voided with a zero total', () => {
    expect(apPaymentMapper(settings).toAgave({ ...row, voided: 'T', status: 'Paid', foreigntotal: '15230.5' }, ctx()))
      .toMatchObject({ status: 'Voided', total_amount: '0.00' });
  });
});

describe('paymentMethodOf', () => {
  it('derives Check or Electronic, or uses the configured field', () => {
    expect(paymentMethodOf({ tobeprinted: 'F', tranid: '1043', paymentmethod: null }, settings)).toBe('Check');
    expect(paymentMethodOf({ tobeprinted: 'T', tranid: null, paymentmethod: null }, settings)).toBe('Check');
    expect(paymentMethodOf({ tobeprinted: 'F', tranid: 'ACH-77', paymentmethod: null }, settings)).toBe('Electronic');
    expect(paymentMethodOf({ tobeprinted: 'F', tranid: null, paymentmethod: null }, settings)).toBe('Electronic');
    const custom = { ...settings, paymentMethodField: 'custbody_pay_method' };
    expect(paymentMethodOf({ tobeprinted: 'T', tranid: '1', paymentmethod: 'Wire' }, custom)).toBe('Wire');
  });

  it('selects the configured field through BUILTIN.DF', () => {
    const custom = { ...settings, paymentMethodField: 'custbody_pay_method' };
    expect(apPaymentMapper(custom).byIdQuery('2001', custom).build()).toContain('BUILTIN.DF(t.custbody_pay_method) AS paymentmethod');
    expect(apPaymentMapper(settings).byIdQuery('2001', settings).build()).toContain('NULL AS paymentmethod');
  });
});

describe('apPaymentLineMapper', () => {
  const lm = apPaymentLineMapper(settings);
  it('maps an application to a bill', () => {
    const l = lm.toAgave(line, ctx());
    expect(ApPaymentLineItem.parse(l)).toEqual(l);
    expect(l).toMatchObject({
      id: toAgaveId('acct1', 'ap_payment_line_item', '2001:2'), source_id: '2',
      ap_payment_id: toAgaveId('acct1', 'ap_payment', '2001'), ap_invoice_id: toAgaveId('acct1', 'ap_invoice', '1009'),
      total_amount: '1200.00', discount_taken_amount: null,
    });
  });

  it('queries links of type Payment for the given payments', () => {
    const sql = lm.linesQuery(['2001', '2002'], settings).build();
    expect(sql).toContain("l.linktype = 'Payment'");
    expect(sql).toMatch(/l\.nextdoc IN \(2001, ?2002\)/);
    expect(lm.byIdQuery('2001:2', settings).build()).toMatch(/l\.nextdoc = 2001.*l\.nextline = 2/s);
  });
});
