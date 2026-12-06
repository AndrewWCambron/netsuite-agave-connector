import { describe, expect, it } from 'vitest';
import { formatMoney, parseMoney, sumMoney } from '../../../src/lib/money.js';

describe('parseMoney', () => {
  it('parses to cents without floats', () => {
    expect(parseMoney('10.00')).toBe(1000);
    expect(parseMoney('10')).toBe(1000);
    expect(parseMoney('0.1')).toBe(10);
    expect(parseMoney('.5')).toBe(50);
    expect(parseMoney('-4825')).toBe(-482500);
    expect(parseMoney('-0.00')).toBe(0);
    expect(parseMoney('+3.07')).toBe(307);
    expect(parseMoney('90071992547409.91')).toBe(9007199254740991);
  });

  it('rounds half away from zero at the third decimal', () => {
    expect(parseMoney('1.005')).toBe(101);
    expect(parseMoney('1.004999')).toBe(100);
    expect(parseMoney('-1.005')).toBe(-101);
    expect(parseMoney('7.75000')).toBe(775);
  });

  it('rejects anything that is not a plain decimal', () => {
    for (const s of ['', '.', '-', 'abc', '1e3', '1,000.00', '1.2.3', 'NaN', '99999999999999999']) expect(() => parseMoney(s), s).toThrow(RangeError);
  });
});

describe('formatMoney and sumMoney', () => {
  it('formats cents', () => {
    expect(formatMoney(0)).toBe('0.00');
    expect(formatMoney(5)).toBe('0.05');
    expect(formatMoney(-482500)).toBe('-4825.00');
    expect(formatMoney(123456)).toBe('1234.56');
    expect(() => formatMoney(0.5)).toThrow(RangeError);
  });

  it('sums exactly where floats would not', () => {
    expect(sumMoney(['0.1', '0.2'])).toBe('0.30');
    expect(sumMoney(['48250.00', '-4825.00'])).toBe('43425.00');
    expect(sumMoney([])).toBe('0.00');
  });
});
