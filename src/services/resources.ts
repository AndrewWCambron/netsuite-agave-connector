import { parseRawId, resolveId } from '../agave/ids.js';
import { filtersToWhere, orderByToSql, toLimitOffset } from '../agave/filters.js';
import type { DeletedRecord, ListQuery } from '../agave/schemas/common.js';
import type { RequestContext } from '../context.js';
import type { LineItemMapper, MapContext, Mapper, WritableMapper } from '../mappers/types.js';
import { stableJsonHash } from '../lib/hash.js';
import { isDuplicateRecord } from '../netsuite/errors.js';
import type { IdempotentResult } from '../store/idempotency.js';
import { deriveIdempotencyKey, externalIdFor, IDEMPOTENCY_KEY_PATTERN, withIdempotency, type IdempotencyDeps } from './idempotency.js';
import { resolveReferences } from './references.js';
import { MAX_PER_PAGE } from '../agave/schemas/common.js';
import { ApiError, toApiError } from '../middleware/errors.js';
import { MAX_BULK_RECORDS, type BulkItemResult, type BulkWriteBody, type BulkWriteResult } from '../agave/schemas/bulk.js';
import type { z } from 'zod';
import type { Logger } from '../lib/logger.js';
import { applyOverlap, changeQuerySince, listDeleted } from './change-query.js';

function mapContext(ctx: RequestContext): MapContext {
  return { ids: ctx.ids, settings: ctx.settings, includeSourceData: ctx.includeSourceData };
}

/**
 * One page of a resource. With include_deleted=true, records from NetSuite's deleted-records
 * table (since the change filter, if any) are appended to the last page.
 */
export async function listResource<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, query: ListQuery): Promise<Array<A | DeletedRecord>> {
  const filters = applyOverlap(query.filters, ctx.config.changeQueryOverlapMinutes);
  const where = await filtersToWhere(filters, mapper.filterFields, ctx.settings.timeZone, (type, raw) => resolveId(ctx, type, raw));
  const order = [...orderByToSql(query.order_by, mapper.filterFields), ...mapper.defaultOrder];
  const sql = mapper.listQuery(where, order, ctx.settings).build();

  const page = await ctx.netsuite.suiteql<R>(sql, toLimitOffset(query.page, query.per_page), mapper.columns);
  const mc = mapContext(ctx);
  const items: Array<A | DeletedRecord> = page.items.map((row) => mapper.toAgave(row, mc));
  await attachChildren(mapper, ctx, items as A[]);
  if (query.include_deleted && !page.hasMore) items.push(...(await listDeleted(ctx, mapper, changeQuerySince(filters))));

  await ctx.ids.flush();
  return items;
}

export async function showResource<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, rawId: string): Promise<A> {
  const netsuiteId = await resolveId(ctx, mapper.objectType, rawId);
  const row = await ctx.netsuite.suiteqlOne<R>(mapper.byIdQuery(netsuiteId, ctx.settings).build(), mapper.columns);
  if (row === null) throw new ApiError(404, 'not_found', `No ${mapper.objectType} with id ${rawId}`);
  const item = mapper.toAgave(row, mapContext(ctx));
  await attachChildren(mapper, ctx, [item]);
  await ctx.ids.flush();
  return item;
}

/** All rows of a query, 1000 at a time (bounded by the request deadline in the client). */
async function allRows<R>(ctx: RequestContext, sql: string, columns: readonly string[]): Promise<R[]> {
  const rows: R[] = [];
  for (let offset = 0; ; offset += MAX_PER_PAGE) {
    const page = await ctx.netsuite.suiteql<R>(sql, { limit: MAX_PER_PAGE, offset }, columns);
    rows.push(...page.items);
    if (!page.hasMore) return rows;
  }
}

/** Fills mapper.children (e.g. line_items) for a page of records with one lines query. */
async function attachChildren<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, items: A[]): Promise<void> {
  if (!mapper.children || items.length === 0) return;
  const { field, mapperFor } = mapper.children;
  const lm = mapperFor(ctx.settings);
  const parentIds = items.map((i) => (i as { source_id: string }).source_id);
  const sql = lm.linesQuery(parentIds, ctx.settings).orderBy(...lm.defaultOrder).build();
  const rows = await allRows<unknown>(ctx, sql, lm.columns);
  const byParent = new Map<string, unknown[]>(parentIds.map((id) => [id, []]));
  const mc = mapContext(ctx);
  for (const row of rows) byParent.get(lm.parentIdOf(row))?.push(lm.toAgave(row, mc));
  for (const item of items) (item as Record<string, unknown>)[field] = byParent.get((item as { source_id: string }).source_id) ?? [];
}

function lineMapperOf<R, A>(parent: Mapper<R, A>, ctx: RequestContext): LineItemMapper<unknown, unknown> {
  if (!parent.children) throw new Error(`${parent.objectType} has no line items`);
  return parent.children.mapperFor(ctx.settings);
}

async function assertParentExists<R, A>(parent: Mapper<R, A>, ctx: RequestContext, parentId: string, rawId: string): Promise<void> {
  const row = await ctx.netsuite.suiteqlOne<R>(parent.byIdQuery(parentId, ctx.settings).build(), parent.columns);
  if (row === null) throw new ApiError(404, 'not_found', `No ${parent.objectType} with id ${rawId}`);
}

/** GET /<parent>/:id/line-items: filters, order_by and paging apply to the parent's lines. */
export async function listLineItems<R, A>(parent: Mapper<R, A>, ctx: RequestContext, parentRawId: string, query: ListQuery): Promise<unknown[]> {
  const parentId = await resolveId(ctx, parent.objectType, parentRawId);
  const lm = lineMapperOf(parent, ctx);
  const where = await filtersToWhere(query.filters, lm.filterFields, ctx.settings.timeZone, (type, raw) => resolveId(ctx, type, raw));
  const order = [...orderByToSql(query.order_by, lm.filterFields), ...lm.defaultOrder];
  const sql = lm.linesQuery([parentId], ctx.settings).where(...where).orderBy(...order).build();
  const page = await ctx.netsuite.suiteql<unknown>(sql, toLimitOffset(query.page, query.per_page), lm.columns);
  if (page.items.length === 0 && query.page === 1) await assertParentExists(parent, ctx, parentId, parentRawId);
  const mc = mapContext(ctx);
  const items = page.items.map((row) => lm.toAgave(row, mc));
  await ctx.ids.flush();
  return items;
}

/**
 * GET /<parent>/:id/line-items/:lineId. lineId is the line's Agave ID or source_id:<line ID within
 * the parent>; an Agave ID of another parent's line is 404.
 */
export async function showLineItem<R, A>(parent: Mapper<R, A>, ctx: RequestContext, parentRawId: string, lineRawId: string): Promise<unknown> {
  const parentId = await resolveId(ctx, parent.objectType, parentRawId);
  const lm = lineMapperOf(parent, ctx);
  const parsed = parseRawId(lineRawId);
  let lineKey: string;
  if (parsed.kind === 'source') {
    lineKey = `${parentId}:${parsed.netsuiteId}`;
  } else {
    lineKey = await resolveId(ctx, lm.objectType, lineRawId);
    if (!lineKey.startsWith(`${parentId}:`)) throw new ApiError(404, 'not_found', `No ${lm.objectType} with id ${lineRawId}`);
  }
  const row = await ctx.netsuite.suiteqlOne<unknown>(lm.byIdQuery(lineKey, ctx.settings).build(), lm.columns);
  if (row === null) throw new ApiError(404, 'not_found', `No ${lm.objectType} with id ${lineRawId}`);
  const item = lm.toAgave(row, mapContext(ctx));
  await ctx.ids.flush();
  return item;
}

/**
 * Create (docs/architecture.md, write workflow): resolve references → validate → claim the
 * idempotency key → create with externalId agave-<key> → read back through REST. Nothing is
 * written to NetSuite until every reference exists and every rule passes.
 */
export async function createResource<R, A, C, U>(
  mapper: WritableMapper<R, A, C, U>,
  ctx: RequestContext,
  deps: IdempotencyDeps,
  path: string,
  body: C,
  /** Bulk creates pass a key per record; otherwise from the Idempotency-Key header or the body. */
  idempotencyKey?: string,
): Promise<{ item: A; replayed: boolean }> {
  const refs = await resolveReferences(ctx, mapper.referencesOf(body, ctx.settings));
  mapper.validate?.(body, refs, ctx.settings);

  const key = idempotencyKey ?? deriveIdempotencyKey(ctx, 'POST', path, body);
  const externalId = externalIdFor(key);
  const type = mapper.restRecordType;
  const done = (netsuiteId: string): IdempotentResult => ({ netsuiteId, agaveId: ctx.ids.agaveId(mapper.objectType, netsuiteId) as string });

  const { result, replayed } = await withIdempotency(ctx, deps, key, stableJsonHash({ path, body }), async ({ takeover }) => {
    // An earlier attempt may have created the record and died before marking the key done.
    if (takeover) {
      const found = await ctx.netsuite.findByExternalId(type, externalId);
      if (found) return done(found.id);
    }
    try {
      const { id } = await ctx.netsuite.createRecord(type, { ...mapper.toNetSuite(body, refs, ctx.settings), externalId });
      return done(id);
    } catch (err) {
      // A retried POST whose first try went through: NetSuite rejects the repeated externalId.
      if (isDuplicateRecord(err)) {
        const found = await ctx.netsuite.findByExternalId(type, externalId);
        if (found) return done(found.id);
      }
      throw err;
    }
  });

  const record = await ctx.netsuite.getRecord<Record<string, unknown>>(type, result.netsuiteId, { expandSubResources: true });
  const item = mapper.fromRecord(record, mapContext(ctx), body, refs);
  await ctx.ids.flush();
  return { item, replayed };
}

/**
 * Partial update (PUT): only the sent fields change. Reads the current REST record first
 * (for scope and sublist line IDs), PATCHes, and returns the record read back.
 * A PATCH with the same values is harmless to repeat, so updates skip the idempotency table.
 */
export async function updateResource<R, A, C, U>(mapper: WritableMapper<R, A, C, U>, ctx: RequestContext, rawId: string, body: U): Promise<A> {
  if (!mapper.toNetSuiteUpdate) throw new ApiError(405, 'method_not_allowed', `${mapper.objectType} records can't be updated`);
  const netsuiteId = await resolveId(ctx, mapper.objectType, rawId);
  const type = mapper.restRecordType;
  const current = await ctx.netsuite.getRecord<Record<string, unknown>>(type, netsuiteId, { expandSubResources: true });
  if (mapper.inScope && !mapper.inScope(current, ctx.settings)) throw new ApiError(404, 'not_found', `No ${mapper.objectType} with id ${rawId}`);

  const refs = await resolveReferences(ctx, mapper.referencesOf(body, ctx.settings));
  const patch = mapper.toNetSuiteUpdate(body, refs, ctx.settings, current);
  let record = current;
  if (Object.keys(patch).length > 0) {
    await ctx.netsuite.updateRecord(type, netsuiteId, patch);
    record = await ctx.netsuite.getRecord<Record<string, unknown>>(type, netsuiteId, { expandSubResources: true });
  }
  const item = mapper.fromRecord(record, mapContext(ctx), body, refs);
  await ctx.ids.flush();
  return item;
}

/** Records still waiting when less than this remains of the request budget are answered with `timeout`. */
export const BULK_START_MARGIN_MS = 5000;
const BULK_CONCURRENCY = 4;

export interface BulkSchemas<C, U> {
  create: z.ZodType<C>;
  /** An update item: the update fields plus `id`. */
  update: z.ZodType<U & { id: string }>;
}

/**
 * PATCH /<resource> with { creates, updates }. Every record gets its own result, in request
 * order; one bad record never fails the others. Each create has its own idempotency key
 * (`<Idempotency-Key>:c<index>`, or a hash of that record), so re-sending a bulk request
 * creates nothing twice.
 */
export async function bulkWriteResource<R, A, C, U>(
  mapper: WritableMapper<R, A, C, U>,
  ctx: RequestContext,
  deps: IdempotencyDeps & { logger: Logger },
  path: string,
  body: BulkWriteBody,
  schemas: BulkSchemas<C, U>,
): Promise<BulkWriteResult<A>> {
  if (body.creates.length + body.updates.length > MAX_BULK_RECORDS) {
    throw new ApiError(400, 'invalid_request', `At most ${MAX_BULK_RECORDS} records per request`);
  }
  if (ctx.idempotencyKey !== null && !IDEMPOTENCY_KEY_PATTERN.test(ctx.idempotencyKey)) {
    throw new ApiError(400, 'invalid_request', 'Idempotency-Key must be 1-64 characters of A-Z, a-z, 0-9, . _ : -');
  }
  const perRecordCtx: RequestContext = { ...ctx, idempotencyKey: null };

  const tasks: Array<{ kind: 'creates' | 'updates'; index: number; run: () => Promise<A> }> = [
    ...body.creates.map((raw, index) => ({
      kind: 'creates' as const, index,
      run: async () => {
        const record = schemas.create.parse(raw);
        const key = ctx.idempotencyKey !== null ? `${ctx.idempotencyKey}:c${index}` : deriveIdempotencyKey(perRecordCtx, 'POST', path, record);
        return (await createResource(mapper, ctx, deps, path, record, key)).item;
      },
    })),
    ...body.updates.map((raw, index) => ({
      kind: 'updates' as const, index,
      run: async () => {
        const { id, ...fields } = schemas.update.parse(raw);
        return updateResource(mapper, ctx, id, fields as unknown as U);
      },
    })),
  ];

  const result: BulkWriteResult<A> = { creates: [], updates: [] };
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const task = tasks[next++] as (typeof tasks)[number];
      let outcome: BulkItemResult<A>;
      if (ctx.deadline - deps.now() < BULK_START_MARGIN_MS) {
        outcome = { index: task.index, status: 'error', error: { code: 'timeout', message: 'Not attempted: the request ran out of time; send this record again' } };
      } else {
        try {
          outcome = { index: task.index, status: 'success', data: await task.run() };
        } catch (err) {
          const api = toApiError(err);
          if (api.status >= 500) {
            deps.logger.error('bulk_record_failed', { kind: task.kind, index: task.index, status: api.status, code: api.code, error: err instanceof Error ? err.name : 'unknown' });
          }
          outcome = { index: task.index, status: 'error', error: api.toBody().error };
        }
      }
      result[task.kind].push(outcome);
    }
  };
  await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, tasks.length) }, worker));
  result.creates.sort((a, b) => a.index - b.index);
  result.updates.sort((a, b) => a.index - b.index);
  return result;
}
