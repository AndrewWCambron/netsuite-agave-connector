import { parseRawId, resolveId } from '../agave/ids.js';
import { filtersToWhere, orderByToSql, toLimitOffset } from '../agave/filters.js';
import type { DeletedRecord, ListQuery } from '../agave/schemas/common.js';
import type { RequestContext } from '../context.js';
import type { LineItemMapper, MapContext, Mapper, WritableMapper } from '../mappers/types.js';
import { stableJsonHash } from '../lib/hash.js';
import { isDuplicateRecord } from '../netsuite/errors.js';
import type { IdempotentResult } from '../store/idempotency.js';
import { deriveIdempotencyKey, externalIdFor, withIdempotency, type IdempotencyDeps } from './idempotency.js';
import { resolveReferences } from './references.js';
import { MAX_PER_PAGE } from '../agave/schemas/common.js';
import { ApiError } from '../middleware/errors.js';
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
export async function createResource<R, A, C>(
  mapper: WritableMapper<R, A, C>,
  ctx: RequestContext,
  deps: IdempotencyDeps,
  path: string,
  body: C,
): Promise<{ item: A; replayed: boolean }> {
  const refs = await resolveReferences(ctx, mapper.referencesOf(body, ctx.settings));
  mapper.validate?.(body, refs, ctx.settings);

  const key = deriveIdempotencyKey(ctx, 'POST', path, body);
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
