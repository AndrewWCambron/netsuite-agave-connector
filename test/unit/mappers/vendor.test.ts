import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { Vendor, VendorCreate, VendorUpdate } from '../../../src/agave/schemas/vendor.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import {
  addressToNetSuite, splitPersonName, vendorFromRecord, vendorMapper, vendorToNetSuite, vendorUpdateToNetSuite,
} from '../../../src/mappers/vendor.js';
import type { NsVendorRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = { timeZone: 'America/Los_Angeles', subsidiaryId: '1' } as AccountSettings;
const ctx = (includeSourceData = false): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings, includeSourceData });

const company: NsVendorRow = {
  id: '101', entityid: 'V101', companyname: 'Acme Concrete Supply', isperson: 'F', firstname: null, lastname: null,
  email: 'ap@acme.example.com', phone: '503-555-0100', fax: null, url: 'https://acme.example.com', taxidnum: '12-3456789',
  isinactive: 'F', datecreated: '2026-01-05 09:30:00', lastmodifieddate: '2026-07-01 16:45:10',
  addr1: '100 Main St', addr2: null, city: 'Portland', state: 'OR', zip: '97201', country: 'US',
};

describe('vendorMapper.toAgave', () => {
  it('maps a company vendor', () => {
    const v = vendorMapper.toAgave(company, ctx());
    expect(v).toEqual({
      id: toAgaveId('acct1', 'vendor', '101'), source_id: '101',
      source_create_time: '2026-01-05T17:30:00Z', source_update_time: '2026-07-01T23:45:10Z',
      name: 'Acme Concrete Supply', alternate_name: 'V101', email: 'ap@acme.example.com', phone: '503-555-0100', fax: null,
      website: 'https://acme.example.com', tax_number: '12-3456789', status: 'Active',
      address: { street_1: '100 Main St', street_2: null, city: 'Portland', state: 'OR', postal_code: '97201', country: 'US' },
    });
    expect(Vendor.parse(v)).toEqual(v);
  });

  it('names person vendors from first and last name', () => {
    const v = vendorMapper.toAgave({ ...company, isperson: 'T', companyname: null, firstname: 'Maria', lastname: 'Lopez' }, ctx());
    expect(v.name).toBe('Maria Lopez');
    expect(vendorMapper.toAgave({ ...company, isperson: 'T', companyname: null, firstname: 'Cher', lastname: null }, ctx()).name).toBe('Cher');
  });

  it('maps inactive vendors and vendors without an address', () => {
    const v = vendorMapper.toAgave({ ...company, isinactive: 'T', addr1: null, city: null, state: null, zip: null, country: null }, ctx());
    expect(v.status).toBe('Inactive');
    expect(v.address).toBeNull();
  });

  it('turns empty strings into null and adds source_data on request', () => {
    const v = vendorMapper.toAgave({ ...company, email: '', fax: '  ' }, ctx(true));
    expect(v.email).toBeNull();
    expect(v.fax).toBeNull();
    expect(v.source_data).toEqual({ ...company, email: '', fax: '  ' });
  });
});

describe('vendorMapper queries', () => {
  it('builds list and by-ID SuiteQL with the subsidiary filter and default billing address', () => {
    const byId = vendorMapper.byIdQuery('101', settings).build();
    expect(byId).toContain('FROM vendor v LEFT JOIN entityaddress a ON a.nkey = v.defaultbillingaddress');
    expect(byId).toContain("TO_CHAR(v.lastmodifieddate, 'YYYY-MM-DD HH24:MI:SS') AS lastmodifieddate");
    expect(byId).toMatch(/WHERE v\.subsidiary = 1 AND v\.id = 101$/);
    expect(vendorMapper.listQuery([], [...vendorMapper.defaultOrder], { ...settings, subsidiaryId: null }).build()).not.toContain('subsidiary');
  });

  it('every selected column is listed in columns', () => {
    expect([...vendorMapper.columns].sort()).toEqual(Object.keys(company).sort());
  });
});

// ---------------------------------------------------------------------------------------------
// Writes (M8)

const code = (fn: () => unknown): string | undefined => {
  try { fn(); } catch (e) { return (e as { code?: string }).code; }
  return undefined;
};

describe('vendorToNetSuite', () => {
  it('maps a create with a default billing address and the account subsidiary', () => {
    const body = VendorCreate.parse({
      name: 'Liam Test 1', alternate_name: 'Test 1', email: 'a@b.co', phone: '1-111-222-1111', website: 'https://x.example', tax_number: '111111111',
      address: { street_1: 'Fave Street 1', country: 'US', city: 'San Francisco', postal_code: '11111' },
      source_data: { comments: 'hi', externalId: 'hijack' },
    });
    expect(vendorToNetSuite(body, settings)).toEqual({
      companyName: 'Liam Test 1', entityId: 'Test 1', email: 'a@b.co', phone: '1-111-222-1111', url: 'https://x.example', taxIdNum: '111111111',
      subsidiary: { id: '1' }, comments: 'hi',
      addressBook: { items: [{ defaultBilling: true, defaultShipping: true, addressBookAddress: { addr1: 'Fave Street 1', country: { id: 'US' }, city: 'San Francisco', zip: '11111' } }] },
    });
  });

  it('leaves out an empty address and unsent fields', () => {
    expect(vendorToNetSuite(VendorCreate.parse({ name: 'Solo', address: { city: null }, status: 'Inactive' }), settings))
      .toEqual({ companyName: 'Solo', isInactive: true, subsidiary: { id: '1' } });
  });

  it('validates input', () => {
    expect(VendorCreate.safeParse({ name: '' }).success).toBe(false);
    expect(VendorCreate.safeParse({ name: 'x', address: { country: 'usa' } }).success).toBe(false);
    expect(VendorUpdate.safeParse({}).success).toBe(true);
  });
});

describe('vendorUpdateToNetSuite', () => {
  const current = { id: 101, isPerson: false, addressBook: { items: [{ id: 9001, defaultBilling: true, addressBookAddress: { city: 'Portland' } }] } };

  it('sends only the fields present; null clears', () => {
    expect(vendorUpdateToNetSuite(VendorUpdate.parse({ email: 'x@y.co', fax: null }), current)).toEqual({ email: 'x@y.co', fax: null });
    expect(vendorUpdateToNetSuite(VendorUpdate.parse({}), current)).toEqual({});
  });

  it('edits the default billing address line in place, or adds one', () => {
    expect(vendorUpdateToNetSuite(VendorUpdate.parse({ address: { postal_code: '99999' } }), current))
      .toEqual({ addressBook: { items: [{ id: 9001, addressBookAddress: { zip: '99999' } }] } });
    expect(vendorUpdateToNetSuite(VendorUpdate.parse({ address: { city: 'Reno' } }), { id: 102 }))
      .toEqual({ addressBook: { items: [{ defaultBilling: true, defaultShipping: true, addressBookAddress: { city: 'Reno' } }] } });
  });

  it('renames person vendors by first and last name', () => {
    expect(vendorUpdateToNetSuite(VendorUpdate.parse({ name: 'Maria del Carmen Lopez' }), { isPerson: true }))
      .toEqual({ firstName: 'Maria', lastName: 'del Carmen Lopez' });
    expect(splitPersonName('  Cher ')).toEqual({ firstName: null, lastName: 'Cher' });
  });

  it('rejects clearing required fields', () => {
    expect(VendorUpdate.safeParse({ name: null }).success).toBe(false);
    for (const body of [{ alternate_name: null }, { status: null }, { address: null }]) {
      expect(code(() => vendorUpdateToNetSuite(VendorUpdate.parse(body), current))).toMatch(/invalid_field|unsupported_field/);
    }
  });

  it('maps address parts both ways', () => {
    expect(addressToNetSuite({ street_2: null, country: 'CA' })).toEqual({ addr2: null, country: { id: 'CA' } });
  });
});

describe('vendorFromRecord', () => {
  it('maps a REST vendor with its default billing address', () => {
    const v = vendorFromRecord({
      id: '501', entityId: 'Test 1', companyName: 'Liam Test 1', isPerson: false, email: 'a@b.co', isInactive: false, subsidiary: { id: '1' },
      dateCreated: '2026-12-06T20:47:04Z', lastModifiedDate: '2026-12-06T12:47:04-08:00',
      addressBook: { items: [{ id: 9001, defaultBilling: true, addressBookAddress: { addr1: 'Fave St', city: 'SF', zip: '11111', country: { id: 'US' } } }] },
    }, ctx());
    expect(Vendor.parse(v)).toEqual(v);
    expect(v).toMatchObject({
      id: toAgaveId('acct1', 'vendor', '501'), name: 'Liam Test 1', alternate_name: 'Test 1', status: 'Active',
      source_create_time: '2026-12-06T20:47:04Z', source_update_time: '2026-12-06T20:47:04Z',
      address: { street_1: 'Fave St', street_2: null, city: 'SF', postal_code: '11111', country: 'US' },
    });
    expect(vendorFromRecord({ id: '7', isPerson: true, firstName: 'Ana', lastName: 'Ruiz', isInactive: true }, ctx()))
      .toMatchObject({ name: 'Ana Ruiz', status: 'Inactive', address: null });
  });

  it('is in scope only for the account subsidiary', () => {
    expect(vendorMapper.inScope?.({ subsidiary: { id: '1' } }, settings)).toBe(true);
    expect(vendorMapper.inScope?.({ subsidiary: { id: '2' } }, settings)).toBe(false);
  });
});
