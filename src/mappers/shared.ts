import type { ObjectType } from '../agave/ids.js';
import type { AgaveAddress, BaseRecordFields } from '../agave/schemas/common.js';
import { zoneToUtc } from '../lib/time.js';
import { escapeLiteral, expr, type SqlExpr } from '../netsuite/suiteql.js';
import type { MapContext } from './types.js';

export function fromNsBool(v: string | null): boolean {
  return v === 'T';
}

export function statusFromInactive(isinactive: string | null): 'Active' | 'Inactive' {
  return isinactive === 'T' ? 'Inactive' : 'Active';
}

/** Agave status filter value → NetSuite isinactive. */
export function inactiveFromStatus(status: string | number | boolean | null): string | null {
  if (status === 'Active') return 'F';
  if (status === 'Inactive') return 'T';
  return null;
}

export function nullIfEmpty(v: string | null | undefined): string | null {
  return v === null || v === undefined || v.trim() === '' ? null : v;
}

export function addressFromRow(row: {
  addr1: string | null; addr2: string | null; city: string | null; state: string | null; zip: string | null; country: string | null;
}): AgaveAddress | null {
  const address: AgaveAddress = {
    street_1: nullIfEmpty(row.addr1),
    street_2: nullIfEmpty(row.addr2),
    city: nullIfEmpty(row.city),
    state: nullIfEmpty(row.state),
    postal_code: nullIfEmpty(row.zip),
    country: nullIfEmpty(row.country),
  };
  return Object.values(address).every((v) => v === null) ? null : address;
}

/** Account-zone 'YYYY-MM-DD HH:MM:SS' → UTC ISO, or null. */
export function toUtc(local: string | null, ctx: MapContext): string | null {
  return local === null || local === '' ? null : zoneToUtc(local, ctx.settings.timeZone);
}

export function baseFields(
  row: { id: string; datecreated: string | null; lastmodifieddate: string | null },
  objectType: ObjectType,
  ctx: MapContext,
  rawRow: unknown,
): BaseRecordFields {
  const id = ctx.ids.agaveId(objectType, row.id);
  if (id === null) throw new Error(`Row without id for ${objectType}`);
  return {
    id,
    source_id: row.id,
    source_create_time: toUtc(row.datecreated, ctx),
    source_update_time: toUtc(row.lastmodifieddate, ctx),
    ...(ctx.includeSourceData ? { source_data: rawRow as Record<string, unknown> } : {}),
  };
}

/** Write side (M7/M8): source_data keys are copied onto the NetSuite body after mapped fields. */
export function copySourceData(target: Record<string, unknown>, sourceData: Record<string, unknown> | undefined): Record<string, unknown> {
  return sourceData === undefined ? target : { ...target, ...sourceData };
}

/** TO_CHAR select expressions so dates arrive as ISO text in the account zone. */
export const DATETIME_FORMAT = "'YYYY-MM-DD HH24:MI:SS'";
export const DATE_FORMAT = "'YYYY-MM-DD'";
export function selectDateTime(column: string, alias: string): string {
  return `TO_CHAR(${column}, ${DATETIME_FORMAT}) AS ${alias}`;
}
export function selectDate(column: string, alias: string): string {
  return `TO_CHAR(${column}, ${DATE_FORMAT}) AS ${alias}`;
}

/** Address columns from entityaddress (alias a), joined on the entity's default billing address. */
export const ADDRESS_COLUMNS = ['a.addr1', 'a.addr2', 'a.city', 'a.state', 'a.zip', 'a.country'] as const;
export const ADDRESS_OUTPUT = ['addr1', 'addr2', 'city', 'state', 'zip', 'country'] as const;

/** Person entities have no companyname: name filters and sorting use first + last name. */
export function entityNameExpr(alias: string): SqlExpr {
  return expr(`NVL(${alias}.companyname, ${alias}.firstname || ${escapeLiteral(' ')} || ${alias}.lastname)`);
}

/** Agave ID of a referenced record (queued for IdMap), or null. */
export function refId(ctx: MapContext, objectType: ObjectType, netsuiteId: string | null): string | null {
  return ctx.ids.agaveId(objectType, nullIfEmpty(netsuiteId));
}

/** NetSuite number text → decimal string ("165" stays, ".5" → "0.5"), or null. */
export function decimalOrNull(v: string | null): string | null {
  const s = nullIfEmpty(v)?.trim() ?? null;
  if (s === null) return null;
  const fixed = s.replace(/^(-?)\./, '$10.');
  return /^-?\d+(\.\d+)?$/.test(fixed) ? fixed : null;
}

/** Bidirectional map of NetSuite codes ↔ readable names, for type fields and their filters. */
export function codeNames(names: Record<string, string>): {
  toName(code: string | null): string | null;
  /** Filter value: a readable name or a raw code → the code; unknown → null (400). */
  toCode(value: string | number | boolean | null): string | null;
} {
  const byName = new Map(Object.entries(names).map(([code, name]) => [name.toLowerCase(), code]));
  return {
    toName: (code) => (code === null ? null : (names[code] ?? code)),
    toCode: (value) => {
      if (typeof value !== 'string') return null;
      if (Object.hasOwn(names, value)) return value;
      return byName.get(value.toLowerCase()) ?? null;
    },
  };
}

/** REST datetimes are ISO with an offset; a bare 'YYYY-MM-DD HH:MM:SS' is account-zone time. */
export function restDateTime(v: unknown, ctx: MapContext): string | null {
  const s = typeof v === 'string' ? nullIfEmpty(v) : null;
  if (s === null) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 19)}Z`;
  }
  return toUtc(s.replace('T', ' ').slice(0, 19), ctx);
}

