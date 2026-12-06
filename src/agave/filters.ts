import { ZodError } from 'zod';
import { ApiError } from '../middleware/errors.js';
import type { FilterFieldMap } from '../mappers/types.js';
import {
  condition, escapeLiteral, toDateLiteral, toDateOnlyLiteral, type SqlLiteral, type SqlOperator, type SuiteQLCondition, type SuiteQLOrder,
} from '../netsuite/suiteql.js';
import { isIsoDateTime } from '../lib/time.js';
import type { ObjectType } from './ids.js';
import { ListQuerySchema, MAX_PER_PAGE, type AgaveFilter, type ListQuery, type OrderBy } from './schemas/common.js';

/** NetSuite returns at most this many rows for one query. */
export const MAX_RESULT_WINDOW = 100_000;

const RESERVED_PARAMS = new Set(['page', 'per_page', 'filters', 'filters[]', 'order_by', 'order_by[]', 'include_deleted']);

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw invalid(`${what} is not valid JSON`);
  }
}

function single(values: string[] | undefined, name: string): string | undefined {
  if (values === undefined || values.length === 0) return undefined;
  if (values.length > 1) throw invalid(`Query parameter "${name}" was given more than once`);
  return values[0];
}

/**
 * Builds a ListQuery from the query string and an optional GET body, as Agave callers send it:
 * filters/order_by in the body or as ?filters[]=<json>, page/per_page in the query, and plain
 * ?field=value parameters as "=" filters.
 */
export function parseListQuery(query: Record<string, string[]>, body: unknown): ListQuery {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b !== 'object' || Array.isArray(b)) throw invalid('Request body must be a JSON object');

  const filters: unknown[] = [];
  if (b.filters !== undefined) {
    if (!Array.isArray(b.filters)) throw invalid('"filters" must be a list');
    filters.push(...(b.filters as unknown[]));
  }
  for (const key of ['filters[]', 'filters']) {
    for (const raw of query[key] ?? []) {
      const parsed = parseJson(raw, `Query parameter ${key}`);
      filters.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    }
  }
  for (const [key, values] of Object.entries(query)) {
    if (RESERVED_PARAMS.has(key)) continue;
    for (const value of values) filters.push({ field: key, operator: '=', value });
  }

  const orderBy: unknown[] = [];
  if (b.order_by !== undefined) {
    if (!Array.isArray(b.order_by)) throw invalid('"order_by" must be a list');
    orderBy.push(...(b.order_by as unknown[]));
  }
  for (const key of ['order_by[]', 'order_by']) {
    for (const raw of query[key] ?? []) {
      const parsed = parseJson(raw, `Query parameter ${key}`);
      orderBy.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    }
  }

  const includeDeleted = single(query.include_deleted, 'include_deleted') ?? (b.include_deleted === true ? 'true' : undefined);
  try {
    const parsed = ListQuerySchema.parse({
      page: single(query.page, 'page') ?? b.page,
      per_page: single(query.per_page, 'per_page') ?? b.per_page,
      filters,
      order_by: orderBy,
      include_deleted: includeDeleted === 'true',
    });
    const { offset, limit } = toLimitOffset(parsed.page, parsed.per_page);
    if (offset + limit > MAX_RESULT_WINDOW) {
      throw invalid(`page * per_page cannot exceed ${MAX_RESULT_WINDOW}; narrow the query with filters`);
    }
    return parsed;
  } catch (err) {
    if (err instanceof ZodError) throw invalid(`Invalid list parameters: ${err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    throw err;
  }
}

const OPERATOR_SQL: Record<AgaveFilter['operator'], SqlOperator> = {
  '=': '=', '!=': '!=', '>': '>', '>=': '>=', '<': '<', '<=': '<=', in: 'IN', like: 'LIKE',
};

export type IdResolver = (objectType: ObjectType, raw: string) => Promise<string>;

async function toLiteral(
  fieldName: string,
  raw: string | number | boolean | null,
  def: FilterFieldMap[string],
  tz: string,
  resolve: IdResolver,
): Promise<SqlLiteral> {
  const value = def.toNetSuite ? def.toNetSuite(raw) : raw;
  if (value === null) throw invalid(`Filter "${fieldName}" cannot compare with null`);
  switch (def.type) {
    case 'string':
      return escapeLiteral(String(value));
    case 'number': {
      const n = typeof value === 'number' ? value : Number(value);
      if (typeof value === 'boolean' || !Number.isFinite(n) || String(value).trim() === '') throw invalid(`Filter "${fieldName}" needs a number`);
      return escapeLiteral(n);
    }
    case 'boolean':
      if (typeof value === 'boolean') return escapeLiteral(value);
      if (value === 'true' || value === 'false') return escapeLiteral(value === 'true');
      if (value === 'T' || value === 'F') return escapeLiteral(value === 'T');
      throw invalid(`Filter "${fieldName}" needs true or false`);
    case 'date': {
      const s = String(value);
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return toDateOnlyLiteral(s);
      if (isIsoDateTime(s)) return toDateOnlyLiteral(s.slice(0, 10));
      throw invalid(`Filter "${fieldName}" needs a YYYY-MM-DD date`);
    }
    case 'datetime': {
      const s = String(value);
      if (!isIsoDateTime(s)) throw invalid(`Filter "${fieldName}" needs an ISO 8601 date-time`);
      return toDateLiteral(s, tz);
    }
    case 'id': {
      if (def.objectType === undefined) throw new Error(`Filter field ${fieldName} of type id needs objectType`);
      const nsId = await resolve(def.objectType, String(value));
      return escapeLiteral(Number(nsId));
    }
  }
}

export async function filtersToWhere(
  filters: AgaveFilter[],
  fields: FilterFieldMap,
  tz: string,
  resolve: IdResolver,
): Promise<SuiteQLCondition[]> {
  const out: SuiteQLCondition[] = [];
  for (const f of filters) {
    const def = Object.hasOwn(fields, f.field) ? fields[f.field] : undefined;
    if (!def) {
      const allowed = Object.keys(fields).sort().join(', ');
      throw invalid(`Unknown filter field "${f.field.slice(0, 64)}". Filterable fields: ${allowed}`);
    }
    if (f.operator === 'like' && def.type !== 'string') throw invalid(`Operator "like" only works on text fields, not "${f.field}"`);
    const op = OPERATOR_SQL[f.operator];
    if (Array.isArray(f.value)) {
      const literals = await Promise.all(f.value.map((v) => toLiteral(f.field, v, def, tz, resolve)));
      out.push(condition(def.column, op, literals));
    } else {
      out.push(condition(def.column, op, await toLiteral(f.field, f.value, def, tz, resolve)));
    }
  }
  return out;
}

export function orderByToSql(orderBy: OrderBy[], fields: FilterFieldMap): SuiteQLOrder[] {
  return orderBy.map((o) => {
    const def = Object.hasOwn(fields, o.field) ? fields[o.field] : undefined;
    if (!def || def.sortable === false) throw invalid(`Cannot order by "${o.field.slice(0, 64)}"`);
    return { column: def.column, dir: o.dir };
  });
}

export function toLimitOffset(page: number, perPage: number): { limit: number; offset: number } {
  if (!Number.isInteger(page) || page < 1) throw invalid('page must be a positive integer');
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE) throw invalid(`per_page must be 1..${MAX_PER_PAGE}`);
  return { limit: perPage, offset: (page - 1) * perPage };
}
