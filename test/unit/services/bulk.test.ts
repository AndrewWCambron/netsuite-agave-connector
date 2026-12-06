import { describe, expect, it, vi } from 'vitest';
import { createIdContext } from '../../../src/agave/ids.js';
import { BulkWriteBody } from '../../../src/agave/schemas/bulk.js';
import { VendorBulkUpdate, VendorCreate } from '../../../src/agave/schemas/vendor.js';
import type { RequestContext } from '../../../src/context.js';
import { vendorMapper } from '../../../src/mappers/vendor.js';
import type { NetSuiteClient } from '../../../src/netsuite/client.js';
import { BULK_START_MARGIN_MS, bulkWriteResource } from '../../../src/services/resources.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';
import { memoryIdempotencyStore } from '../../../src/store/idempotency.js';
import type { AccountSettings } from '../../../src/mappers/types.js';

function setup(nowMs: number, deadline: number, idempotencyKey: string | null = null) {
  let nextId = 600;
  const netsuite = {
    createRecord: vi.fn(async () => ({ id: String(nextId++) })),
    getRecord: vi.fn(async (_t: string, id: string) => ({ id, companyName: `V${id}`, isInactive: false, subsidiary: { id: '1' } })),
    updateRecord: vi.fn(async () => undefined),
    findByExternalId: vi.fn(async () => null),
    suiteql: vi.fn(),
  };
  const ctx = {
    account: { accountId: 'acct1' }, settings: { timeZone: 'America/Los_Angeles', subsidiaryId: '1' } as AccountSettings,
    netsuite: netsuite as unknown as NetSuiteClient, ids: createIdContext('acct1', memoryIdMapStore()), includeSourceData: false,
    idempotencyKey, deadline, requestId: 'r1',
  } as unknown as RequestContext;
  const store = memoryIdempotencyStore();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps = { store, now: () => nowMs, logger: logger as never };
  return { ctx, deps, netsuite, store };
}
const schemas = { create: VendorCreate, update: VendorBulkUpdate };

describe('bulkWriteResource', () => {
  it('returns results in request order and keys each create by the header and index', async () => {
    const { ctx, deps, store } = setup(0, 60_000, 'bulk-k');
    const body = BulkWriteBody.parse({ creates: [{ name: 'A' }, { phone: 'no name' }, { name: 'C' }], updates: [{ id: 'source_id:101', email: 'x@y.co' }] });
    const res = await bulkWriteResource(vendorMapper, ctx, deps, '/vendors', body, schemas);
    expect(res.creates.map((r) => [r.index, r.status])).toEqual([[0, 'success'], [1, 'error'], [2, 'success']]);
    expect(res.creates[1]).toMatchObject({ error: { code: 'invalid_request' } });
    expect(res.updates).toEqual([expect.objectContaining({ index: 0, status: 'success' })]);
    expect([...store.records.keys()].sort()).toEqual(['acct1#bulk-k:c0', 'acct1#bulk-k:c2']);
  });

  it('answers records it could not start before the deadline with timeout', async () => {
    const { ctx, deps, netsuite } = setup(0, BULK_START_MARGIN_MS - 1);
    const body = BulkWriteBody.parse({ creates: [{ name: 'A' }], updates: [{ id: 'source_id:101', name: 'B' }] });
    const res = await bulkWriteResource(vendorMapper, ctx, deps, '/vendors', body, schemas);
    expect([res.creates[0]?.status, res.updates[0]?.status]).toEqual(['error', 'error']);
    expect(res.creates[0]).toMatchObject({ error: { code: 'timeout' } });
    expect(netsuite.createRecord).not.toHaveBeenCalled();
  });

  it('rejects a malformed Idempotency-Key for the whole request', async () => {
    const { ctx, deps } = setup(0, 60_000, 'bad key');
    await expect(bulkWriteResource(vendorMapper, ctx, deps, '/vendors', BulkWriteBody.parse({ creates: [{ name: 'A' }] }), schemas))
      .rejects.toMatchObject({ status: 400 });
  });
});
