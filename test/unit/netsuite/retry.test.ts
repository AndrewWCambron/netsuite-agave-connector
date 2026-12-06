import { describe, expect, it } from 'vitest';
import { NetSuiteError } from '../../../src/netsuite/errors.js';
import { backoffMs, isRetryable, withRetry, type RetryOptions } from '../../../src/netsuite/retry.js';

function harness(overrides: Partial<RetryOptions> = {}) {
  let now = 1_000_000;
  const sleeps: number[] = [];
  const opts: RetryOptions = {
    attempts: 3, baseMs: 200, capMs: 2000, deadline: now + 25_000,
    now: () => now,
    sleep: (ms) => { sleeps.push(ms); now += ms; return Promise.resolve(); },
    random: () => 0.5,
    ...overrides,
  };
  return { opts, sleeps };
}

function failingThen<T>(errors: unknown[], value: T) {
  const calls: number[] = [];
  const fn = (attempt: number): Promise<T> => {
    calls.push(attempt);
    const err = errors[attempt - 1];
    return err === undefined ? Promise.resolve(value) : Promise.reject(err);
  };
  return { fn, calls };
}

describe('isRetryable', () => {
  it('retries 429, 5xx and network errors only', () => {
    for (const s of [0, 429, 500, 502, 503, 504]) expect(isRetryable(new NetSuiteError(s, null, ''))).toBe(true);
    for (const s of [400, 401, 403, 404, 405, 409, 501]) expect(isRetryable(new NetSuiteError(s, null, ''))).toBe(false);
    expect(isRetryable(new Error('boom'))).toBe(false);
  });
});

describe('withRetry', () => {
  it('retries 429 and 5xx, then succeeds', async () => {
    const { opts, sleeps } = harness();
    const { fn, calls } = failingThen([new NetSuiteError(429, null, ''), new NetSuiteError(503, null, '')], 'ok');
    await expect(withRetry(fn, opts)).resolves.toBe('ok');
    expect(calls).toEqual([1, 2, 3]);
    expect(sleeps).toEqual([100, 200]); // full jitter with random 0.5: 0.5 * 200, 0.5 * 400
  });

  it('never retries a 400', async () => {
    const { opts, sleeps } = harness();
    const err = new NetSuiteError(400, 'USER_ERROR', 'bad field');
    const { fn, calls } = failingThen([err], 'ok');
    await expect(withRetry(fn, opts)).rejects.toBe(err);
    expect(calls).toEqual([1]);
    expect(sleeps).toEqual([]);
  });

  it('gives up after the last attempt with the last error', async () => {
    const { opts } = harness();
    const last = new NetSuiteError(500, null, 'third');
    const { fn, calls } = failingThen([new NetSuiteError(500, null, ''), new NetSuiteError(500, null, ''), last], 'ok');
    await expect(withRetry(fn, opts)).rejects.toBe(last);
    expect(calls).toEqual([1, 2, 3]);
  });

  it('honors Retry-After in seconds', async () => {
    const { opts, sleeps } = harness();
    const { fn } = failingThen([new NetSuiteError(429, null, '', null, '3')], 'ok');
    await withRetry(fn, opts);
    expect(sleeps).toEqual([3000]);
  });

  it('does not start a wait that would pass the deadline', async () => {
    const { opts, sleeps } = harness({ deadline: 1_000_000 + 2_000 });
    const err = new NetSuiteError(429, null, '', null, '5');
    const { fn, calls } = failingThen([err], 'ok');
    await expect(withRetry(fn, opts)).rejects.toBe(err);
    expect(calls).toEqual([1]);
    expect(sleeps).toEqual([]);
  });
});

describe('backoffMs', () => {
  it('grows exponentially up to the cap, with full jitter', () => {
    const { opts } = harness({ random: () => 0.999999 });
    expect([1, 2, 3, 4, 5, 6].map((a) => backoffMs(a, opts))).toEqual([199, 399, 799, 1599, 1999, 1999]);
    expect(backoffMs(3, harness({ random: () => 0 }).opts)).toBe(0);
  });

  it('reads Retry-After as an HTTP date', () => {
    const { opts } = harness({ now: () => Date.parse('2026-12-06T12:00:00Z') });
    expect(backoffMs(1, opts, 'Sun, 06 Dec 2026 12:00:04 GMT')).toBe(4000);
  });
});
