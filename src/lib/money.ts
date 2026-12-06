/**
 * Money is a decimal string in Agave payloads and integer cents inside the connector (CLAUDE.md rule 8).
 * Parsing works on the text, never through floats, and rounds half away from zero to cents.
 */
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

export function parseMoney(s: string): number {
  const m = DECIMAL.exec(s.trim());
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new RangeError(`Not a decimal amount: ${JSON.stringify(s.slice(0, 32))}`);
  const [, sign, whole = '', frac = ''] = m;
  const digits = `${whole || '0'}${frac.padEnd(2, '0').slice(0, 2)}`;
  let cents = Number(digits);
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1;
  if (!Number.isSafeInteger(cents)) throw new RangeError('Amount is too large');
  return sign === '-' && cents !== 0 ? -cents : cents;
}

export function formatMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('Cents must be a safe integer');
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function sumMoney(values: string[]): string {
  return formatMoney(values.reduce((sum, v) => sum + parseMoney(v), 0));
}
