import { serve, type ServerType } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../../mock-netsuite/src/db.js';
import { seed } from '../../mock-netsuite/src/seed.js';
import { createMockApp, loadMockCredentials, type MockOptions } from '../../mock-netsuite/src/server.js';
import { createLogger } from '../../src/lib/logger.js';
import { NetSuiteClient } from '../../src/netsuite/client.js';
import { Semaphore } from '../../src/netsuite/semaphore.js';
import { escapeLiteral, condition, SuiteQLBuilder } from '../../src/netsuite/suiteql.js';
import type { NsVendorRow } from '../../src/netsuite/types.js';

const credentials = loadMockCredentials();

async function startMockServer(overrides: Partial<MockOptions> = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const db = openDb();
  seed(db);
  const app = createMockApp(db, { credentials, rate429: 0, latencyMs: 0, visibilityDelaySeconds: 0, ...overrides });
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

function clientFor(baseUrl: string, creds = credentials): NetSuiteClient {
  return new NetSuiteClient({
    baseUrl, credentials: creds, maxConcurrency: 4, logger: createLogger({}, () => {}), semaphore: new Semaphore(4),
    deadline: Date.now() + 25_000,
  });
}

const VENDOR_COLUMNS = ['id', 'entityid', 'companyname', 'isperson', 'firstname', 'lastname'] as const;
type VendorPick = Pick<NsVendorRow, (typeof VENDOR_COLUMNS)[number]>;

describe('NetSuiteClient against the running mock', () => {
  let mock: Awaited<ReturnType<typeof startMockServer>>;
  beforeAll(async () => { mock = await startMockServer(); });
  afterAll(async () => { await mock.close(); });

  it('reads all 25 vendors page by page', async () => {
    const client = clientFor(mock.url);
    const query = new SuiteQLBuilder().select(...VENDOR_COLUMNS).from('vendor').orderBy({ column: 'id', dir: 'ASC' }).build();
    const vendors: VendorPick[] = [];
    for (let offset = 0; ; offset += 10) {
      const page = await client.suiteql<VendorPick>(query, { limit: 10, offset }, VENDOR_COLUMNS);
      vendors.push(...page.items);
      if (!page.hasMore) break;
    }
    expect(vendors).toHaveLength(25);
    expect(client.stats.calls).toBe(3);
    const person = vendors.find((v) => v.id === '119');
    expect(person).toEqual({ id: '119', entityid: 'V119', companyname: null, isperson: 'T', firstname: 'Maria', lastname: 'Lopez' });
  });

  it('runs a builder query with an escaped injection attempt as a plain value', async () => {
    const client = clientFor(mock.url);
    const query = new SuiteQLBuilder().select('id').from('vendor')
      .where(condition('companyname', '=', escapeLiteral("x' OR '1'='1"))).build();
    const page = await client.suiteql<{ id: string }>(query, { limit: 100, offset: 0 });
    expect(page.items).toEqual([]);
  });

  it('gets a record and maps NetSuite errors', async () => {
    const client = clientFor(mock.url);
    await expect(client.getRecord<{ companyName: string }>('vendor', '101')).resolves.toMatchObject({ companyName: 'Acme Concrete Supply' });
    await expect(client.getRecord('vendor', '99999')).rejects.toMatchObject({ status: 404, code: 'NONEXISTENT_ID' });
    await expect(clientFor(mock.url, { ...credentials, tokenSecret: 'wrong' }).suiteqlOne('SELECT id FROM vendor'))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_LOGIN' });
  });
});

describe('NetSuiteClient retries against a mock answering every other request with 429', () => {
  let mock: Awaited<ReturnType<typeof startMockServer>>;
  beforeAll(async () => {
    let n = 0;
    mock = await startMockServer({ rate429: 0.5, random: () => (n++ % 2 === 0 ? 0.1 : 0.9) });
  });
  afterAll(async () => { await mock.close(); });

  it('still reads every page', async () => {
    const client = clientFor(mock.url);
    const query = new SuiteQLBuilder().select('id').from('vendor').orderBy({ column: 'id', dir: 'ASC' }).build();
    const ids: string[] = [];
    for (let offset = 0; ; offset += 10) {
      const page = await client.suiteql<{ id: string }>(query, { limit: 10, offset });
      ids.push(...page.items.map((i) => i.id));
      if (!page.hasMore) break;
    }
    expect(ids).toHaveLength(25);
    expect(client.stats.calls).toBe(6); // each page: one 429, one success
  });
});
