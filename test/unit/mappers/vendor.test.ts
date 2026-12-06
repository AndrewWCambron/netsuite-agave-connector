import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { Vendor } from '../../../src/agave/schemas/vendor.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import { vendorMapper } from '../../../src/mappers/vendor.js';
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
