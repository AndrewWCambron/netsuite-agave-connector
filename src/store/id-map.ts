import { BatchWriteCommand, GetCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { ObjectType } from '../agave/ids.js';

export interface IdMapEntry {
  agaveId: string;
  accountId: string;
  objectType: ObjectType;
  netsuiteId: string;
  parentAgaveId?: string;
}

export interface IdMapStore {
  get(agaveId: string): Promise<IdMapEntry | null>;
  putMany(entries: IdMapEntry[]): Promise<void>;
}

const BATCH_SIZE = 25;
const MAX_BATCH_ATTEMPTS = 5;
/** IDs written by this Lambda instance; skipping them saves writes on repeated lists. */
const KNOWN_CAP = 50_000;

export function dynamoIdMapStore(
  doc: DynamoDBDocumentClient,
  table: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): IdMapStore {
  const known = new Set<string>();
  return {
    async get(agaveId) {
      const res = await doc.send(new GetCommand({ TableName: table, Key: { agaveId } }));
      return (res.Item as IdMapEntry | undefined) ?? null;
    },
    async putMany(entries) {
      const fresh = [...new Map(entries.filter((e) => !known.has(e.agaveId)).map((e) => [e.agaveId, e])).values()];
      for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
        const chunk = fresh.slice(i, i + BATCH_SIZE);
        let requests = chunk.map((e) => ({ PutRequest: { Item: e } }));
        for (let attempt = 1; requests.length > 0; attempt++) {
          if (attempt > MAX_BATCH_ATTEMPTS) throw new Error(`IdMap: ${requests.length} writes still unprocessed`);
          const res = await doc.send(new BatchWriteCommand({ RequestItems: { [table]: requests } }));
          requests = (res.UnprocessedItems?.[table] ?? []) as typeof requests;
          if (requests.length > 0) await sleep(50 * 2 ** attempt);
        }
        for (const e of chunk) {
          if (known.size >= KNOWN_CAP) known.clear();
          known.add(e.agaveId);
        }
      }
    },
  };
}

export function memoryIdMapStore(): IdMapStore & { size(): number } {
  const entries = new Map<string, IdMapEntry>();
  return {
    get: (agaveId) => Promise.resolve(entries.get(agaveId) ?? null),
    putMany: (list) => {
      for (const e of list) entries.set(e.agaveId, { ...e });
      return Promise.resolve();
    },
    size: () => entries.size,
  };
}
