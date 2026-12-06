import { z } from 'zod';
import { BaseRecord, Decimal, IsoDate, Money } from './common.js';

export const AP_INVOICE_LINE_TYPES = ['ItemBasedExpenseLineDetail', 'AccountBasedExpenseLineDetail'] as const;

/** Lines of a vendor bill or vendor credit (mainline = 'F', taxline = 'F'). ApInvoiceLineItemCreate arrives in M7. */
export const ApInvoiceLineItem = BaseRecord.extend({
  ap_invoice_id: z.uuid(),
  /** NetSuite line sequence number. */
  number: z.string().nullable(),
  type: z.enum(AP_INVOICE_LINE_TYPES),
  description: z.string().nullable(),
  /** Positive for costs; negative on the Retainage Payable account for retainage held. */
  amount: Money,
  quantity: Decimal.nullable(),
  unit_cost: Decimal.nullable(),
  item_id: z.uuid().nullable(),
  ledger_account_id: z.uuid().nullable(),
  /** The job (project) on the line, as Agave's collection names it. */
  customer_id: z.uuid().nullable(),
  cost_code_id: z.uuid().nullable(),
  cost_type_id: z.uuid().nullable(),
  status: z.enum(['Billable', 'NotBillable']),
  /** PO / subcontract link; null in v1 (docs/field-mapping.md, verify). */
  contract: z.object({ id: z.uuid(), type: z.string(), line_item_id: z.uuid().nullable() }).nullable(),
});
export type ApInvoiceLineItem = z.infer<typeof ApInvoiceLineItem>;

/** Vendor bills and vendor credits. ApInvoiceCreate arrives in M7. */
export const ApInvoice = BaseRecord.extend({
  number: z.string().nullable(),
  type: z.enum(['Vendor Bill', 'Vendor Credit']),
  /** NetSuite status text: Open, Paid In Full, Pending Approval, ... (verify Agave's values) */
  status: z.string().nullable(),
  issue_date: IsoDate.nullable(),
  due_date: IsoDate.nullable(),
  description: z.string().nullable(),
  vendor_id: z.uuid().nullable(),
  /** Amount due: lines including negative retainage lines. */
  total_amount: Money.nullable(),
  contract: z.object({ id: z.uuid(), type: z.string() }).nullable(),
  line_items: z.array(ApInvoiceLineItem),
});
export type ApInvoice = z.infer<typeof ApInvoice>;
