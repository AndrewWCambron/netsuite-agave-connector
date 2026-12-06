import { z } from 'zod';
import { Address, BaseRecord, RecordStatus } from './common.js';

/** VendorCreate, VendorUpdate and VendorBulkWrite arrive in milestone 8. */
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
