import type { CostCode } from '../agave/schemas/cost-code.js';
import type { CostType } from '../agave/schemas/cost-type.js';
import { condition, escapeLiteral, expr, isNull, SuiteQLBuilder, type SqlColumn, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsCostCodeItemRow, NsProjectTaskRow, NsSegmentValueRow } from '../netsuite/types.js';
import { baseFields, inactiveFromStatus, nullIfEmpty, refId, selectDateTime, statusFromInactive } from './shared.js';
import type { AccountSettings, FilterFieldMap, Mapper } from './types.js';

/**
 * Where cost codes come from (docs/design-decisions.md §1). Routes and services only see the
 * Mapper; settings.costCodeDesign picks the strategy per request, so switching needs no code change.
 */
export interface CostCodeStrategy {
  design: AccountSettings['costCodeDesign'];
  costCodes: Mapper<unknown, CostCode>;
  /** Cost types come from the cost type segment for every design; null when none is configured. */
  costTypes: Mapper<unknown, CostType> | null;
  /** How transaction lines (alias tl) carry the cost code and cost type. */
  lineColumns: LineCostColumns;
}

/**
 * Select expressions `... AS costcode` / `... AS costtype`, the column cost_code_id filters use,
 * and any joins the expressions need. All text comes from mapper code and validated settings.
 */
export interface LineCostColumns {
  costCodeSelect: string;
  costCodeColumn: SqlColumn;
  costTypeSelect: string;
  costTypeColumn: SqlColumn | null;
  joins: Array<{ table: string; alias: string; on: string }>;
}

const SEGMENT_COLUMNS = ['id', 'name', 'description', 'parent', 'isinactive', 'datecreated', 'lastmodifieddate'] as const;
const ORDER_BY_ID = (alias: string): SuiteQLOrder[] => [{ column: `${alias}.id`, dir: 'ASC' }];

function segmentTable(segmentId: string): string {
  // AccountSettingsSchema restricts segment IDs to [a-z][a-z0-9_]*; the builder checks identifiers again.
  return `customrecord_${segmentId}`;
}

function segmentQuery(segmentId: string, withParent: boolean): SuiteQLBuilder {
  return new SuiteQLBuilder()
    .select(
      's.id', 's.name', 's.description', withParent ? 's.parent' : 'NULL AS parent', 's.isinactive',
      selectDateTime('s.created', 'datecreated'), selectDateTime('s.lastmodified', 'lastmodifieddate'),
    )
    .from(segmentTable(segmentId), 's');
}

const SEGMENT_FILTERS: FilterFieldMap = {
  code: { column: 's.name', type: 'string' },
  name: { column: 's.description', type: 'string' },
  status: { column: 's.isinactive', type: 'string', toNetSuite: inactiveFromStatus },
  source_id: { column: 's.id', type: 'number' },
  source_create_time: { column: 's.created', type: 'datetime' },
  source_update_time: { column: 's.lastmodified', type: 'datetime' },
};

/** Tiered custom segment: name = code, description = label, parent = parent value. */
export function customSegmentStrategy(settings: AccountSettings): Mapper<NsSegmentValueRow, CostCode> {
  const segmentId = settings.costCodeSegmentId;
  if (segmentId === null) throw new Error('custom_segment cost codes need settings.costCodeSegmentId');
  return {
    objectType: 'cost_code',
    netsuiteRecordType: segmentTable(segmentId),
    columns: SEGMENT_COLUMNS,
    defaultOrder: ORDER_BY_ID('s'),
    filterFields: { ...SEGMENT_FILTERS, parent_id: { column: 's.parent', type: 'id', objectType: 'cost_code' } },
    listQuery: (where, order) => segmentQuery(segmentId, true).where(...where).orderBy(...order),
    byIdQuery: (id) => segmentQuery(segmentId, true).where(condition('s.id', '=', escapeLiteral(Number(id)))),
    toAgave: (row, ctx) => ({
      ...baseFields(row, 'cost_code', ctx, row),
      code: nullIfEmpty(row.name),
      name: nullIfEmpty(row.description),
      parent_id: refId(ctx, 'cost_code', row.parent),
      project_id: null,
      status: statusFromInactive(row.isinactive),
    }),
  };
}

const ITEM_COLUMNS = ['id', 'itemid', 'displayname', 'project', 'projectnumber', 'isinactive', 'datecreated', 'lastmodifieddate'] as const;

function costCodeItemQuery(): SuiteQLBuilder {
  // An item belongs to the job whose number prefixes its name, followed by '-'.
  return new SuiteQLBuilder()
    .select(
      'i.id', 'i.itemid', 'i.displayname', 'j.id AS project', 'j.entityid AS projectnumber', 'i.isinactive',
      selectDateTime('i.createddate', 'datecreated'), selectDateTime('i.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('item', 'i')
    .leftJoin('job', 'j', 'SUBSTR(i.itemid, 1, LENGTH(j.entityid)) = j.entityid')
    .where(
      condition('i.itemtype', '=', escapeLiteral('OthCharge')),
      isNull('j.id', true),
      condition(expr('SUBSTR(i.itemid, LENGTH(j.entityid) + 1, 1)'), '=', escapeLiteral('-')),
      condition('i.itemid', 'LIKE', escapeLiteral('%.%')),
    );
}

/** "P-301-03-100.L" with project number "P-301" → code "03-100", type "L". */
export function parseCostCodeItemName(itemid: string, projectNumber: string): { code: string; costType: string | null } | null {
  if (!itemid.startsWith(`${projectNumber}-`)) return null;
  const rest = itemid.slice(projectNumber.length + 1);
  const dot = rest.lastIndexOf('.');
  if (dot <= 0) return { code: rest, costType: null };
  return { code: rest.slice(0, dot), costType: nullIfEmpty(rest.slice(dot + 1)) };
}

/** One "other charge" item per project + code + type, named {project number}-{code}.{type}. No hierarchy. */
export function otherChargeItemStrategy(): Mapper<NsCostCodeItemRow, CostCode> {
  return {
    objectType: 'cost_code',
    netsuiteRecordType: 'otherchargeitem',
    columns: ITEM_COLUMNS,
    defaultOrder: ORDER_BY_ID('i'),
    filterFields: {
      name: { column: 'i.displayname', type: 'string' },
      project_id: { column: 'j.id', type: 'id', objectType: 'project' },
      status: { column: 'i.isinactive', type: 'string', toNetSuite: inactiveFromStatus },
      source_id: { column: 'i.id', type: 'number' },
      source_create_time: { column: 'i.createddate', type: 'datetime' },
      source_update_time: { column: 'i.lastmodifieddate', type: 'datetime' },
    },
    listQuery: (where, order) => costCodeItemQuery().where(...where).orderBy(...order),
    byIdQuery: (id) => costCodeItemQuery().where(condition('i.id', '=', escapeLiteral(Number(id)))),
    toAgave: (row, ctx) => ({
      ...baseFields(row, 'cost_code', ctx, row),
      code: row.projectnumber === null ? null : (parseCostCodeItemName(row.itemid, row.projectnumber)?.code ?? null),
      name: nullIfEmpty(row.displayname),
      parent_id: null,
      project_id: refId(ctx, 'project', row.project),
      status: statusFromInactive(row.isinactive),
    }),
  };
}

const TASK_COLUMNS = ['id', 'title', 'project', 'parent', 'status', 'datecreated', 'lastmodifieddate'] as const;

function projectTaskQuery(): SuiteQLBuilder {
  return new SuiteQLBuilder()
    .select(
      't.id', 't.title', 't.project', 't.parent', 'BUILTIN.DF(t.status) AS status',
      selectDateTime('t.createddate', 'datecreated'), selectDateTime('t.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('projecttask', 't');
}

/** "03-100 Formwork" → code "03-100", name "Formwork". Titles without a leading code keep code null. */
export function splitTaskTitle(title: string): { code: string | null; name: string } {
  const m = /^([A-Za-z0-9.-]*\d[A-Za-z0-9.-]*)\s+(.+)$/.exec(title.trim());
  return m ? { code: m[1] ?? null, name: m[2] ?? title } : { code: null, name: title.trim() };
}

/** Project tasks as cost codes; parent tasks give the hierarchy. Completed tasks are Inactive. (verify) */
export function projectTaskStrategy(): Mapper<NsProjectTaskRow, CostCode> {
  return {
    objectType: 'cost_code',
    netsuiteRecordType: 'projecttask',
    columns: TASK_COLUMNS,
    defaultOrder: ORDER_BY_ID('t'),
    filterFields: {
      name: { column: 't.title', type: 'string' },
      project_id: { column: 't.project', type: 'id', objectType: 'project' },
      parent_id: { column: 't.parent', type: 'id', objectType: 'cost_code' },
      source_id: { column: 't.id', type: 'number' },
      source_create_time: { column: 't.createddate', type: 'datetime' },
      source_update_time: { column: 't.lastmodifieddate', type: 'datetime' },
    },
    listQuery: (where, order) => projectTaskQuery().where(...where).orderBy(...order),
    byIdQuery: (id) => projectTaskQuery().where(condition('t.id', '=', escapeLiteral(Number(id)))),
    toAgave: (row, ctx) => {
      const { code, name } = splitTaskTitle(row.title);
      return {
        ...baseFields(row, 'cost_code', ctx, row),
        code,
        name,
        parent_id: refId(ctx, 'cost_code', row.parent),
        project_id: refId(ctx, 'project', row.project),
        status: row.status === 'Completed' ? 'Inactive' : 'Active',
      };
    },
  };
}

/** Flat cost type segment (L, M, S, E, O). */
export function segmentCostTypeMapper(segmentId: string): Mapper<NsSegmentValueRow, CostType> {
  return {
    objectType: 'cost_type',
    netsuiteRecordType: segmentTable(segmentId),
    columns: SEGMENT_COLUMNS,
    defaultOrder: ORDER_BY_ID('s'),
    filterFields: SEGMENT_FILTERS,
    listQuery: (where, order) => segmentQuery(segmentId, false).where(...where).orderBy(...order),
    byIdQuery: (id) => segmentQuery(segmentId, false).where(condition('s.id', '=', escapeLiteral(Number(id)))),
    toAgave: (row, ctx) => ({
      ...baseFields(row, 'cost_type', ctx, row),
      code: nullIfEmpty(row.name),
      name: nullIfEmpty(row.description),
      status: statusFromInactive(row.isinactive),
    }),
  };
}

/** Line columns for each design. Cost types always come from the cost type segment column. */
export function lineCostColumns(settings: AccountSettings): LineCostColumns {
  const typeSeg = settings.costTypeSegmentId;
  const costType = typeSeg === null
    ? { costTypeSelect: 'NULL AS costtype', costTypeColumn: null }
    : { costTypeSelect: `tl.${typeSeg} AS costtype`, costTypeColumn: `tl.${typeSeg}` };
  switch (settings.costCodeDesign) {
    case 'custom_segment': {
      const seg = settings.costCodeSegmentId;
      if (seg === null) throw new Error('custom_segment cost codes need settings.costCodeSegmentId');
      return { costCodeSelect: `tl.${seg} AS costcode`, costCodeColumn: `tl.${seg}`, ...costType, joins: [] };
    }
    case 'other_charge_item': {
      // Same rule as otherChargeItemStrategy: an OthCharge item prefixed by a job number and '-'.
      const isCostCodeItem = "ci.itemtype = 'OthCharge' AND cj.id IS NOT NULL AND SUBSTR(ci.itemid, LENGTH(cj.entityid) + 1, 1) = '-'";
      return {
        costCodeSelect: `CASE WHEN ${isCostCodeItem} THEN ci.id END AS costcode`,
        costCodeColumn: expr(`CASE WHEN ${isCostCodeItem} THEN ci.id END`),
        ...costType,
        joins: [
          { table: 'item', alias: 'ci', on: 'ci.id = tl.item' },
          { table: 'job', alias: 'cj', on: 'SUBSTR(ci.itemid, 1, LENGTH(cj.entityid)) = cj.entityid AND tl.entity = cj.id' },
        ],
      };
    }
    case 'project_task':
      // (verify) the transaction line's project task column in a real account.
      return { costCodeSelect: 'tl.projecttask AS costcode', costCodeColumn: 'tl.projecttask', ...costType, joins: [] };
  }
}

export function strategyFor(settings: AccountSettings): CostCodeStrategy {
  const costTypes = settings.costTypeSegmentId === null ? null : segmentCostTypeMapper(settings.costTypeSegmentId);
  const lineColumns = lineCostColumns(settings);
  switch (settings.costCodeDesign) {
    case 'custom_segment':
      return { design: 'custom_segment', costCodes: customSegmentStrategy(settings), costTypes, lineColumns };
    case 'other_charge_item':
      return { design: 'other_charge_item', costCodes: otherChargeItemStrategy(), costTypes, lineColumns };
    case 'project_task':
      return { design: 'project_task', costCodes: projectTaskStrategy(), costTypes, lineColumns };
  }
}

export const costCodeMapper = (settings: AccountSettings): Mapper<unknown, CostCode> => strategyFor(settings).costCodes;
export const costTypeMapper = (settings: AccountSettings): Mapper<unknown, CostType> | null => strategyFor(settings).costTypes;
