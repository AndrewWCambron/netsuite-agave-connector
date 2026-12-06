import { z } from 'zod';
import { AgaveRawId, BaseRecord, Decimal, IsoDate, Money } from './common.js';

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

/** Agave's collection sends numbers in some places ("amount": 100) and strings in others. */
const numberText = (schema: z.ZodType<string>) => z.preprocess((v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : v), schema);
const SourceData = z.record(z.string(), z.unknown());

export const MAX_LINES = 500;

export const ApInvoiceLineItemCreate = z.object({
  /** Optional; inferred from item_id (or a cost-code item) vs an account. Must match when sent. */
  type: z.enum(AP_INVOICE_LINE_TYPES).optional(),
  amount: numberText(Money),
  description: z.string().max(4000).nullish(),
  quantity: numberText(Decimal).nullish(),
  unit_cost: numberText(Decimal).nullish(),
  item_id: AgaveRawId.nullish(),
  ledger_account_id: AgaveRawId.nullish(),
  /** Alias of ledger_account_id seen in Agave's collection. */
  account_id: AgaveRawId.nullish(),
  customer_id: AgaveRawId.nullish(),
  cost_code_id: AgaveRawId.nullish(),
  cost_type_id: AgaveRawId.nullish(),
  status: z.enum(['Billable', 'NotBillable']).nullish(),
  /** Subcontract / PO links are after v1: any non-null value is rejected with 422. */
  contract: z.unknown().optional(),
  source_data: SourceData.optional(),
});
export type ApInvoiceLineItemCreate = z.infer<typeof ApInvoiceLineItemCreate>;

export const ApInvoiceCreate = z.object({
  vendor_id: AgaveRawId,
  /** Anything but "Vendor Credit" creates a vendor bill (the collection sends "Voucher"). */
  type: z.string().max(64).nullish(),
  number: z.string().min(1).max(45).nullish(),
  issue_date: IsoDate.nullish(),
  due_date: IsoDate.nullish(),
  description: z.string().max(4000).nullish(),
  /** When sent, must equal the sum of line amounts (retainage included). */
  total_amount: numberText(Money).nullish(),
  contract: z.unknown().optional(),
  line_items: z.array(ApInvoiceLineItemCreate).min(1).max(MAX_LINES),
  source_data: SourceData.optional(),
});
export type ApInvoiceCreate = z.infer<typeof ApInvoiceCreate>;
