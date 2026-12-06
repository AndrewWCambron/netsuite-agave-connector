import { utcToZone } from '../lib/time.js';

/**
 * The only producer of SuiteQL text (rule 2 in CLAUDE.md). The SuiteQL endpoint takes no
 * bind parameters, so every value goes through escapeLiteral/toDateLiteral and every
 * WHERE clause through condition(). Column names in conditions and ORDER BY must be
 * plain identifiers; select/from/join text comes from mapper code, never from callers.
 */

declare const literalBrand: unique symbol;
export type SqlLiteral = string & { readonly [literalBrand]: 'SqlLiteral' };

const exprBrand = Symbol('SqlExpr');
/** A column expression written in mapper code (e.g. NVL(a, b)); never built from caller input. */
export interface SqlExpr {
  readonly text: string;
  readonly [exprBrand]: true;
}

/** Marks trusted mapper code as a column expression usable in conditions and ORDER BY. */
export function expr(text: string): SqlExpr {
  assertFragment(text);
  return { text, [exprBrand]: true };
}

/** A plain identifier, or an expression from expr(). */
export type SqlColumn = string | SqlExpr;

function columnText(column: SqlColumn): string {
  if (typeof column === 'string') {
    assertIdentifier(column);
    return column;
  }
  if (column[exprBrand] !== true) throw new Error('Column expressions must come from expr()');
  return column.text;
}

const conditionBrand = Symbol('SuiteQLCondition');
export interface SuiteQLCondition {
  readonly sql: string;
  readonly [conditionBrand]: true;
}

export type SqlOperator = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'IN' | 'NOT IN' | 'LIKE';
export interface SuiteQLOrder { column: SqlColumn; dir: 'ASC' | 'DESC'; }

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const OPERATORS: ReadonlySet<string> = new Set<SqlOperator>(['=', '!=', '>', '>=', '<', '<=', 'IN', 'NOT IN', 'LIKE']);

function assertIdentifier(column: string): void {
  if (!IDENTIFIER.test(column)) throw new Error(`Invalid SuiteQL identifier: ${JSON.stringify(column)}`);
}

/** Rejects statement separators and comments in trusted fragments (select, from, join). */
function assertFragment(text: string): void {
  if (/;|--|\/\*|\*\//.test(text)) throw new Error(`Unsafe SuiteQL fragment: ${JSON.stringify(text)}`);
}

function makeCondition(sql: string): SuiteQLCondition {
  return { sql, [conditionBrand]: true };
}

export function escapeLiteral(value: string | number | boolean | null): SqlLiteral {
  if (value === null) return 'NULL' as SqlLiteral;
  if (typeof value === 'boolean') return (value ? "'T'" : "'F'") as SqlLiteral;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('SuiteQL numbers must be finite');
    // Avoid exponent notation, which SuiteQL would read differently.
    const text = Number.isInteger(value) ? BigInt(value).toString() : String(value);
    if (/e/i.test(text)) throw new Error(`Number cannot be written as a SuiteQL literal: ${text}`);
    return text as SqlLiteral;
  }
  // eslint-disable-next-line no-control-regex
  if (/\u0000/.test(value)) throw new Error('SuiteQL strings cannot contain NUL characters');
  return `'${value.replace(/'/g, "''")}'` as SqlLiteral;
}

const SUITEQL_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS';

/** UTC ISO instant → TO_DATE literal in the account's time zone. */
export function toDateLiteral(isoUtc: string, timeZone: string): SqlLiteral {
  return `TO_DATE('${utcToZone(isoUtc, timeZone)}', '${SUITEQL_DATE_FORMAT}')` as SqlLiteral;
}

/** 'YYYY-MM-DD' → TO_DATE literal, for date-only columns (no time zone shift). */
export function toDateOnlyLiteral(date: string): SqlLiteral {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new RangeError(`Not a YYYY-MM-DD date: ${date}`);
  }
  return `TO_DATE('${date}', 'YYYY-MM-DD')` as SqlLiteral;
}

export function condition(columnIn: SqlColumn, op: SqlOperator, value: SqlLiteral | SqlLiteral[]): SuiteQLCondition {
  const column = columnText(columnIn);
  if (!OPERATORS.has(op)) throw new Error(`Invalid SuiteQL operator: ${String(op)}`);
  if (op === 'IN' || op === 'NOT IN') {
    if (!Array.isArray(value) || value.length === 0) throw new Error(`${op} needs a non-empty list`);
    return makeCondition(`${column} ${op} (${value.join(', ')})`);
  }
  if (Array.isArray(value)) throw new Error(`${op} takes a single value`);
  return makeCondition(`${column} ${op} ${value}`);
}

export function isNull(columnIn: SqlColumn, negate = false): SuiteQLCondition {
  const column = columnText(columnIn);
  return makeCondition(`${column} IS ${negate ? 'NOT ' : ''}NULL`);
}

export function and(...conds: SuiteQLCondition[]): SuiteQLCondition {
  if (conds.length === 0) throw new Error('and() needs at least one condition');
  return makeCondition(conds.length === 1 ? (conds[0] as SuiteQLCondition).sql : `(${conds.map((c) => c.sql).join(' AND ')})`);
}

export function or(...conds: SuiteQLCondition[]): SuiteQLCondition {
  if (conds.length === 0) throw new Error('or() needs at least one condition');
  return makeCondition(conds.length === 1 ? (conds[0] as SuiteQLCondition).sql : `(${conds.map((c) => c.sql).join(' OR ')})`);
}

export class SuiteQLBuilder {
  private columns: string[] = [];
  private table: string | null = null;
  private joins: string[] = [];
  private conditions: SuiteQLCondition[] = [];
  private orders: SuiteQLOrder[] = [];

  select(...columns: string[]): this {
    columns.forEach(assertFragment);
    this.columns.push(...columns);
    return this;
  }

  from(table: string, alias?: string): this {
    assertIdentifier(table);
    if (alias !== undefined) assertIdentifier(alias);
    this.table = alias === undefined ? table : `${table} ${alias}`;
    return this;
  }

  leftJoin(table: string, alias: string, on: string): this {
    assertIdentifier(table);
    assertIdentifier(alias);
    assertFragment(on);
    if (on.includes("'")) throw new Error('Join conditions cannot contain literals; use where()');
    this.joins.push(`LEFT JOIN ${table} ${alias} ON ${on}`);
    return this;
  }

  where(...conds: SuiteQLCondition[]): this {
    for (const c of conds) {
      if (c[conditionBrand] !== true) throw new Error('where() only accepts conditions built by condition()/isNull()/and()/or()');
    }
    this.conditions.push(...conds);
    return this;
  }

  orderBy(...orders: SuiteQLOrder[]): this {
    for (const o of orders) {
      columnText(o.column);
      if (o.dir !== 'ASC' && o.dir !== 'DESC') throw new Error(`Invalid sort direction: ${String(o.dir)}`);
    }
    this.orders.push(...orders);
    return this;
  }

  build(): string {
    if (this.columns.length === 0) throw new Error('SuiteQLBuilder: select() is required');
    if (this.table === null) throw new Error('SuiteQLBuilder: from() is required');
    const parts = [`SELECT ${this.columns.join(', ')}`, `FROM ${this.table}`, ...this.joins];
    if (this.conditions.length > 0) parts.push(`WHERE ${this.conditions.map((c) => c.sql).join(' AND ')}`);
    if (this.orders.length > 0) parts.push(`ORDER BY ${this.orders.map((o) => `${columnText(o.column)} ${o.dir}`).join(', ')}`);
    return parts.join(' ');
  }
}
