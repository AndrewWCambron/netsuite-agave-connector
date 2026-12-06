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
