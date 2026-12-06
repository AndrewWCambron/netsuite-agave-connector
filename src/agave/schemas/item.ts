import { z } from 'zod';
import { BaseRecord, Decimal, RecordStatus } from './common.js';

/** ItemCreate/Update are after v1. */
export const Item = BaseRecord.extend({
  name: z.string().nullable(),
  description: z.string().nullable(),
  /** Readable NetSuite item type: "Service", "Other Charge", "Non-inventory Item", ... */
  type: z.string().nullable(),
  status: RecordStatus,
  unit_cost: Decimal.nullable(),
  expense_account_id: z.uuid().nullable(),
  income_account_id: z.uuid().nullable(),
  asset_account_id: z.uuid().nullable(),
});
export type Item = z.infer<typeof Item>;
