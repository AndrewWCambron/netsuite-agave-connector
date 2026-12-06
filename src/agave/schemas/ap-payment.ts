import { z } from 'zod';
import { BaseRecord, IsoDate, Money } from './common.js';

export const PAYMENT_METHODS = ['Check', 'Electronic'] as const;

/** One bill a vendor payment was applied to (previoustransactionlinelink). */
export const ApPaymentLineItem = BaseRecord.extend({
  ap_payment_id: z.uuid(),
  ap_invoice_id: z.uuid().nullable(),
  /** Amount applied to that bill. */
  total_amount: Money,
  /** Not available from the link table; null in v1 (docs/field-mapping.md, verify). */
  discount_taken_amount: Money.nullable(),
});
export type ApPaymentLineItem = z.infer<typeof ApPaymentLineItem>;

/** Vendor payments (transaction type VendPymt). */
export const ApPayment = BaseRecord.extend({
  number: z.string().nullable(),
  payment_date: IsoDate.nullable(),
  payment_method: z.string().nullable(),
  /** NetSuite status text (Paid, Voided, ...). */
  status: z.string().nullable(),
  description: z.string().nullable(),
  vendor_id: z.uuid().nullable(),
  bank_account_id: z.uuid().nullable(),
  total_amount: Money.nullable(),
  line_items: z.array(ApPaymentLineItem),
});
export type ApPayment = z.infer<typeof ApPayment>;
