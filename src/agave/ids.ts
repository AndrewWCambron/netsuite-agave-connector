import { createHash } from 'node:crypto';
import { ApiError } from '../middleware/errors.js';
import type { IdMapEntry, IdMapStore } from '../store/id-map.js';

/** Fixed namespace for this connector's UUIDv5 IDs. Changing it changes every Agave ID. */
export const AGAVE_ID_NAMESPACE = '7c1d9a52-3e4b-4f6a-9b0c-5d2e8f1a6b37';

export type ObjectType = 'vendor' | 'project' | 'customer' | 'cost_code' | 'cost_type' | 'ledger_account'
  | 'bank_account' | 'item' | 'ap_invoice' | 'ap_invoice_line_item' | 'ap_payment' | 'ap_payment_line_item';

export type ParsedId = { kind: 'agave'; agaveId: string } | { kind: 'source'; netsuiteId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_ID = /^source_id:(\d{1,18})$/;

export function parseRawId(raw: string): ParsedId {
  if (UUID.test(raw)) return { kind: 'agave', agaveId: raw.toLowerCase() };
  const m = SOURCE_ID.exec(raw);
  if (m?.[1] !== undefined) return { kind: 'source', netsuiteId: m[1] };
  throw new ApiError(400, 'invalid_request', `"${raw.slice(0, 64)}" is not an Agave ID or source_id:<NetSuite internal ID>`);
}

/** RFC 4122 UUID version 5 (SHA-1, namespace + name). */
export function uuidv5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (ns.length !== 16) throw new Error('Namespace must be a UUID');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function toAgaveId(accountId: string, objectType: ObjectType, netsuiteId: string): string {
  return uuidv5(`${accountId}:${objectType}:${netsuiteId}`, AGAVE_ID_NAMESPACE);
}

export interface IdContext {
  /** Computes the Agave ID and queues the pair for IdMap. null in, null out. */
  agaveId(objectType: ObjectType, netsuiteId: string | null): string | null;
  /** Batch-writes queued pairs. Call before returning any computed ID. */
  flush(): Promise<void>;
  /** Reverse lookup for this account (queued pairs first, then IdMap). */
  lookup(agaveId: string): Promise<IdMapEntry | null>;
}

export function createIdContext(accountId: string, idMap: IdMapStore): IdContext {
  const queued = new Map<string, IdMapEntry>();
  return {
    agaveId(objectType, netsuiteId) {
      if (netsuiteId === null || netsuiteId === '') return null;
      const agaveId = toAgaveId(accountId, objectType, netsuiteId);
      if (!queued.has(agaveId)) queued.set(agaveId, { agaveId, accountId, objectType, netsuiteId });
      return agaveId;
    },
    async flush() {
      if (queued.size === 0) return;
      const entries = [...queued.values()];
      queued.clear();
      await idMap.putMany(entries);
    },
    async lookup(agaveId) {
      const entry = queued.get(agaveId) ?? (await idMap.get(agaveId));
      return entry && entry.accountId === accountId ? entry : null;
    },
  };
}

/** Raw path/filter ID → NetSuite internal ID. 404 when an Agave ID is unknown or belongs to another object type. */
export async function resolveId(ctx: { ids: IdContext }, objectType: ObjectType, raw: string): Promise<string> {
  const parsed = parseRawId(raw);
  if (parsed.kind === 'source') return parsed.netsuiteId;
  const entry = await ctx.ids.lookup(parsed.agaveId);
  if (!entry || entry.objectType !== objectType) {
    throw new ApiError(404, 'not_found', `No ${objectType} with id ${parsed.agaveId}`);
  }
  return entry.netsuiteId;
}
