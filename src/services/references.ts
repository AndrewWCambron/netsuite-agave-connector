import { resolveId } from '../agave/ids.js';
import type { RequestContext } from '../context.js';
import type { ReferenceRequest, ResolvedRefs } from '../mappers/types.js';
import { ApiError } from '../middleware/errors.js';
import { condition, escapeLiteral } from '../netsuite/suiteql.js';

function missing(ref: ReferenceRequest): ApiError {
  return new ApiError(422, 'missing_reference', `${ref.field} "${ref.rawId}" not found`);
}

/**
 * Resolves every reference to a NetSuite ID and checks it exists, using the target mapper's own
 * query (so its scoping applies: subsidiary, Bank accounts only, the active cost code design, ...).
 * One SuiteQL query per target type. Throws 422 missing_reference naming the first missing field.
 */
export async function resolveReferences(ctx: RequestContext, refs: ReferenceRequest[]): Promise<ResolvedRefs> {
  const ids = await Promise.all(refs.map(async (ref) => {
    try {
      return await resolveId(ctx, ref.target.objectType, ref.rawId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) throw missing(ref);
      throw err;
    }
  }));

  const byTarget = new Map<ReferenceRequest['target'], Set<string>>();
  refs.forEach((ref, i) => {
    const set = byTarget.get(ref.target) ?? new Set<string>();
    set.add(ids[i] as string);
    byTarget.set(ref.target, set);
  });

  const found = new Map<ReferenceRequest['target'], Map<string, unknown>>();
  await Promise.all([...byTarget].map(async ([target, set]) => {
    const sourceId = target.filterFields.source_id;
    if (!sourceId) throw new Error(`${target.objectType} mapper has no source_id filter field`);
    const where = [condition(sourceId.column, 'IN', [...set].map((id) => escapeLiteral(Number(id))))];
    const sql = target.listQuery(where, [...target.defaultOrder], ctx.settings).build();
    const page = await ctx.netsuite.suiteql<{ id: string }>(sql, { limit: Math.max(set.size, 1), offset: 0 }, target.columns);
    found.set(target, new Map(page.items.map((row) => [String(row.id), row])));
  }));

  const resolved: ResolvedRefs = new Map();
  refs.forEach((ref, i) => {
    const id = ids[i] as string;
    const row = found.get(ref.target)?.get(id);
    if (row === undefined) throw missing(ref);
    resolved.set(ref.field, { netsuiteId: id, row });
  });
  return resolved;
}
