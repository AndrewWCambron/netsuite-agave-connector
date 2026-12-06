import { z } from 'zod';
import { Address, AgaveRawId, BaseRecord, RecordStatus } from './common.js';

export const Vendor = BaseRecord.extend({
  name: z.string().nullable(),
  alternate_name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  fax: z.string().nullable(),
  website: z.string().nullable(),
  tax_number: z.string().nullable(),
  status: RecordStatus,
  address: Address.nullable(),
});
export type Vendor = z.infer<typeof Vendor>;

const text = (max: number) => z.string().max(max);

/** Every part optional on input; at least one must be non-empty on create. */
export const AddressInput = z.object({
  street_1: text(150).nullish(),
  street_2: text(150).nullish(),
  city: text(50).nullish(),
  state: text(30).nullish(),
  postal_code: text(36).nullish(),
  /** ISO 3166 alpha-2, as NetSuite's country list uses ("US"). */
  country: z.string().regex(/^[A-Z]{2}$/, 'Expected a two-letter country code like "US"').nullish(),
});
export type AddressInput = z.infer<typeof AddressInput>;

export const VendorCreate = z.object({
  name: text(83).min(1),
  alternate_name: text(83).min(1).nullish(),
  email: text(254).nullish(),
  phone: text(32).nullish(),
  fax: text(32).nullish(),
  website: text(999).nullish(),
  tax_number: text(25).nullish(),
  status: RecordStatus.nullish(),
  address: AddressInput.nullish(),
  source_data: z.record(z.string(), z.unknown()).optional(),
});
export type VendorCreate = z.infer<typeof VendorCreate>;

/** Partial: only sent fields change; null clears a field. */
export const VendorUpdate = VendorCreate.partial();
export type VendorUpdate = z.infer<typeof VendorUpdate>;

export const VendorBulkUpdate = VendorUpdate.extend({ id: AgaveRawId });
