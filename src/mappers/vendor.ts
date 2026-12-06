import type { AddressInput, Vendor, VendorCreate, VendorUpdate } from '../agave/schemas/vendor.js';
import { ApiError } from '../middleware/errors.js';
import { condition, escapeLiteral, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsVendorRow } from '../netsuite/types.js';
import {
  ADDRESS_COLUMNS, ADDRESS_OUTPUT, addressFromRow, baseFields, copySourceData, entityNameExpr, inactiveFromStatus, nullIfEmpty,
  restDateTime, selectDateTime, statusFromInactive,
} from './shared.js';
import type { AccountSettings, WritableMapper } from './types.js';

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

export const vendorMapper: WritableMapper<NsVendorRow, Vendor, VendorCreate, VendorUpdate> = {
  objectType: 'vendor',
  netsuiteRecordType: 'vendor',
  restRecordType: 'vendor',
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
  referencesOf: () => [],
  toNetSuite: (body, _refs, settings) => vendorToNetSuite(body, settings),
  toNetSuiteUpdate: (body, _refs, _settings, current) => vendorUpdateToNetSuite(body, current),
  fromRecord: (record, ctx) => vendorFromRecord(record, ctx),
  inScope: (record, settings) => settings.subsidiaryId === null || refOf(record.subsidiary) === settings.subsidiaryId,
};

// ---------------------------------------------------------------------------------------------
// Writes (M8)

type Rec = Record<string, unknown>;
const refOf = (v: unknown): string | null => {
  const id = (v as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
};
const textOf = (v: unknown): string | null => (typeof v === 'string' ? nullIfEmpty(v) : null);
const compact = (o: Rec): Rec => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const withoutExternalId = (sd: Rec | undefined): Rec | undefined => {
  if (sd === undefined) return undefined;
  const { externalId: _ignored, ...rest } = sd;
  return rest;
};

/** Agave address → NetSuite addressBookAddress; only the parts present in `a` (null clears). */
export function addressToNetSuite(a: AddressInput): Rec {
  const map: Array<[keyof AddressInput, string]> = [
    ['street_1', 'addr1'], ['street_2', 'addr2'], ['city', 'city'], ['state', 'state'], ['postal_code', 'zip'], ['country', 'country'],
  ];
  const out: Rec = {};
  for (const [agave, ns] of map) {
    if (!(agave in a)) continue;
    const v = a[agave] ?? null;
    out[ns] = ns === 'country' && v !== null ? { id: v } : v;
  }
  return out;
}

/** "Maria del Carmen Lopez" → first "Maria", last "del Carmen Lopez". One word → last name only. */
export function splitPersonName(name: string): { firstName: string | null; lastName: string } {
  const parts = name.trim().split(/\s+/);
  return parts.length === 1 ? { firstName: null, lastName: parts[0] as string } : { firstName: parts[0] as string, lastName: parts.slice(1).join(' ') };
}

export function vendorToNetSuite(body: VendorCreate, settings: AccountSettings): Rec {
  const address = body.address ? addressToNetSuite(body.address) : {};
  const hasAddress = Object.values(address).some((v) => v !== null);
  const ns = compact({
    companyName: body.name,
    entityId: body.alternate_name ?? undefined,
    email: body.email ?? undefined,
    phone: body.phone ?? undefined,
    fax: body.fax ?? undefined,
    url: body.website ?? undefined,
    taxIdNum: body.tax_number ?? undefined,
    isInactive: body.status === undefined || body.status === null ? undefined : body.status === 'Inactive',
    subsidiary: settings.subsidiaryId === null ? undefined : { id: settings.subsidiaryId },
    addressBook: hasAddress ? { items: [{ defaultBilling: true, defaultShipping: true, addressBookAddress: address }] } : undefined,
  });
  return copySourceData(ns, withoutExternalId(body.source_data));
}

/** The default billing address line of a REST vendor (addressBook expanded), if any. */
function defaultBillingLine(current: Rec): Rec | null {
  const lines = (current.addressBook as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(lines)) return null;
  return (lines as Rec[]).find((l) => l.defaultBilling === true) ?? null;
}

export function vendorUpdateToNetSuite(body: VendorUpdate, current: Rec): Rec {
  const has = (k: keyof VendorUpdate): boolean => Object.hasOwn(body, k) && body[k] !== undefined;
  const ns: Rec = {};
  if (has('name')) {
    if (body.name === null) throw new ApiError(422, 'invalid_field', 'name cannot be cleared');
    if (current.isPerson === true) Object.assign(ns, splitPersonName(body.name as string));
    else ns.companyName = body.name;
  }
  if (has('alternate_name')) {
    if (body.alternate_name === null) throw new ApiError(422, 'invalid_field', 'alternate_name cannot be cleared');
    ns.entityId = body.alternate_name;
  }
  // (verify) whether NetSuite REST clears a field on null or needs "".
  const plain: Array<[keyof VendorUpdate, string]> = [['email', 'email'], ['phone', 'phone'], ['fax', 'fax'], ['website', 'url'], ['tax_number', 'taxIdNum']];
  for (const [agave, field] of plain) if (has(agave)) ns[field] = body[agave] ?? null;
  if (has('status')) {
    if (body.status === null) throw new ApiError(422, 'invalid_field', 'status cannot be cleared');
    ns.isInactive = body.status === 'Inactive';
  }
  if (has('address')) {
    if (body.address === null) throw new ApiError(422, 'unsupported_field', 'address cannot be removed; send new values instead');
    const address = addressToNetSuite(body.address as AddressInput);
    if (Object.keys(address).length > 0) {
      // Edit the default billing line in place so the vendor's other addresses are kept. (verify in a real account)
      const line = defaultBillingLine(current);
      const id = line ? refOfLine(line) : null;
      ns.addressBook = { items: [id === null ? { defaultBilling: true, defaultShipping: true, addressBookAddress: address } : { id, addressBookAddress: address }] };
    }
  }
  return copySourceData(ns, withoutExternalId(body.source_data));
}

function refOfLine(line: Rec): string | number | null {
  return typeof line.id === 'number' || typeof line.id === 'string' ? line.id : null;
}

export function vendorFromRecord(record: Rec, ctx: Parameters<typeof baseFields>[2]): Vendor {
  const id = String(record.id);
  const line = defaultBillingLine(record);
  const a = (line?.addressBookAddress ?? {}) as Rec;
  const country = refOf(a.country) ?? textOf(a.country);
  const personName = [textOf(record.firstName), textOf(record.lastName)].filter((p) => p !== null).join(' ');
  return {
    id: ctx.ids.agaveId('vendor', id) as string,
    source_id: id,
    source_create_time: restDateTime(record.dateCreated, ctx),
    source_update_time: restDateTime(record.lastModifiedDate, ctx),
    ...(ctx.includeSourceData ? { source_data: record } : {}),
    name: record.isPerson === true ? nullIfEmpty(personName) : textOf(record.companyName),
    alternate_name: textOf(record.entityId),
    email: textOf(record.email),
    phone: textOf(record.phone),
    fax: textOf(record.fax),
    website: textOf(record.url),
    tax_number: textOf(record.taxIdNum),
    status: record.isInactive === true ? 'Inactive' : 'Active',
    address: addressFromRow({
      addr1: textOf(a.addr1), addr2: textOf(a.addr2), city: textOf(a.city), state: textOf(a.state), zip: textOf(a.zip), country,
    }),
  };
}
