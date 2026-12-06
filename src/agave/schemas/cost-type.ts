import { z } from 'zod';
import { BaseRecord, RecordStatus } from './common.js';

/** Values of the cost type custom segment (settings.costTypeSegmentId), e.g. L, M, S, E, O. */
export const CostType = BaseRecord.extend({
  code: z.string().nullable(),
  name: z.string().nullable(),
  status: RecordStatus,
});
export type CostType = z.infer<typeof CostType>;
