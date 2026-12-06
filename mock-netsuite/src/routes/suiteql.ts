import type { Hono } from 'hono';
import type { Database } from '../db.js';
import { toSqlite } from '../db.js';
import { nsError } from '../errors.js';

export const SUITEQL_PATH = '/services/rest/query/v1/suiteql';
export const MAX_LIMIT = 1000;
export const MAX_ROWS = 100_000;

type Row = Record<string, unknown>;

function toNsValue(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
  return String(v);
}

/** NetSuite returns every value as a string, omits null columns, lowercases names, and adds `links: []`. */
function toNsItem(row: Row): Record<string, unknown> {
  const item: Record<string, unknown> = { links: [] };
  for (const [k, v] of Object.entries(row)) {
    const value = toNsValue(v);
    if (value !== undefined) item[k.toLowerCase()] = value;
  }
  return item;
}

function parseIntParam(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function isSelect(q: string): boolean {
  return /^\s*(select|with)\b/i.test(q);
}

export function registerSuiteQLRoute(app: Hono, db: Database): void {
  app.post(SUITEQL_PATH, async (c) => {
    if (c.req.header('Prefer')?.toLowerCase().split(/\s*,\s*/).includes('transient') !== true) {
      return nsError(c, 400, 'INVALID_HEADER', "The request header 'Prefer: transient' is required for SuiteQL queries.");
    }

    const limit = parseIntParam(c.req.query('limit'), MAX_LIMIT);
    const offset = parseIntParam(c.req.query('offset'), 0);
    if (limit === null || limit < 1 || limit > MAX_LIMIT) {
      return nsError(c, 400, 'INVALID_PARAMETER', `Invalid value for the limit parameter. Use a number between 1 and ${MAX_LIMIT}.`, 'limit');
    }
    if (offset === null) {
      return nsError(c, 400, 'INVALID_PARAMETER', 'Invalid value for the offset parameter.', 'offset');
    }
    if (offset + limit > MAX_ROWS) {
      return nsError(c, 400, 'INVALID_PARAMETER', `A query can return at most ${MAX_ROWS} results. Narrow the query.`, 'offset');
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return nsError(c, 400, 'INVALID_CONTENT', 'The request body is not valid JSON.');
    }
    const q = (body as { q?: unknown } | null)?.q;
    if (typeof q !== 'string' || q.trim() === '') {
      return nsError(c, 400, 'INVALID_PARAMETER', "The request body must contain a SuiteQL query in the 'q' field.", 'q');
    }
    if (!isSelect(q)) {
      return nsError(c, 400, 'INVALID_PARAMETER', 'Invalid search query. Only SELECT statements are supported.', 'q');
    }

    let items: Row[];
    let totalResults: number;
    try {
      const sql = toSqlite(q).trim().replace(/;\s*$/, '');
      const count = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get() as { n: number };
      totalResults = Math.min(Number(count.n), MAX_ROWS);
      items = db.prepare(`SELECT * FROM (${sql}) LIMIT ? OFFSET ?`).all(limit, offset) as Row[];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return nsError(c, 400, 'INVALID_PARAMETER',
        `Invalid search query. Detailed unprocessed description follows. Search error occurred: ${message}`, 'q');
    }

    const hasMore = offset + items.length < totalResults;
    const base = new URL(c.req.url);
    const link = (rel: string, off: number): { rel: string; href: string } => {
      const u = new URL(base.toString());
      u.searchParams.set('limit', String(limit));
      u.searchParams.set('offset', String(off));
      return { rel, href: u.toString() };
    };
    const lastOffset = totalResults === 0 ? 0 : Math.floor((totalResults - 1) / limit) * limit;
    const links = [
      ...(offset > 0 ? [link('previous', Math.max(0, offset - limit))] : []),
      link('first', 0),
      ...(hasMore ? [link('next', offset + limit)] : []),
      link('last', lastOffset),
      link('self', offset),
    ];

    return c.json({ links, count: items.length, hasMore, items: items.map(toNsItem), offset, totalResults });
  });
}
