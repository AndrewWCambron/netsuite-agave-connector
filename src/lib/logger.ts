/**
 * JSON-lines logger. Rule 1 in CLAUDE.md: logs never carry NetSuite record data,
 * so any field named body, row or source_data is dropped at any depth.
 */
export type LogValue = string | number | boolean | null | undefined | LogValue[] | { [key: string]: LogValue };
export type LogFields = Record<string, LogValue>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export type LogSink = (line: string) => void;

const FORBIDDEN_FIELDS = new Set(['body', 'row', 'source_data']);

function scrub(value: LogValue): LogValue {
  if (Array.isArray(value)) return value.map(scrub);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, LogValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (!FORBIDDEN_FIELDS.has(k)) out[k] = scrub(v);
    }
    return out;
  }
  return value;
}

export function createLogger(base: LogFields = {}, sink: LogSink = (line) => process.stdout.write(`${line}\n`)): Logger {
  const write = (level: 'info' | 'warn' | 'error', event: string, fields: LogFields = {}): void => {
    const entry = scrub({ ...base, ...fields, level, event, time: new Date().toISOString() });
    sink(JSON.stringify(entry));
  };
  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}
