import { z } from 'zod';
import { Address, BaseRecord, IsoDate, Money } from './common.js';

export const Project = BaseRecord.extend({
  name: z.string().nullable(),
  number: z.string().nullable(),
  /** NetSuite's project status text (e.g. "In Progress"); "Inactive" for inactive projects. (verify Agave's values) */
  status: z.string().nullable(),
  type: z.string().nullable(),
  start_date: IsoDate.nullable(),
  completion_date: IsoDate.nullable(),
  /** Not mapped in v1 (see docs/field-mapping.md). */
  amount: Money.nullable(),
  customer_id: z.uuid().nullable(),
  address: Address.nullable(),
});
export type Project = z.infer<typeof Project>;
