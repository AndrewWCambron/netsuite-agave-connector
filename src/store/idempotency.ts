import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, PutCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { ErrorBody } from '../agave/schemas/errors.js';

/**
 * Idempotency records hold only IDs, a request hash and status (CLAUDE.md rule 1).
 * pk = `${accountId}#${key}`. TTL attribute: expiresAt (epoch seconds).
 */
export type IdempotencyStatus = 'in_progress' | 'done' | 'failed';
export interface IdempotentResult { agaveId: string; netsuiteId: string; }
export interface IdempotencyRecord {
  pk: string;
  status: IdempotencyStatus;
  requestHash: string;
  /** Epoch ms when the current attempt claimed the key. */
  claimedAt: number;
  result?: IdempotentResult;
  error?: ErrorBody['error'];
  expiresAt: number;
}

export type ClaimResult =
  /** takeover: an earlier attempt failed or went stale, so NetSuite may already hold the record. */
  | { claimed: true; takeover: boolean }
  | { claimed: false; existing: IdempotencyRecord };

export interface IdempotencyStore {
  /**
   * Claims pk when it is free, expired, or held by the same request (same hash) that failed or
   * has been in progress since before staleBefore.
   */
  claim(pk: string, requestHash: string, opts: { now: number; ttlSeconds: number; staleBefore: number }): Promise<ClaimResult>;
  complete(pk: string, result: IdempotentResult): Promise<void>;
  fail(pk: string, error: ErrorBody['error']): Promise<void>;
}

function reclaimable(r: IdempotencyRecord, requestHash: string, now: number, staleBefore: number): boolean {
  if (r.expiresAt * 1000 <= now) return true;
  if (r.requestHash !== requestHash) return false;
  return r.status === 'failed' || (r.status === 'in_progress' && r.claimedAt < staleBefore);
}

export function memoryIdempotencyStore(): IdempotencyStore & { records: Map<string, IdempotencyRecord> } {
  const records = new Map<string, IdempotencyRecord>();
  return {
    records,
    claim(pk, requestHash, { now, ttlSeconds, staleBefore }) {
      const existing = records.get(pk);
      if (existing && !reclaimable(existing, requestHash, now, staleBefore)) return Promise.resolve({ claimed: false, existing: { ...existing } });
      const takeover = existing !== undefined && existing.expiresAt * 1000 > now;
      records.set(pk, { pk, status: 'in_progress', requestHash, claimedAt: now, expiresAt: Math.floor(now / 1000) + ttlSeconds });
      return Promise.resolve({ claimed: true, takeover });
    },
    complete(pk, result) {
      const r = records.get(pk);
      if (r) records.set(pk, { ...r, status: 'done', result });
      return Promise.resolve();
    },
    fail(pk, error) {
      const r = records.get(pk);
      if (r) records.set(pk, { ...r, status: 'failed', error });
      return Promise.resolve();
    },
  };
}

export function dynamoIdempotencyStore(doc: DynamoDBDocumentClient, table: string): IdempotencyStore {
  return {
    async claim(pk, requestHash, { now, ttlSeconds, staleBefore }) {
      try {
        const res = await doc.send(new PutCommand({
          TableName: table,
          Item: { pk, status: 'in_progress', requestHash, claimedAt: now, expiresAt: Math.floor(now / 1000) + ttlSeconds },
          ConditionExpression:
            'attribute_not_exists(pk) OR expiresAt <= :nowSec OR (requestHash = :hash AND (#status = :failed OR (#status = :inProgress AND claimedAt < :staleBefore)))',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':nowSec': Math.floor(now / 1000), ':hash': requestHash, ':failed': 'failed', ':inProgress': 'in_progress', ':staleBefore': staleBefore,
          },
          ReturnValues: 'ALL_OLD',
        }));
        const old = res.Attributes as IdempotencyRecord | undefined;
        return { claimed: true, takeover: old !== undefined && old.expiresAt * 1000 > now };
      } catch (err) {
        if (!(err instanceof ConditionalCheckFailedException)) throw err;
        const got = await doc.send(new GetCommand({ TableName: table, Key: { pk }, ConsistentRead: true }));
        // Deleted by TTL between the two calls: claim again.
        if (!got.Item) return this.claim(pk, requestHash, { now, ttlSeconds, staleBefore });
        return { claimed: false, existing: got.Item as IdempotencyRecord };
      }
    },
    async complete(pk, result) {
      await doc.send(new UpdateCommand({
        TableName: table, Key: { pk },
        UpdateExpression: 'SET #status = :done, #result = :result',
        ExpressionAttributeNames: { '#status': 'status', '#result': 'result' },
        ExpressionAttributeValues: { ':done': 'done', ':result': result },
      }));
    },
    async fail(pk, error) {
      await doc.send(new UpdateCommand({
        TableName: table, Key: { pk },
        UpdateExpression: 'SET #status = :failed, #error = :error',
        ExpressionAttributeNames: { '#status': 'status', '#error': 'error' },
        ExpressionAttributeValues: { ':failed': 'failed', ':error': error },
      }));
    },
  };
}
