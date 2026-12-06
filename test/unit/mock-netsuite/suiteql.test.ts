import { describe, expect, it } from 'vitest';
import { createHarness, type NsErrorResponse, type SuiteQLResponse } from './helpers.js';

describe('mock SuiteQL endpoint (milestone 2 checks)', () => {
  it('returns the 25 seeded vendors in pages', async () => {
    const h = createHarness();
    const ids: string[] = [];
    const pages: SuiteQLResponse[] = [];
    for (let offset = 0; ; offset += 10) {
      const res = await h.suiteql('SELECT id, companyname FROM vendor ORDER BY id', { limit: 10, offset });
      expect(res.status).toBe(200);
      const page = (await res.json()) as SuiteQLResponse;
      pages.push(page);
      ids.push(...page.items.map((i) => i.id as string));
      if (!page.hasMore) break;
    }
    expect(pages.map((p) => p.count)).toEqual([10, 10, 5]);
    expect(pages.every((p) => p.totalResults === 25)).toBe(true);
    expect(pages.map((p) => p.offset)).toEqual([0, 10, 20]);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    expect(ids[0]).toBe('101');
    expect(pages[0]?.links.find((l) => l.rel === 'next')?.href).toContain('offset=10');
  });

  it('rejects a request without Prefer: transient with 400', async () => {
    const h = createHarness();
    const res = await h.suiteql('SELECT id FROM vendor', {}, {});
    expect(res.status).toBe(400);
    const body = (await res.json()) as NsErrorResponse;
    expect(body['o:errorDetails'][0]?.detail).toContain('Prefer: transient');
  });

  it('rejects a bad signature with 401', async () => {
    const h = createHarness();
    const res = await h.request('/services/rest/query/v1/suiteql', {
      method: 'POST',
      body: { q: 'SELECT id FROM vendor' },
      headers: { Prefer: 'transient' },
      credentials: { ...h.credentials, tokenSecret: 'wrong' },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as NsErrorResponse;
    expect(body['o:errorDetails'][0]?.['o:errorCode']).toBe('INVALID_LOGIN');
  });
});

describe('mock SuiteQL behavior', () => {
  it('returns strings, omits null columns and adds links to every item', async () => {
    const h = createHarness();
    const res = await h.suiteql("SELECT id, companyname, firstname, lastname, isperson FROM vendor WHERE id IN (101, 119) ORDER BY id");
    const body = (await res.json()) as SuiteQLResponse;
    expect(body.items).toEqual([
      { links: [], id: '101', companyname: 'Acme Concrete Supply', isperson: 'F' },
      { links: [], id: '119', firstname: 'Maria', lastname: 'Lopez', isperson: 'T' },
    ]);
  });

  it('defaults limit to 1000 and rejects limit above 1000', async () => {
    const h = createHarness();
    const ok = (await (await h.suiteql('SELECT id FROM vendor')).json()) as SuiteQLResponse;
    expect(ok.count).toBe(25);
    expect(ok.hasMore).toBe(false);
    expect((await h.suiteql('SELECT id FROM vendor', { limit: 1001 })).status).toBe(400);
    expect((await h.suiteql('SELECT id FROM vendor', { limit: 0 })).status).toBe(400);
  });

  it('signs and checks limit/offset as part of the signature', async () => {
    const h = createHarness();
    // Sign one URL, send another: the signature no longer matches.
    const { buildAuthorizationHeader } = await import('../../../src/netsuite/auth.js');
    const auth = buildAuthorizationHeader({
      method: 'POST', url: 'http://mock.test/services/rest/query/v1/suiteql?limit=10&offset=0',
      credentials: h.credentials, nonce: 'x', timestamp: Math.floor(Date.UTC(2026, 11, 6, 12) / 1000),
    });
    const res = await h.request('/services/rest/query/v1/suiteql?limit=10&offset=10', {
      method: 'POST', body: { q: 'SELECT id FROM vendor' }, sign: false, headers: { Prefer: 'transient', Authorization: auth },
    });
    expect(res.status).toBe(401);
  });

  it('supports NetSuite SQL functions', async () => {
    const h = createHarness();
    const res = await h.suiteql(
      "SELECT BUILTIN.DF(entitystatus) AS status, NVL(enddate, projectedenddate) AS finish FROM job " +
      "WHERE lastmodifieddate >= TO_DATE('2026-01-01 00:00:00', 'YYYY-MM-DD HH24:MI:SS') AND id = 302",
    );
    const body = (await res.json()) as SuiteQLResponse;
    expect(body.items).toEqual([{ links: [], status: 'Closed', finish: '2026-04-06' }]);
  });

  it('returns NetSuite-style 400 for invalid queries and non-SELECT statements', async () => {
    const h = createHarness();
    const bad = await h.suiteql('SELECT nosuchcolumn FROM vendor');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as NsErrorResponse)['o:errorDetails'][0]?.detail).toContain('Invalid search query');
    expect((await h.suiteql("DELETE FROM vendor")).status).toBe(400);
    expect((await h.suiteql("SELECT 1; DELETE FROM vendor")).status).toBe(400);
    const count = (await (await h.suiteql('SELECT COUNT(*) AS n FROM vendor')).json()) as SuiteQLResponse;
    expect(count.items[0]?.n).toBe('25');
  });

  it('hides rows written within the visibility delay', async () => {
    const h = createHarness({}, 60);
    const t = Date.UTC(2026, 11, 6, 12);
    h.db.prepare(
      "INSERT INTO ns_vendor (id, entityid, companyname, datecreated, lastmodifieddate, _written_at) VALUES (900, 'V900', 'Late Vendor', '2026-12-06 04:00:00', '2026-12-06 04:00:00', ?)",
    ).run(t);
    const count = async (): Promise<string> =>
      ((await (await h.suiteql('SELECT COUNT(*) AS n FROM vendor')).json()) as SuiteQLResponse).items[0]?.n as string;
    expect(await count()).toBe('25');
    h.setNow(t + 61_000);
    expect(await count()).toBe('26');
  });
});

describe('mock auth', () => {
  it('rejects a missing header, a wrong realm and a stale timestamp', async () => {
    const h = createHarness();
    expect((await h.suiteql('SELECT id FROM vendor', {}, { Prefer: 'transient' }).then(() => h.request('/services/rest/record/v1/vendor/101', { sign: false }))).status).toBe(401);
    expect((await h.request('/services/rest/record/v1/vendor/101', { credentials: { ...h.credentials, accountId: 'OTHER' } })).status).toBe(401);
    const ok = await h.request('/services/rest/record/v1/vendor/101');
    expect(ok.status).toBe(200);
    h.setNow(Date.UTC(2026, 11, 6, 12) + 0);
    const { buildAuthorizationHeader } = await import('../../../src/netsuite/auth.js');
    const stale = buildAuthorizationHeader({
      method: 'GET', url: 'http://mock.test/services/rest/record/v1/vendor/101', credentials: h.credentials, nonce: 's',
      timestamp: Math.floor(Date.UTC(2026, 11, 6, 11, 50) / 1000),
    });
    expect((await h.request('/services/rest/record/v1/vendor/101', { sign: false, headers: { Authorization: stale } })).status).toBe(401);
  });
});

describe('mock chaos', () => {
  it('answers 429 in NetSuite format when the random draw is under MOCK_429_RATE', async () => {
    const h = createHarness({ rate429: 0.3, random: () => 0.1 });
    const res = await h.suiteql('SELECT id FROM vendor');
    expect(res.status).toBe(429);
    expect(((await res.json()) as NsErrorResponse)['o:errorDetails'][0]?.['o:errorCode']).toBe('CONCURRENCY_LIMIT_EXCEEDED');
    const h2 = createHarness({ rate429: 0.3, random: () => 0.5 });
    expect((await h2.suiteql('SELECT id FROM vendor')).status).toBe(200);
  });
});

describe('mock SuiteQL against transactions', () => {
  it('runs unquoted SuiteQL joins on transaction and transactionline', async () => {
    const h = createHarness();
    const res = await h.suiteql(
      "SELECT t.id, tl.id AS line, tl.netamount FROM transaction t JOIN transactionline tl ON tl.transaction = t.id " +
      "WHERE t.type = 'VendBill' AND t.id = 1001 AND tl.mainline = 'F' AND tl.expenseaccount = 4",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as SuiteQLResponse;
    expect(body.count).toBe(1);
    expect(Number(body.items[0]?.netamount)).toBeGreaterThan(0);
  });
});
