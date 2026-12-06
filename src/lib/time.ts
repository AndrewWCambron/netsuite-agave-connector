/** Time zone helpers. Agave speaks UTC ISO; NetSuite queries use the account's zone. M4 adds the rest of this module. */

const ISO_UTC = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?)?(Z|[+-]\d{2}:\d{2})?$/;

function parseIso(iso: string): Date {
  if (!ISO_UTC.test(iso)) throw new RangeError(`Not an ISO 8601 date-time: ${iso}`);
  // Date-only and zone-less strings are read as UTC.
  const withZone = /T/.test(iso) ? (/(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`) : `${iso}T00:00:00Z`;
  const d = new Date(withZone);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid date: ${iso}`);
  return d;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** '2026-12-01T22:00:00Z' in 'America/Los_Angeles' → '2026-12-01 14:00:00'. */
export function utcToZone(isoUtc: string, timeZone: string): string {
  const parts = Object.fromEntries(formatterFor(timeZone).formatToParts(parseIso(isoUtc)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function offsetMs(utcMs: number, timeZone: string): number {
  const local = utcToZone(new Date(utcMs).toISOString(), timeZone);
  const m = LOCAL.exec(local);
  if (!m) throw new RangeError(`Cannot compute offset for ${timeZone}`);
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Local wall time in `timeZone` ('2026-12-01 14:00:00' or '2026-12-01') → UTC ISO
 * ('2026-12-01T22:00:00Z'). In a DST fall-back hour the earlier instant is used.
 */
export function zoneToUtc(local: string, timeZone: string): string {
  const m = LOCAL.exec(local.trim());
  if (!m) throw new RangeError(`Not a local date-time: ${local}`);
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  // Two passes settle the offset, including around DST changes.
  let guess = wall - offsetMs(wall, timeZone);
  guess = wall - offsetMs(guess, timeZone);
  const earlier = guess - 3_600_000;
  if (wall - offsetMs(earlier, timeZone) === earlier) guess = earlier;
  return new Date(guess).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function minusMinutes(isoUtc: string, n: number): string {
  return new Date(parseIso(isoUtc).getTime() - n * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** '2026-12-01T22:00:00Z' or '2026-12-01 14:00:00' → '2026-12-01'. */
export function dateOnly(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  if (!m?.[1]) throw new RangeError(`Not a date: ${iso}`);
  return m[1];
}

export function isIsoDateTime(s: string): boolean {
  return ISO_UTC.test(s) && !Number.isNaN(Date.parse(/T/.test(s) ? s : `${s}T00:00:00Z`));
}
