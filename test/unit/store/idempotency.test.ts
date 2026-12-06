import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, PutCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { dynamoIdempotencyStore, type IdempotencyRecord } from '../../../src/store/idempotency.js';

function fakeDoc(handle: (cmd: unknown) => unknown) {
  const sent: unknown[] = [];
  const doc = { send: (cmd: unknown) => { sent.push(cmd); return Promise.resolve().then(() => handle(cmd)); } } as unknown as DynamoDBDocumentClient;
  return { doc, sent };
}
const opts = { now: 1_800_000_000_000, ttlSeconds: 86400, staleBefore: 1_800_000_000_000 - 60_000 };

describe('dynamoIdempotencyStore', () => {
  it('claims with a conditional put and reports takeovers', async () => {
    const { doc, sent } = fakeDoc(() => ({ Attributes: { status: 'failed', expiresAt: opts.now / 1000 + 10 } }));
    const store = dynamoIdempotencyStore(doc, 'T');
    expect(await store.claim('a#k', 'h', opts)).toEqual({ claimed: true, takeover: true });
    const put = sent[0] as PutCommand;
    expect(put).toBeInstanceOf(PutCommand);
    expect(put.input).toMatchObject({
      TableName: 'T', ReturnValues: 'ALL_OLD',
      Item: { pk: 'a#k', status: 'in_progress', requestHash: 'h', claimedAt: opts.now, expiresAt: opts.now / 1000 + 86400 },
    });
    expect(put.input.ConditionExpression).toContain('attribute_not_exists(pk)');
    expect(put.input.ConditionExpression).toContain('claimedAt < :staleBefore');
  });

  it('reads the existing record when the condition fails', async () => {
    const existing: IdempotencyRecord = { pk: 'a#k', status: 'done', requestHash: 'h', claimedAt: 1, expiresAt: opts.now / 1000 + 10, result: { agaveId: 'x', netsuiteId: '1' } };
    const { doc, sent } = fakeDoc((cmd) => {
      if (cmd instanceof PutCommand) throw new ConditionalCheckFailedException({ message: 'failed', $metadata: {} });
      return { Item: existing };
    });
    expect(await dynamoIdempotencyStore(doc, 'T').claim('a#k', 'h', opts)).toEqual({ claimed: false, existing });
    expect(sent[1]).toBeInstanceOf(GetCommand);
    expect((sent[1] as GetCommand).input).toMatchObject({ ConsistentRead: true, Key: { pk: 'a#k' } });
  });

  it('marks done and failed with updates that hold only IDs and error codes', async () => {
    const { doc, sent } = fakeDoc(() => ({}));
    const store = dynamoIdempotencyStore(doc, 'T');
    await store.complete('a#k', { agaveId: 'x', netsuiteId: '1' });
    await store.fail('a#k', { code: 'netsuite_rejected', message: 'NetSuite rejected the request' });
    expect(sent.every((c) => c instanceof UpdateCommand)).toBe(true);
    expect((sent[0] as UpdateCommand).input.ExpressionAttributeValues).toEqual({ ':done': 'done', ':result': { agaveId: 'x', netsuiteId: '1' } });
  });
});
