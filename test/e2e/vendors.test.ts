import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Vendor } from '../../src/agave/schemas/vendor.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

type V = Vendor;
let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

describe('GET /vendors', () => {
  it('lists all 25 vendors across pages with stable UUIDv5 IDs', async () => {
    const all: V[] = [];
    for (let page = 1; page <= 4; page++) {
      const { status, body } = await stack.json<V[]>(`/vendors?page=${page}&per_page=10`);
      expect(status).toBe(200);
      all.push(...body);
      if (body.length < 10) break;
    }
    expect(all).toHaveLength(25);
    for (const v of all) {
      expect(Vendor.safeParse(v).success).toBe(true);
      expect(v.id).toBe(stack.agaveId('vendor', v.source_id));
      expect(v.id[14]).toBe('5');
    }
    expect(all.map((v) => v.source_id)).toEqual(Array.from({ length: 25 }, (_, i) => String(101 + i)));
  });

  it('maps person vendors, missing addresses, inactive status and UTC times', async () => {
    const { body } = await stack.json<V[]>('/vendors?per_page=1000');
    const byId = new Map(body.map((v) => [v.source_id, v]));
    expect(byId.get('119')).toMatchObject({ name: 'Maria Lopez', alternate_name: 'V119' });
    expect(byId.get('117')?.address).toBeNull();
    expect(byId.get('101')?.address).toMatchObject({ country: 'US' });
    expect(byId.get('101')?.address?.street_1).toEqual(expect.any(String));
    expect(byId.get('122')?.status).toBe('Inactive');
    expect(byId.get('101')?.status).toBe('Active');
    expect(byId.get('101')?.source_update_time).toMatch(/^2026-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(byId.get('101')).not.toHaveProperty('source_data');
  });

  it('includes source_data only with Include-Source-Data: true', async () => {
    const { body } = await stack.json<V[]>('/vendors?per_page=1', { headers: { 'Include-Source-Data': 'true' } });
    expect(body[0]?.source_data).toMatchObject({ id: '101', companyname: 'Acme Concrete Supply', isperson: 'F' });
  });

  it('filters from a GET body, from filters[] and from plain query parameters', async () => {
    const byBody = await stack.json<V[]>('/vendors', { body: { filters: [{ field: 'status', operator: '=', value: 'Inactive' }] } });
    expect(byBody.body.map((v) => v.source_id)).toEqual(['122', '123']);

    const q = encodeURIComponent(JSON.stringify({ field: 'name', operator: 'like', value: 'Maria%' }));
    const byQuery = await stack.json<V[]>(`/vendors?filters[]=${q}`);
    expect(byQuery.body.map((v) => v.source_id)).toEqual(['119']);

    const plain = await stack.json<V[]>('/vendors?alternate_name=V105');
    expect(plain.body.map((v) => v.source_id)).toEqual(['105']);

    const inList = await stack.json<V[]>('/vendors', { body: { filters: [{ field: 'source_id', operator: 'IN', value: ['103', '110'] }] } });
    expect(inList.body.map((v) => v.source_id)).toEqual(['103', '110']);
  });

  it('treats an injection attempt in a filter value as plain text', async () => {
    const { status, body } = await stack.json<V[]>('/vendors', { body: { filters: [{ field: 'name', operator: '=', value: "x' OR '1'='1" }] } });
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it('orders by an allowed field', async () => {
    const { body } = await stack.json<V[]>('/vendors?per_page=3', { body: { order_by: [{ field: 'name', dir: 'DESC' }] } });
    const names = body.map((v) => v.name);
    expect(names).toEqual([...names].sort().reverse());
  });

  it('returns 400 for an unknown filter field, source_data filters and bad paging', async () => {
    const unknown = await stack.json<ErrorResponse>('/vendors', { body: { filters: [{ field: 'nickname', operator: '=', value: 'x' }] } });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('invalid_request');
    expect(unknown.body.error.message).toContain('Unknown filter field "nickname"');

    const sourceData = await stack.json<ErrorResponse>('/vendors', { body: { filters: [{ field: 'source_data.companyname', operator: '=', value: 'x' }] } });
    expect(sourceData.status).toBe(400);

    expect((await stack.call('/vendors?nickname=x')).status).toBe(400);
    expect((await stack.call('/vendors?per_page=1001')).status).toBe(400);
    expect((await stack.call('/vendors?page=0')).status).toBe(400);
    expect((await stack.call('/vendors', { body: '{ not json' })).status).toBe(400);
    expect((await stack.call('/vendors', { body: { filters: [{ field: 'name', operator: 'in', value: 'x' }] } })).status).toBe(400);
  });
});

describe('GET /vendors/:id', () => {
  it('shows a vendor by Agave ID (after it was listed) and by source_id', async () => {
    await stack.call('/vendors?per_page=1000');
    const agaveId = stack.agaveId('vendor', '119');
    const byAgave = await stack.json<V>(`/vendors/${agaveId}`);
    expect(byAgave.status).toBe(200);
    expect(byAgave.body).toMatchObject({ id: agaveId, source_id: '119', name: 'Maria Lopez' });

    const bySource = await stack.json<V>('/vendors/source_id:119');
    expect(bySource.body).toEqual(byAgave.body);
  });

  it('writes the Agave ID of a source_id lookup to IdMap so it resolves next time', async () => {
    await stack.call('/vendors/source_id:124');
    const res = await stack.json<V>(`/vendors/${stack.agaveId('vendor', '124')}`);
    expect(res.status).toBe(200);
  });

  it('returns 404 for unknown IDs and 400 for malformed ones', async () => {
    expect((await stack.json<ErrorResponse>('/vendors/source_id:99999')).status).toBe(404);
    expect((await stack.json<ErrorResponse>('/vendors/00000000-0000-5000-8000-000000000000')).status).toBe(404);
    // A project ID is not a vendor ID.
    await stack.call('/projects/source_id:301');
    expect((await stack.call(`/vendors/${stack.agaveId('project', '301')}`)).status).toBe(404);
    const bad = await stack.json<ErrorResponse>('/vendors/119');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_request');
  });
});

describe('authentication', () => {
  it('returns 401 when a header is missing', async () => {
    for (const h of ['API-Version', 'Client-Id', 'Client-Secret', 'Account-Token']) {
      const res = await stack.json<ErrorResponse>('/vendors', { headers: { [h]: null } });
      expect(res.status).toBe(401);
      expect(res.body.error).toEqual({ code: 'unauthorized', message: `Missing ${h} header` });
    }
  });

  it('returns 401 for wrong credentials or an unsupported API version', async () => {
    const cases: Array<Record<string, string>> = [{ 'Client-Secret': 'wrong' }, { 'Client-Id': 'other' }, { 'Account-Token': 'unknown' }, { 'API-Version': '1999-01-01' }];
    for (const headers of cases) {
      const res = await stack.json<ErrorResponse>('/vendors', { headers });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('unauthorized');
    }
  });

  it('keeps /health public', async () => {
    const res = await stack.call('/health', { headers: { 'API-Version': null, 'Client-Id': null, 'Client-Secret': null, 'Account-Token': null } });
    expect(res.status).toBe(200);
  });
});

describe('logging', () => {
  it('logs requests and NetSuite calls without record data', async () => {
    stack.logs.length = 0;
    await stack.call('/vendors?per_page=1000', { headers: { 'Include-Source-Data': 'true' } });
    const text = stack.logs.join('\n');
    expect(text).not.toMatch(/Acme|companyname|taxidnum|@.*example\.com/);
    const request = stack.logs.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'request');
    expect(request).toMatchObject({ method: 'GET', route: '/vendors', status: 200, accountId: 'acct_e2e', netsuiteCalls: 1 });
  });
});

// ---------------------------------------------------------------------------------------------
// Writes (M8). Own stack, so the read tests above keep their counts.

describe('vendor writes', () => {
  let w: Stack;
  beforeAll(async () => { w = await startStack(); });
  afterAll(async () => { await w.close(); });
  type Bulk = { creates: Array<{ index: number; status: string; data?: V; error?: ErrorResponse['error'] }>; updates: Bulk['creates'] };
  const vendorRow = (id: string) => w.db.prepare('SELECT * FROM ns_vendor WHERE id = ?').get(Number(id)) as Record<string, unknown> | undefined;
  const vendorCount = () => (w.db.prepare('SELECT COUNT(*) AS n FROM ns_vendor').get() as { n: number }).n;

  it('POST /vendors creates a vendor with an address (the collection example)', async () => {
    const res = await w.json<V & ErrorResponse>('/vendors', {
      method: 'POST', headers: { 'Idempotency-Key': 'v-create-1' },
      body: { address: { street_1: 'Main St', city: 'Reno', state: 'CA', postal_code: '89434' }, phone: '(555) 010-2030', name: 'PA Acme Concrete', website: 'https://acme.example' },
    });
    expect(res.status).toBe(200);
    expect(Vendor.safeParse(res.body).success).toBe(true);
    expect(res.body).toMatchObject({
      name: 'PA Acme Concrete', phone: '(555) 010-2030', website: 'https://acme.example', status: 'Active',
      address: { street_1: 'Main St', city: 'Reno', state: 'CA', postal_code: '89434' },
    });
    expect(res.body.id).toBe(w.agaveId('vendor', res.body.source_id));
    expect(vendorRow(res.body.source_id)).toMatchObject({ externalid: 'agave-v-create-1', subsidiary: 1 });
    // Same key → same vendor; the list (SuiteQL) shows it with the same ID.
    const again = await w.call('/vendors', { method: 'POST', headers: { 'Idempotency-Key': 'v-create-1' }, body: { address: { street_1: 'Main St', city: 'Reno', state: 'CA', postal_code: '89434' }, phone: '(555) 010-2030', name: 'PA Acme Concrete', website: 'https://acme.example' } });
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    const shown = await w.json<V>(`/vendors/${res.body.id}`);
    expect(shown.body).toMatchObject({ name: 'PA Acme Concrete', address: { city: 'Reno' } });
  });

  it('rejects bad input with 400 and NetSuite rejections with source_error', async () => {
    expect((await w.json<ErrorResponse>('/vendors', { method: 'POST', body: { phone: '555' } })).status).toBe(400);
    expect((await w.json<ErrorResponse>('/vendors', { method: 'POST', body: { name: 'X', address: { country: 'USA' } } })).status).toBe(400);
    const before = vendorCount();
    const res = await w.json<ErrorResponse>('/vendors', { method: 'POST', body: { name: 'Bad Phone Co', phone: '12' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'netsuite_rejected', source_error: 'Phone numbers should have seven digits or more.' });
    expect(vendorCount()).toBe(before);
  });

  it('PUT /vendors/{id} changes only the sent fields and keeps the address', async () => {
    const before = (await w.json<V>('/vendors/source_id:101')).body;
    expect(before.address).not.toBeNull();
    const res = await w.json<V>('/vendors/source_id:101', { method: 'PUT', body: { name: 'Vendor 101 (updated)', fax: null, address: { postal_code: '99999' } } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ...before, name: 'Vendor 101 (updated)', fax: null, source_update_time: expect.any(String), address: { ...before.address, postal_code: '99999' } });
    expect((w.db.prepare('SELECT COUNT(*) AS n FROM ns_entityaddress WHERE nkey = ?').get(vendorRow('101')?.defaultbillingaddress as number) as { n: number }).n).toBe(1);
    // By Agave ID too; an empty body changes nothing.
    expect((await w.json<V>(`/vendors/${before.id}`, { method: 'PUT', body: {} })).body.name).toBe('Vendor 101 (updated)');
  });

  it('PUT renames a person vendor through first and last name, and 404s unknown vendors', async () => {
    const person = w.db.prepare(`SELECT id FROM ns_vendor WHERE isperson = 'T' LIMIT 1`).get() as { id: number };
    const res = await w.json<V>(`/vendors/source_id:${person.id}`, { method: 'PUT', body: { name: 'Maria del Carmen Lopez', status: 'Inactive' } });
    expect(res.body).toMatchObject({ name: 'Maria del Carmen Lopez', status: 'Inactive' });
    expect(vendorRow(String(person.id))).toMatchObject({ firstname: 'Maria', lastname: 'del Carmen Lopez', companyname: null, isinactive: 'T' });
    expect((await w.json<ErrorResponse>('/vendors/source_id:999999', { method: 'PUT', body: { name: 'x' } })).status).toBe(404);
    expect((await w.json<ErrorResponse>('/vendors/00000000-0000-5000-8000-000000000000', { method: 'PUT', body: { name: 'x' } })).status).toBe(404);
  });

  it("PATCH /vendors: Agave's bulk example returns per-record results and the good records exist", async () => {
    const good = (n: number) => ({
      address: { street_1: `Fave Street ${n}`, country: 'US', city: `San Francisco ${n}`, postal_code: `${n}`.repeat(5) },
      alternate_name: `Test ${n}`, email: `email${n}@email.com`, fax: `1-${n}${n}${n}-${n}${n}${n}-${n}${n}${n}${n}`, name: `Liam Test ${n}`,
      phone: `1-${n}${n}${n}-222-${n}${n}${n}${n}`, tax_number: `${n}`.repeat(9), website: `https://www.liamtest${n}.com`,
      source_data: { comments: 'business_register: ein' },
    });
    const body = {
      creates: [good(1), { name: 'Liam vendor that should fail', source_data: { phone: 'asdfasdfasdfasdfasdf' } }, good(2)],
      updates: [
        { id: 'source_id:102', email: 'contact+edited1@agaveapi.com' },
        { id: 'source_id:123123123123123', name: 'Update should Fail' },
        { id: 'source_id:103', email: 'contact+edited2@agaveapi.com' },
      ],
    };
    const before = vendorCount();
    const res = await w.json<Bulk>('/vendors', { method: 'PATCH', body, headers: { 'Idempotency-Key': 'bulk-1' } });
    expect(res.status).toBe(200);
    expect(res.body.creates.map((r) => [r.index, r.status])).toEqual([[0, 'success'], [1, 'error'], [2, 'success']]);
    expect(res.body.creates[1]?.error).toMatchObject({ code: 'netsuite_rejected', source_error: 'Phone numbers should have seven digits or more.' });
    expect(res.body.updates.map((r) => [r.index, r.status])).toEqual([[0, 'success'], [1, 'error'], [2, 'success']]);
    expect(res.body.updates[1]?.error?.code).toBe('not_found');
    expect(vendorCount()).toBe(before + 2);

    for (const [i, n] of [[0, 1], [2, 2]] as const) {
      const data = res.body.creates[i]?.data as V;
      expect(Vendor.safeParse(data).success).toBe(true);
      expect(data).toMatchObject({ name: `Liam Test ${n}`, alternate_name: `Test ${n}`, tax_number: `${n}`.repeat(9), address: { country: 'US', city: `San Francisco ${n}` } });
      expect(vendorRow(data.source_id)).toMatchObject({ externalid: `agave-bulk-1:c${i}`, entityid: `Test ${n}` });
    }
    expect((await w.json<V>('/vendors/source_id:102')).body.email).toBe('contact+edited1@agaveapi.com');
    expect((await w.json<V>('/vendors/source_id:103')).body.email).toBe('contact+edited2@agaveapi.com');

    // Sending the same bulk request again creates nothing new.
    const again = await w.json<Bulk>('/vendors', { method: 'PATCH', body, headers: { 'Idempotency-Key': 'bulk-1' } });
    expect(again.body.creates[0]?.data?.id).toBe(res.body.creates[0]?.data?.id);
    expect(vendorCount()).toBe(before + 2);
  });

  it('PATCH /vendors reports invalid records per record and rejects bad envelopes', async () => {
    const res = await w.json<Bulk>('/vendors', { method: 'PATCH', body: { creates: [{ email: 'no-name@example.com' }], updates: [{ name: 'no id' }] } });
    expect(res.status).toBe(200);
    expect([res.body.creates[0]?.error?.code, res.body.updates[0]?.error?.code]).toEqual(['invalid_request', 'invalid_request']);
    expect((await w.json<ErrorResponse>('/vendors', { method: 'PATCH', body: {} })).status).toBe(400);
    expect((await w.json<ErrorResponse>('/vendors', { method: 'PATCH', body: { creates: Array.from({ length: 51 }, () => ({ name: 'x' })) } })).status).toBe(400);
  });
});
