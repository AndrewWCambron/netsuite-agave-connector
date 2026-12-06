import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

export interface VisibilityOptions {
  /** Rows written less than this many seconds ago are hidden from SuiteQL. */
  delaySeconds: () => number;
  now?: () => number;
}

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const PHYSICAL_PREFIX = 'ns_';
const HIDDEN_COLUMN = '_written_at';

/**
 * Opens (or creates) the mock database: applies the schema, registers NetSuite SQL
 * functions and (re)creates one view per ns_ table under NetSuite's table name.
 */
export function openDb(path = ':memory:', visibility: VisibilityOptions = { delaySeconds: () => 0 }): Database {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  registerNetSuiteFunctions(db);
  const now = visibility.now ?? Date.now;
  db.function('MOCK_VISIBLE_CUTOFF', () => now() - visibility.delaySeconds() * 1000);
  createViews(db);
  return db;
}

function createViews(db: Database): void {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '${PHYSICAL_PREFIX}%'`)
    .all() as Array<{ name: string }>;
  for (const { name } of tables) {
    const view = name.slice(PHYSICAL_PREFIX.length);
    const columns = (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>)
      .map((c) => c.name)
      .filter((c) => c !== HIDDEN_COLUMN);
    db.exec(`DROP VIEW IF EXISTS "${view}"`);
    db.exec(
      `CREATE VIEW "${view}" AS SELECT ${columns.map((c) => `"${c}"`).join(', ')} FROM ${name} WHERE ${HIDDEN_COLUMN} <= MOCK_VISIBLE_CUTOFF()`,
    );
  }
}

const TO_DATE_TOKENS: Record<string, string> = {
  YYYY: '(?<year>\\d{4})',
  MM: '(?<month>\\d{2})',
  DD: '(?<day>\\d{2})',
  HH24: '(?<hour>\\d{2})',
  MI: '(?<minute>\\d{2})',
  SS: '(?<second>\\d{2})',
};

/** Oracle TO_DATE for the formats the connector uses; returns 'YYYY-MM-DD HH:MM:SS'. */
export function toDate(text: string, format: string): string {
  const pattern = format.replace(/YYYY|HH24|MM|DD|MI|SS|[^A-Z0-9]/g, (tok) =>
    TO_DATE_TOKENS[tok] ?? tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  const m = new RegExp(`^${pattern}$`).exec(text);
  if (m?.groups?.year === undefined || m.groups.month === undefined || m.groups.day === undefined) {
    throw new Error(`TO_DATE: '${text}' does not match format '${format}'`);
  }
  const g = m.groups;
  // Date-only formats give date-only text, so they compare equal to stored date columns.
  if (g.hour === undefined) return `${g.year}-${g.month}-${g.day}`;
  return `${g.year}-${g.month}-${g.day} ${g.hour}:${g.minute ?? '00'}:${g.second ?? '00'}`;
}

/** Oracle TO_CHAR for stored ISO text and the formats the connector selects. */
export function toChar(value: string, format: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(value);
  if (!m) throw new Error(`TO_CHAR: '${value}' is not a stored date`);
  const parts: Record<string, string> = {
    YYYY: m[1] ?? '', MM: m[2] ?? '', DD: m[3] ?? '', HH24: m[4] ?? '00', MI: m[5] ?? '00', SS: m[6] ?? '00',
  };
  return format.replace(/YYYY|HH24|MM|DD|MI|SS/g, (tok) => parts[tok] ?? tok);
}

type SqlValue = string | number | bigint | null | Uint8Array;

export function registerNetSuiteFunctions(db: Database): void {
  db.function('TO_DATE', { deterministic: true }, (text: SqlValue, format: SqlValue) =>
    text === null ? null : toDate(String(text), String(format)),
  );
  db.function('TO_CHAR', { deterministic: true }, (value: SqlValue, format: SqlValue) =>
    value === null ? null : toChar(String(value), String(format)),
  );
  db.function('NVL', { deterministic: true }, (a: SqlValue, b: SqlValue) => a ?? b);
  // SQLite cannot call a dotted function name; suiteql.ts rewrites BUILTIN.DF( to BUILTIN_DF(.
  db.function('BUILTIN_DF', { deterministic: true }, (x: SqlValue) => x);
}

/** SuiteQL identifiers that are reserved words in SQLite and must be quoted. */
const SQLITE_RESERVED = /\btransaction\b/gi;

function translateOutsideLiterals(sql: string, fn: (code: string) => string): string {
  // Split into code, '...' string literals and "..." quoted identifiers (doubled quotes escape).
  return sql
    .split(/('(?:[^']|'')*'|"(?:[^"]|"")*")/)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join('');
}

/** Translates SuiteQL syntax SQLite can't parse; string literals and quoted identifiers are left untouched. */
export function toSqlite(suiteql: string): string {
  return translateOutsideLiterals(suiteql, (code) =>
    code.replace(/\bBUILTIN\.DF\s*\(/gi, 'BUILTIN_DF(').replace(SQLITE_RESERVED, (w) => `"${w}"`),
  );
}
