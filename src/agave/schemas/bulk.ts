import { z } from 'zod';
import type { ErrorBody } from './errors.js';

/** Records per bulk request: each costs several NetSuite calls and all must fit in API Gateway's 29 s. */
export const MAX_BULK_RECORDS = 50;

/**
 * Items are validated one by one (a bad item is a per-record error, not a 400 for the request),
 * so the envelope only checks they are objects. (verify the response shape against Agave's API)
 */
export const BulkWriteBody = z.object({
  creates: z.array(z.record(z.string(), z.unknown())).default([]),
  updates: z.array(z.record(z.string(), z.unknown())).default([]),
}).refine((b) => b.creates.length + b.updates.length > 0, 'Send at least one record in creates or updates')
  .refine((b) => b.creates.length + b.updates.length <= MAX_BULK_RECORDS, `At most ${MAX_BULK_RECORDS} records per request`);
export type BulkWriteBody = z.infer<typeof BulkWriteBody>;

export type BulkItemResult<A> =
  | { index: number; status: 'success'; data: A }
  | { index: number; status: 'error'; error: ErrorBody['error'] };

export interface BulkWriteResult<A> {
  creates: Array<BulkItemResult<A>>;
  updates: Array<BulkItemResult<A>>;
}

/** Response schema of a bulk write whose records are `item` (for the OpenAPI document). */
export function bulkWriteResultSchema<T extends z.ZodType>(item: T) {
  const result = z.union([
    z.object({ index: z.number().int(), status: z.literal('success'), data: item }),
    z.object({ index: z.number().int(), status: z.literal('error'), error: z.object({ code: z.string(), message: z.string(), source_error: z.string().optional() }) }),
  ]);
  return z.object({ creates: z.array(result), updates: z.array(result) });
}
