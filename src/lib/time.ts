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
