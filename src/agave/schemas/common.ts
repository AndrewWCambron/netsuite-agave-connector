import { z } from 'zod';

export const Money = z.string().regex(/^-?\d+(\.\d{1,2})?$/, 'Money must be a decimal string like "10.00"');
/** Unit costs and quantities: any number of decimals (Agave's collection sends "7.75000"). */
export const Decimal = z.string().regex(/^-?\d+(\.\d+)?$/, 'Expected a decimal string like "7.75"');
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
export const IsoDateTime = z.string().regex(
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/,
  'Expected an ISO 8601 date-time',
);
export const AgaveRawId = z.string().regex(
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|source_id:\d+)$/i,
  'Expected an Agave ID or source_id:<NetSuite internal ID>',
);

export const Address = z.object({
  street_1: z.string().nullable(),
  street_2: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  postal_code: z.string().nullable(),
  country: z.string().nullable(),
});
export type AgaveAddress = z.infer<typeof Address>;

export const FILTER_OPERATORS = ['=', '!=', '>', '>=', '<', '<=', 'in', 'like'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

const FilterScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const AgaveFilterSchema = z
  .object({
    field: z.string().min(1),
    operator: z.string().transform((s) => s.trim().toLowerCase()).pipe(z.enum(FILTER_OPERATORS)),
    value: z.union([FilterScalar, z.array(FilterScalar).min(1)]),
  })
  .refine((f) => (f.operator === 'in') === Array.isArray(f.value), {
    message: 'Operator "in" takes a list; other operators take a single value',
    path: ['value'],
  });
export type AgaveFilter = z.infer<typeof AgaveFilterSchema>;

export const OrderBySchema = z.object({
  field: z.string().min(1),
  dir: z.string().default('ASC').transform((s) => s.trim().toUpperCase()).pipe(z.enum(['ASC', 'DESC'])),
});
export type OrderBy = z.infer<typeof OrderBySchema>;

export const MAX_PER_PAGE = 1000;
export const DEFAULT_PER_PAGE = 100;

export const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(MAX_PER_PAGE).default(DEFAULT_PER_PAGE),
  filters: z.array(AgaveFilterSchema).default([]),
  order_by: z.array(OrderBySchema).default([]),
  include_deleted: z.boolean().default(false),
});
export type ListQuery = z.infer<typeof ListQuerySchema>;

export const BaseRecord = z.object({
  id: z.uuid(),
  source_id: z.string(),
  source_create_time: IsoDateTime.nullable(),
  source_update_time: IsoDateTime.nullable(),
  source_data: z.record(z.string(), z.unknown()).optional(),
});
export type BaseRecordFields = z.infer<typeof BaseRecord>;

/** Returned for rows from NetSuite's deleted-records table when include_deleted=true. */
export const DeletedRecord = BaseRecord.extend({ status: z.literal('Deleted') });
export type DeletedRecord = z.infer<typeof DeletedRecord>;

export const RecordStatus = z.enum(['Active', 'Inactive']);
