import type { RequestContext } from '../context.js';
import { sha256Hex, stableJsonHash } from '../lib/hash.js';
import { ApiError, fromNetSuiteError } from '../middleware/errors.js';
import { NetSuiteError } from '../netsuite/errors.js';
import type { IdempotencyStore, IdempotentResult } from '../store/idempotency.js';

export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
/** Longer than the Lambda timeout (28 s): a claim this old belongs to an attempt that died. */
export const STALE_CLAIM_MS = 60_000;
/** Idempotency-Key header values; they become part of NetSuite's externalId. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** The caller's Idempotency-Key, or a hash of account + method + path + body. */
export function deriveIdempotencyKey(ctx: RequestContext, method: string, path: string, body: unknown): string {
  if (ctx.idempotencyKey !== null) {
    if (!IDEMPOTENCY_KEY_PATTERN.test(ctx.idempotencyKey)) {
      throw new ApiError(400, 'invalid_request', 'Idempotency-Key must be 1-64 characters of A-Z, a-z, 0-9, . _ : -');
    }
    return ctx.idempotencyKey;
  }
  return `auto-${sha256Hex(`${ctx.account.accountId}\n${method}\n${path}\n${stableJsonHash(body)}`).slice(0, 40)}`;
}

/** NetSuite externalId for a create (CLAUDE.md rule 6). */
export function externalIdFor(key: string): string {
  return `agave-${key}`;
}

export interface IdempotencyDeps { store: IdempotencyStore; now: () => number; }

/**
 * Runs fn at most once per key with success (docs/architecture.md, write workflow).
 * - done, same request → the saved result
 * - same key, other request → 422 idempotency_conflict
 * - in progress → 409 request_in_progress
 * - failed or stale → fn runs again with takeover = true, so it must look for an earlier create first
 */
export async function withIdempotency(
  ctx: RequestContext,
  deps: IdempotencyDeps,
  key: string,
  requestHash: string,
  fn: (attempt: { takeover: boolean }) => Promise<IdempotentResult>,
): Promise<{ result: IdempotentResult; replayed: boolean }> {
  const pk = `${ctx.account.accountId}#${key}`;
  const now = deps.now();
  const claim = await deps.store.claim(pk, requestHash, { now, ttlSeconds: IDEMPOTENCY_TTL_SECONDS, staleBefore: now - STALE_CLAIM_MS });
  if (!claim.claimed) {
    const { existing } = claim;
    if (existing.requestHash !== requestHash) {
      throw new ApiError(422, 'idempotency_conflict', 'This Idempotency-Key was already used with a different request');
    }
    if (existing.status === 'done' && existing.result) return { result: existing.result, replayed: true };
    throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still running; retry later');
  }
  try {
    const result = await fn({ takeover: claim.takeover });
    await deps.store.complete(pk, result);
    return { result, replayed: false };
  } catch (err) {
    // Code and message only: never NetSuite record data.
    const api = err instanceof ApiError ? err : err instanceof NetSuiteError ? fromNetSuiteError(err) : null;
    const error = api ? { code: api.code, message: api.message } : { code: 'internal_error', message: 'Create failed' };
    await deps.store.fail(pk, error);
    throw err;
  }
}
