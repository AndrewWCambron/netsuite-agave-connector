import { z } from 'zod';
import { BaseRecord, RecordStatus } from './common.js';

/**
 * Source depends on settings.costCodeDesign (docs/design-decisions.md §1):
 * custom segment value, "other charge" item, or project task. CostCodeCreate/Update are after v1.
 */
export const CostCode = BaseRecord.extend({
  code: z.string().nullable(),
  name: z.string().nullable(),
  /** Parent cost code (tiered custom segment values, parent project tasks); null at the top level. */
  parent_id: z.uuid().nullable(),
  /** Set when codes are project-scoped (other_charge_item, project_task); null for custom segments. */
  project_id: z.uuid().nullable(),
  status: RecordStatus,
});
export type CostCode = z.infer<typeof CostCode>;
