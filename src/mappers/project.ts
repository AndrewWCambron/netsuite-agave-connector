import type { Project } from '../agave/schemas/project.js';
import { dateOnly } from '../lib/time.js';
import { condition, escapeLiteral, expr, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsJobRow } from '../netsuite/types.js';
import {
  ADDRESS_COLUMNS, ADDRESS_OUTPUT, addressFromRow, baseFields, nullIfEmpty, selectDate, selectDateTime,
} from './shared.js';
import type { AccountSettings, Mapper } from './types.js';

const COLUMNS = [
  'id', 'entityid', 'companyname', 'entitystatus', 'jobtype', 'startdate', 'projectedenddate', 'enddate', 'parent',
  'isinactive', 'datecreated', 'lastmodifieddate', ...ADDRESS_OUTPUT,
] as const;

function baseQuery(settings: AccountSettings): SuiteQLBuilder {
  const q = new SuiteQLBuilder()
    .select(
      'j.id', 'j.entityid', 'j.companyname', 'BUILTIN.DF(j.entitystatus) AS entitystatus', 'BUILTIN.DF(j.jobtype) AS jobtype',
      selectDate('j.startdate', 'startdate'), selectDate('j.projectedenddate', 'projectedenddate'), selectDate('j.enddate', 'enddate'),
      'j.parent', 'j.isinactive', selectDateTime('j.datecreated', 'datecreated'), selectDateTime('j.lastmodifieddate', 'lastmodifieddate'),
      ...ADDRESS_COLUMNS,
    )
    .from('job', 'j')
    .leftJoin('entityaddress', 'a', 'a.nkey = j.defaultbillingaddress');
  if (settings.subsidiaryId !== null) q.where(condition('j.subsidiary', '=', escapeLiteral(Number(settings.subsidiaryId))));
  return q;
}

const DEFAULT_ORDER: SuiteQLOrder[] = [{ column: 'j.id', dir: 'ASC' }];

const date = (v: string | null): string | null => (nullIfEmpty(v) === null ? null : dateOnly(v as string));

export const projectMapper: Mapper<NsJobRow, Project> = {
  objectType: 'project',
  netsuiteRecordType: 'job',
  columns: COLUMNS,
  defaultOrder: DEFAULT_ORDER,
  filterFields: {
    name: { column: 'j.companyname', type: 'string' },
    number: { column: 'j.entityid', type: 'string' },
    // entitystatus and jobtype are list IDs in NetSuite; compare their display text.
    status: { column: expr('BUILTIN.DF(j.entitystatus)'), type: 'string' },
    type: { column: expr('BUILTIN.DF(j.jobtype)'), type: 'string' },
    start_date: { column: 'j.startdate', type: 'date' },
    completion_date: { column: 'j.projectedenddate', type: 'date' },
    customer_id: { column: 'j.parent', type: 'id', objectType: 'customer' },
    source_id: { column: 'j.id', type: 'number' },
    source_create_time: { column: 'j.datecreated', type: 'datetime' },
    source_update_time: { column: 'j.lastmodifieddate', type: 'datetime' },
  },
  listQuery(where, order, settings) {
    return baseQuery(settings).where(...where).orderBy(...order);
  },
  byIdQuery(netsuiteId, settings) {
    return baseQuery(settings).where(condition('j.id', '=', escapeLiteral(Number(netsuiteId))));
  },
  toAgave(row, ctx) {
    return {
      ...baseFields(row, 'project', ctx, row),
      name: nullIfEmpty(row.companyname),
      number: nullIfEmpty(row.entityid),
      status: row.isinactive === 'T' ? 'Inactive' : nullIfEmpty(row.entitystatus),
      type: nullIfEmpty(row.jobtype),
      start_date: date(row.startdate),
      completion_date: date(row.projectedenddate) ?? date(row.enddate),
      amount: null,
      customer_id: ctx.ids.agaveId('customer', nullIfEmpty(row.parent)),
      address: addressFromRow(row),
    };
  },
};
