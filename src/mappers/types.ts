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
}

/** WritableMapper (M7/M8) and LineItemMapper (M6) are added with their first users. */
