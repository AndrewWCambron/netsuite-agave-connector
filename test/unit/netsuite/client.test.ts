import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/lib/logger.js';
import { baseUrlFor, NetSuiteClient } from '../../../src/netsuite/client.js';
import { DeadlineExceededError, NetSuiteError } from '../../../src/netsuite/errors.js';
import { Semaphore } from '../../../src/netsuite/semaphore.js';

const credentials = { accountId: 'TSTDRV1', consumerKey: 'ck', consumerSecret: 'cs', tokenId: 'tk', tokenSecret: 'ts' };

interface Sent { url: string; method: string; headers: Record<string, string>; body: unknown }

function client(responses: Array<Response | Error>, extra: { deadline?: number; now?: () => number } = {}) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const fetchFn = ((url: string, init: RequestInit) => {
    sent.push({
      url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const next = responses.shift();
    if (next === undefined) throw new Error('no more responses');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }) as typeof fetch;
  const c = new NetSuiteClient({
    baseUrl: 'https://tstdrv1.suitetalk.api.netsuite.com/', credentials, maxConcurrency: 4, fetch: fetchFn,
    nonce: () => 'nonce', now: extra.now ?? (() => 1_700_000_000_000), logger: createLogger({}, (l) => logs.push(l)),
    semaphore: new Semaphore(4), retry: { sleep: () => Promise.resolve(), random: () => 0 },
    ...(extra.deadline !== undefined ? { deadline: extra.deadline } : {}),
  });
  return { c, sent, logs };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const nsErr = (status: number, code: string) => json({ status, 'o:errorDetails': [{ detail: 'd', 'o:errorCode': code }] }, status);

describe('baseUrlFor', () => {
  it('derives the SuiteTalk host or uses the override', () => {
    expect(baseUrlFor('TSTDRV123_SB1', null)).toBe('https://tstdrv123-sb1.suitetalk.api.netsuite.com');
    expect(baseUrlFor('X', 'http://localhost:4010/')).toBe('http://localhost:4010');
  });
});

describe('NetSuiteClient.suiteql', () => {
  it('posts a signed transient query with limit/offset and fills omitted columns with null', async () => {
    const { c, sent } = client([json({ items: [{ links: [], id: '1', companyname: 'Acme' }, { links: [], id: '2' }], hasMore: true, totalResults: 30, offset: 10, count: 2 })]);
    const page = await c.suiteql('SELECT id, companyname FROM vendor', { limit: 2, offset: 10 }, ['id', 'companyname']);
    expect(page).toEqual({ items: [{ id: '1', companyname: 'Acme' }, { id: '2', companyname: null }], hasMore: true, totalResults: 30, offset: 10, count: 2 });
    const req = sent[0];
    expect(req?.url).toBe('https://tstdrv1.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=2&offset=10');
    expect(req?.method).toBe('POST');
    expect(req?.headers.Prefer).toBe('transient');
    expect(req?.headers.Authorization).toMatch(/^OAuth realm="TSTDRV1", .*oauth_signature_method="HMAC-SHA256"/);
    expect(req?.body).toEqual({ q: 'SELECT id, companyname FROM vendor' });
    expect(c.stats.calls).toBe(1);
  });

  it('rejects limits outside 1..1000 before calling NetSuite', async () => {
    const { c, sent } = client([]);
    await expect(c.suiteql('SELECT 1 FROM vendor', { limit: 1001, offset: 0 })).rejects.toThrow(RangeError);
    await expect(c.suiteql('SELECT 1 FROM vendor', { limit: 10, offset: -1 })).rejects.toThrow(RangeError);
    expect(sent).toHaveLength(0);
  });

  it('retries 429 and 503 with a fresh signature, but not 400', async () => {
    const ok = json({ items: [], hasMore: false, totalResults: 0, offset: 0, count: 0 });
    const { c, sent } = client([nsErr(429, 'CONCURRENCY_LIMIT_EXCEEDED'), nsErr(503, 'X'), ok]);
    await expect(c.suiteql('SELECT id FROM vendor', { limit: 10, offset: 0 })).resolves.toMatchObject({ items: [] });
    expect(sent).toHaveLength(3);

    const bad = client([nsErr(400, 'INVALID_PARAMETER')]);
    await expect(bad.c.suiteql('SELECT nope FROM vendor', { limit: 10, offset: 0 })).rejects.toMatchObject({ status: 400, code: 'INVALID_PARAMETER' });
    expect(bad.sent).toHaveLength(1);
  });

  it('turns network failures into retryable NetSuiteErrors', async () => {
    const { c, sent } = client([new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed')]);
    await expect(c.suiteql('SELECT id FROM vendor', { limit: 1, offset: 0 })).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    expect(sent).toHaveLength(3);
  });

  it('stops at the deadline', async () => {
    const { c, sent } = client([], { deadline: 1_700_000_000_000 });
    await expect(c.suiteqlOne('SELECT id FROM vendor')).rejects.toBeInstanceOf(DeadlineExceededError);
    expect(sent).toHaveLength(0);
  });

  it('logs method, path, status and duration, never the query', async () => {
    const { c, logs } = client([json({ items: [], hasMore: false, totalResults: 0, offset: 0, count: 0 })]);
    await c.suiteql("SELECT id FROM vendor WHERE companyname = 'Secret Co'", { limit: 1, offset: 0 });
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain('Secret');
    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ event: 'netsuite_call', method: 'POST', path: '/services/rest/query/v1/suiteql', status: 200 });
  });
});

describe('NetSuiteClient records', () => {
  it('parses the new ID from the Location header of a 204', async () => {
    const { c, sent } = client([new Response(null, { status: 204, headers: { Location: 'https://tstdrv1.suitetalk.api.netsuite.com/services/rest/record/v1/vendorBill/4242' } })]);
    await expect(c.createRecord('vendorBill', { tranId: 'X' })).resolves.toEqual({ id: '4242' });
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'https://tstdrv1.suitetalk.api.netsuite.com/services/rest/record/v1/vendorBill', body: { tranId: 'X' } });
  });

  it('fails when a create has no usable Location', async () => {
    const { c } = client([new Response(null, { status: 204 })]);
    await expect(c.createRecord('vendor', {})).rejects.toMatchObject({ code: 'MISSING_LOCATION' });
  });

  it('gets and patches records, rejecting unsafe path parts', async () => {
    const { c, sent } = client([json({ id: '7' }), new Response(null, { status: 204 })]);
    await expect(c.getRecord('vendor', '7', { expandSubResources: true })).resolves.toEqual({ id: '7' });
    await c.updateRecord('vendor', '7', { email: 'a@b.c' });
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://tstdrv1.suitetalk.api.netsuite.com/services/rest/record/v1/vendor/7?expandSubResources=true',
      'PATCH https://tstdrv1.suitetalk.api.netsuite.com/services/rest/record/v1/vendor/7',
    ]);
    await expect(c.getRecord('vendor', '7/../../x')).rejects.toThrow(TypeError);
    await expect(c.getRecord('vendor?x=1', '7')).rejects.toThrow(TypeError);
  });

  it('throws NetSuiteError with status and code on 404', async () => {
    const { c } = client([nsErr(404, 'NONEXISTENT_ID')]);
    const err = await c.getRecord('vendor', '1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetSuiteError);
    expect(err).toMatchObject({ status: 404, code: 'NONEXISTENT_ID' });
  });
});
