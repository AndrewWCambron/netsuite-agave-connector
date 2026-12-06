import type { Vendor } from '../agave/schemas/vendor.js';
import { condition, escapeLiteral, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsVendorRow } from '../netsuite/types.js';
import {
  ADDRESS_COLUMNS, ADDRESS_OUTPUT, addressFromRow, baseFields, entityNameExpr, inactiveFromStatus, nullIfEmpty, selectDateTime,
  statusFromInactive,
} from './shared.js';
import type { AccountSettings, Mapper } from './types.js';

const COLUMNS = [
  'id', 'entityid', 'companyname', 'isperson', 'firstname', 'lastname', 'email', 'phone', 'fax', 'url', 'taxidnum',
  'isinactive', 'datecreated', 'lastmodifieddate', ...ADDRESS_OUTPUT,
] as const;

function baseQuery(settings: AccountSettings): SuiteQLBuilder {
  const q = new SuiteQLBuilder()
    .select(
      'v.id', 'v.entityid', 'v.companyname', 'v.isperson', 'v.firstname', 'v.lastname', 'v.email', 'v.phone', 'v.fax', 'v.url',
      'v.taxidnum', 'v.isinactive', selectDateTime('v.datecreated', 'datecreated'), selectDateTime('v.lastmodifieddate', 'lastmodifieddate'),
      ...ADDRESS_COLUMNS,
    )
    .from('vendor', 'v')
    .leftJoin('entityaddress', 'a', 'a.nkey = v.defaultbillingaddress');
  if (settings.subsidiaryId !== null) q.where(condition('v.subsidiary', '=', escapeLiteral(Number(settings.subsidiaryId))));
  return q;
}

const DEFAULT_ORDER: SuiteQLOrder[] = [{ column: 'v.id', dir: 'ASC' }];

/** Read side of the vendor mapper; toNetSuite/referencesOf arrive with vendor writes (M8). */
export const vendorMapper: Mapper<NsVendorRow, Vendor> = {
  objectType: 'vendor',
  netsuiteRecordType: 'vendor',
  columns: COLUMNS,
  defaultOrder: DEFAULT_ORDER,
  filterFields: {
    name: { column: entityNameExpr('v'), type: 'string' },
    alternate_name: { column: 'v.entityid', type: 'string' },
    email: { column: 'v.email', type: 'string' },
    phone: { column: 'v.phone', type: 'string' },
    website: { column: 'v.url', type: 'string' },
    status: { column: 'v.isinactive', type: 'string', toNetSuite: inactiveFromStatus },
    source_id: { column: 'v.id', type: 'number' },
    source_create_time: { column: 'v.datecreated', type: 'datetime' },
    source_update_time: { column: 'v.lastmodifieddate', type: 'datetime' },
  },
  listQuery(where, order, settings) {
    return baseQuery(settings).where(...where).orderBy(...order);
  },
  byIdQuery(netsuiteId, settings) {
    return baseQuery(settings).where(condition('v.id', '=', escapeLiteral(Number(netsuiteId))));
  },
  toAgave(row, ctx) {
    const personName = [row.firstname, row.lastname].filter((p) => nullIfEmpty(p) !== null).join(' ');
    return {
      ...baseFields(row, 'vendor', ctx, row),
      name: row.isperson === 'T' ? nullIfEmpty(personName) : nullIfEmpty(row.companyname),
      alternate_name: nullIfEmpty(row.entityid),
      email: nullIfEmpty(row.email),
      phone: nullIfEmpty(row.phone),
      fax: nullIfEmpty(row.fax),
      website: nullIfEmpty(row.url),
      tax_number: nullIfEmpty(row.taxidnum),
      status: statusFromInactive(row.isinactive),
      address: addressFromRow(row),
    };
  },
};
