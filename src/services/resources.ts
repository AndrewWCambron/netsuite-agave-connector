import { resolveId } from '../agave/ids.js';
import { filtersToWhere, orderByToSql, toLimitOffset } from '../agave/filters.js';
import type { DeletedRecord, ListQuery } from '../agave/schemas/common.js';
import type { RequestContext } from '../context.js';
import type { MapContext, Mapper } from '../mappers/types.js';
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
  if (query.include_deleted && !page.hasMore) items.push(...(await listDeleted(ctx, mapper, changeQuerySince(filters))));

  await ctx.ids.flush();
  return items;
}

export async function showResource<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, rawId: string): Promise<A> {
  const netsuiteId = await resolveId(ctx, mapper.objectType, rawId);
  const row = await ctx.netsuite.suiteqlOne<R>(mapper.byIdQuery(netsuiteId, ctx.settings).build(), mapper.columns);
  if (row === null) throw new ApiError(404, 'not_found', `No ${mapper.objectType} with id ${rawId}`);
  const item = mapper.toAgave(row, mapContext(ctx));
  await ctx.ids.flush();
  return item;
}
