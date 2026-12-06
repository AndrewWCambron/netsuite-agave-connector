import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vendor } from '../../src/agave/schemas/vendor.js';
import type { DeletedRecord } from '../../src/agave/schemas/common.js';
import { startStack, type Stack } from './setup.js';

let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

/** Inserts a vendor whose lastmodifieddate is the given account-zone (America/Los_Angeles) time. */
function insertVendor(id: number, modifiedLocal: string, writtenAt = 0): void {
  stack.db.prepare(
    `INSERT INTO ns_vendor (id, entityid, companyname, subsidiary, datecreated, lastmodifieddate, _written_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
  ).run(id, `V${id}`, `Change Test ${id}`, modifiedLocal, modifiedLocal, writtenAt);
}

const since = (iso: string) => ({ filters: [{ field: 'source_update_time', operator: '>=', value: iso }] });

describe('change queries', () => {
  it('moves source_update_time back by the overlap so late-visible changes are not missed', async () => {
    // Cursor 2027-01-01T08:00:00Z = 2027-01-01 00:00:00 in Los Angeles.
    insertVendor(901, '2026-12-31 23:57:00'); // 3 minutes before the cursor: inside the 5-minute overlap
    insertVendor(902, '2026-12-31 23:50:00'); // 10 minutes before: outside
    insertVendor(903, '2027-01-01 00:10:00'); // after the cursor
    const { status, body } = await stack.json<Vendor[]>('/vendors', { body: since('2027-01-01T08:00:00Z') });
    expect(status).toBe(200);
    expect(body.map((v) => v.source_id)).toEqual(['901', '903']);
    expect(body[0]?.source_update_time).toBe('2027-01-01T07:57:00Z');
  });

  it('treats > like >= after the overlap', async () => {
    const { body } = await stack.json<Vendor[]>('/vendors', { body: { filters: [{ field: 'source_update_time', operator: '>', value: '2027-01-01T08:10:00Z' }] } });
    expect(body.map((v) => v.source_id)).toEqual(['903']);
  });

  it('adds deleted records on the last page with include_deleted=true', async () => {
    const { body } = await stack.json<Array<Vendor | DeletedRecord>>('/vendors?include_deleted=true&per_page=1000');
    const deleted = body.filter((r) => r.status === 'Deleted');
    expect(deleted).toEqual([
      { id: stack.agaveId('vendor', '126'), source_id: '126', source_create_time: null, source_update_time: expect.stringMatching(/^2026-11-/), status: 'Deleted' },
    ]);
    const firstPage = await stack.json<Array<Vendor | DeletedRecord>>('/vendors?include_deleted=true&per_page=5');
    expect(firstPage.body.some((r) => r.status === 'Deleted')).toBe(false);
    const sinceLater = await stack.json<Array<Vendor | DeletedRecord>>('/vendors?include_deleted=true', { body: since('2026-12-15T00:00:00Z') });
    expect(sinceLater.body.some((r) => r.status === 'Deleted')).toBe(false);
  });
});

describe('change queries with the mock visibility delay', () => {
  let delayed: Stack;
  beforeAll(async () => { delayed = await startStack({ visibilityDelaySeconds: 3600 }); });
  afterAll(async () => { await delayed.close(); });

  it('does not show a record until it becomes visible in SuiteQL', async () => {
    delayed.db.prepare(
      `INSERT INTO ns_vendor (id, entityid, companyname, subsidiary, datecreated, lastmodifieddate, _written_at)
       VALUES (950, 'V950', 'Just Written', 1, '2027-01-01 00:00:00', '2027-01-01 00:00:00', ?)`,
    ).run(Date.now());
    const { body } = await delayed.json<Vendor[]>('/vendors', { body: since('2027-01-01T07:00:00Z') });
    expect(body.map((v) => v.source_id)).toEqual([]);
  });
});
