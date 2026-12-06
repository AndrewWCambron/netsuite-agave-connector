import type { ObjectType, IdContext } from '../agave/ids.js';
import type { SqlColumn, SuiteQLBuilder, SuiteQLCondition, SuiteQLOrder } from '../netsuite/suiteql.js';

export interface AccountSettings {
  subsidiaryId: string | null;
  /** IANA time zone of the NetSuite account, e.g. 'America/Los_Angeles'. */
  timeZone: string;
  costCodeDesign: 'custom_segment' | 'other_charge_item' | 'project_task';
  costCodeSegmentId: string | null;
  costTypeSegmentId: string | null;
  retainageAccountId: string;
  defaultJobCostAccountId: string;
  costTypeAccounts: Record<string, string>;
  subcontractFormId: string | null;
  paymentMethodField: string | null;
}

export type FilterFieldType = 'string' | 'number' | 'date' | 'datetime' | 'boolean' | 'id';

export interface FilterField {
  column: SqlColumn;
  type: FilterFieldType;
  /** For type 'id': the object type of the Agave ID the caller sends. */
  objectType?: ObjectType;
  /** Converts an Agave value to the NetSuite value before escaping (e.g. status → isinactive). */
  toNetSuite?: (value: string | number | boolean | null) => string | number | boolean | null;
  /** Allowed in order_by. Defaults to true. */
  sortable?: boolean;
}
export type FilterFieldMap = Record<string, FilterField>;

export interface MapContext {
  ids: IdContext;
  settings: AccountSettings;
  includeSourceData: boolean;
}

export interface Mapper<Row, Agave> {
  objectType: ObjectType;
  netsuiteRecordType: string;
  /** Output column names of listQuery/byIdQuery; NetSuite omits nulls, the client fills these back. */
  columns: readonly string[];
  filterFields: FilterFieldMap;
  /** Default order; the service appends it after the caller's order_by so paging stays stable. */
  defaultOrder: readonly SuiteQLOrder[];
  listQuery(where: SuiteQLCondition[], order: SuiteQLOrder[], settings: AccountSettings): SuiteQLBuilder;
  byIdQuery(netsuiteId: string, settings: AccountSettings): SuiteQLBuilder;
  toAgave(row: Row, ctx: MapContext): Agave;
  /** Line items embedded in each record (e.g. AP invoice line_items), fetched in one query per page. */
  children?: ChildLines;
}

/**
 * Lines of a parent record. NetSuite line IDs are only unique within their transaction, so the
 * line's "NetSuite ID" for Agave IDs and IdMap is `${parentId}:${lineId}`; source_id is the line ID.
 */
export interface LineItemMapper<Row, Agave> extends Mapper<Row, Agave> {
  parentObjectType: ObjectType;
  parentIdOf(row: Row): string;
  /** Lines of these parents (≤ 1000), ordered by parent then line. */
  linesQuery(parentNetsuiteIds: string[], settings: AccountSettings): SuiteQLBuilder;
}

export interface ChildLines {
  /** Field on the parent's Agave object that holds the lines. */
  field: string;
  /** Built per request: line columns depend on settings (cost code design). */
  mapperFor(settings: AccountSettings): LineItemMapper<unknown, unknown>;
}

/** A reference in a write body: the raw ID, the mapper of the record it must point to, and its JSON path. */
export interface ReferenceRequest {
  field: string;
  rawId: string;
  target: Mapper<unknown, unknown>;
}
/** A reference that exists in NetSuite (and passes the target mapper's own scoping). */
export interface ResolvedRef { netsuiteId: string; row: unknown; }
/** JSON path (e.g. `line_items[2].item_id`) → resolved reference. */
export type ResolvedRefs = Map<string, ResolvedRef>;

export interface WritableMapper<Row, Agave, Create, Update = never> extends Mapper<Row, Agave> {
  /** NetSuite REST record type, e.g. 'vendorBill'. */
  restRecordType: string;
  referencesOf(body: Create | Update, settings: AccountSettings): ReferenceRequest[];
  /** Throws ApiError(422) on business-rule violations; runs after references resolve and before anything is written. */
  validate?(body: Create, refs: ResolvedRefs, settings: AccountSettings): void;
  /** REST body without externalId (the service adds it). source_data keys are copied on top (rule 11). */
  toNetSuite(body: Create, refs: ResolvedRefs, settings: AccountSettings): Record<string, unknown>;
  /** The response after a write, from the REST record (SuiteQL can lag new records by minutes). */
  fromRecord(record: Record<string, unknown>, ctx: MapContext, body: Create | Update, refs: ResolvedRefs): Agave;
  /**
   * PATCH body for a partial update (M8). `current` is the REST record with sublists expanded;
   * an empty result means nothing to change. Absent → the object can't be updated.
   */
  toNetSuiteUpdate?(body: Update, refs: ResolvedRefs, settings: AccountSettings, current: Record<string, unknown>): Record<string, unknown>;
  /** False when a record exists in NetSuite but is outside this account's scope (e.g. another subsidiary) → 404. */
  inScope?(record: Record<string, unknown>, settings: AccountSettings): boolean;
}
