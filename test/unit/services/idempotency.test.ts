import { describe, expect, it } from 'vitest';
import type { RequestContext } from '../../../src/context.js';
import { deriveIdempotencyKey, externalIdFor, STALE_CLAIM_MS, withIdempotency } from '../../../src/services/idempotency.js';
import { memoryIdempotencyStore } from '../../../src/store/idempotency.js';

const ctx = (idempotencyKey: string | null = null, accountId = 'acct1') => ({ account: { accountId }, idempotencyKey }) as unknown as RequestContext;
const result = { agaveId: 'a', netsuiteId: '5000' };

function setup() {
  const store = memoryIdempotencyStore();
  let t = 1_800_000_000_000;
  const deps = { store, now: () => t };
  return { store, deps, advance: (ms: number) => { t += ms; } };
}

describe('withIdempotency', () => {
  it('runs once and replays the result', async () => {
    const { deps } = setup();
    let calls = 0;
    const fn = () => { calls++; return Promise.resolve(result); };
    expect(await withIdempotency(ctx(), deps, 'k', 'h', fn)).toEqual({ result, replayed: false });
    expect(await withIdempotency(ctx(), deps, 'k', 'h', fn)).toEqual({ result, replayed: true });
    expect(calls).toBe(1);
  });

  it('422s for the same key with another request, 409s while running', async () => {
    const { deps } = setup();
    await withIdempotency(ctx(), deps, 'k', 'h', () => Promise.resolve(result));
    await expect(withIdempotency(ctx(), deps, 'k', 'other', () => Promise.resolve(result))).rejects.toMatchObject({ status: 422, code: 'idempotency_conflict' });
    let release!: () => void;
    const running = withIdempotency(ctx(), deps, 'k2', 'h', () => new Promise((r) => { release = () => r(result); }));
    await expect(withIdempotency(ctx(), deps, 'k2', 'h', () => Promise.resolve(result))).rejects.toMatchObject({ status: 409, code: 'request_in_progress' });
    release();
    await running;
  });

  it('lets a failed or stale attempt be taken over, flagged so the caller checks NetSuite first', async () => {
    const { deps, store, advance } = setup();
    await expect(withIdempotency(ctx(), deps, 'k', 'h', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(store.records.get('acct1#k')).toMatchObject({ status: 'failed', error: { code: 'internal_error' } });
    const takeovers: boolean[] = [];
    await withIdempotency(ctx(), deps, 'k', 'h', ({ takeover }) => { takeovers.push(takeover); return Promise.resolve(result); });
    expect(takeovers).toEqual([true]);

    // A claim that was never completed (the Lambda died) becomes stale after STALE_CLAIM_MS.
    store.records.set('acct1#s', { pk: 'acct1#s', status: 'in_progress', requestHash: 'h', claimedAt: deps.now(), expiresAt: deps.now() / 1000 + 100 });
    await expect(withIdempotency(ctx(), deps, 's', 'h', () => Promise.resolve(result))).rejects.toMatchObject({ status: 409 });
    advance(STALE_CLAIM_MS + 1);
    await withIdempotency(ctx(), deps, 's', 'h', ({ takeover }) => { takeovers.push(takeover); return Promise.resolve(result); });
    expect(takeovers).toEqual([true, true]);
  });

  it('scopes keys per account and forgets them after 24 hours', async () => {
    const { deps, advance } = setup();
    await withIdempotency(ctx(), deps, 'k', 'h', () => Promise.resolve(result));
    expect((await withIdempotency(ctx(null, 'acct2'), deps, 'k', 'other', () => Promise.resolve(result))).replayed).toBe(false);
    advance(24 * 3600 * 1000 + 1);
    const again = await withIdempotency(ctx(), deps, 'k', 'other', ({ takeover }) => { expect(takeover).toBe(false); return Promise.resolve(result); });
    expect(again.replayed).toBe(false);
  });
});

describe('deriveIdempotencyKey', () => {
  it('uses a valid header as is', () => {
    expect(deriveIdempotencyKey(ctx('order-123:v2'), 'POST', '/ap-invoices', {})).toBe('order-123:v2');
    expect(externalIdFor('order-123:v2')).toBe('agave-order-123:v2');
    for (const bad of ['has space', 'x'.repeat(65), "x' OR 1=1", 'é']) {
      expect(() => deriveIdempotencyKey(ctx(bad), 'POST', '/ap-invoices', {}), bad).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  it('hashes account, method, path and body otherwise', () => {
    const k = deriveIdempotencyKey(ctx(), 'POST', '/ap-invoices', { a: 1, b: 2 });
    expect(k).toMatch(/^auto-[0-9a-f]{40}$/);
    expect(deriveIdempotencyKey(ctx(), 'POST', '/ap-invoices', { b: 2, a: 1 })).toBe(k);
    expect(deriveIdempotencyKey(ctx(null, 'acct2'), 'POST', '/ap-invoices', { a: 1, b: 2 })).not.toBe(k);
    expect(deriveIdempotencyKey(ctx(), 'POST', '/ap-invoices', { a: 1, b: 3 })).not.toBe(k);
  });
});
