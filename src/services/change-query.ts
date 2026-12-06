import { toAgaveId } from '../agave/ids.js';
import type { AgaveFilter, DeletedRecord } from '../agave/schemas/common.js';
import type { RequestContext } from '../context.js';
import { minusMinutes, zoneToUtc, isIsoDateTime } from '../lib/time.js';
import type { Mapper } from '../mappers/types.js';
import { DATETIME_FORMAT } from '../mappers/shared.js';
import { condition, escapeLiteral, SuiteQLBuilder, toDateLiteral } from '../netsuite/suiteql.js';
import type { NsDeletedRow } from '../netsuite/types.js';

export const CHANGE_FIELD = 'source_update_time';
/** Deleted records returned with one list call; more need a narrower since. */
export const MAX_DELETED = 1000;

/**
 * Changes can take a few minutes to show in SuiteQL, so source_update_time > / >= filters are
 * moved back by overlapMinutes (and > becomes >=). Callers may see a record twice; IDs are stable.
 */
export function applyOverlap(filters: AgaveFilter[], overlapMinutes: number): AgaveFilter[] {
  return filters.map((f) => {
    if (f.field !== CHANGE_FIELD || (f.operator !== '>' && f.operator !== '>=')) return f;
    if (typeof f.value !== 'string' || !isIsoDateTime(f.value)) return f;
    return { ...f, operator: '>=', value: minusMinutes(f.value, overlapMinutes) };
  });
}

/** The lower bound of a change query, after overlap, if the caller gave one. */
export function changeQuerySince(filters: AgaveFilter[]): string | null {
  const f = filters.find((x) => x.field === CHANGE_FIELD && (x.operator === '>=' || x.operator === '>'));
  return f && typeof f.value === 'string' && isIsoDateTime(f.value) ? f.value : null;
}

export async function listDeleted(
  ctx: RequestContext,
  mapper: Pick<Mapper<unknown, unknown>, 'objectType' | 'netsuiteRecordType'>,
  since: string | null,
): Promise<DeletedRecord[]> {
  const q = new SuiteQLBuilder()
    .select('d.id', 'd.recordtype', `TO_CHAR(d.deleteddate, ${DATETIME_FORMAT}) AS deleteddate`)
    .from('deletedrecord', 'd')
    .where(condition('d.recordtype', '=', escapeLiteral(mapper.netsuiteRecordType)))
    .orderBy({ column: 'd.deleteddate', dir: 'ASC' }, { column: 'd.id', dir: 'ASC' });
  if (since !== null) q.where(condition('d.deleteddate', '>=', toDateLiteral(since, ctx.settings.timeZone)));
  const page = await ctx.netsuite.suiteql<NsDeletedRow>(q.build(), { limit: MAX_DELETED, offset: 0 }, ['id', 'recordtype', 'deleteddate']);
  return page.items.map((row) => {
    // Deleted records are not written to IdMap: they can no longer be fetched by ID.
    const id = toAgaveId(ctx.account.accountId, mapper.objectType, row.id);
    return {
      id,
      source_id: row.id,
      source_create_time: null,
      source_update_time: row.deleteddate ? zoneToUtc(row.deleteddate, ctx.settings.timeZone) : null,
      status: 'Deleted' as const,
    };
  });
}
