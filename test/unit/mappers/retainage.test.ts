import { describe, expect, it } from 'vitest';
import { isRetainageLine, validateRetainage, validateTotals, type RetainageCheckLine } from '../../../src/mappers/retainage.js';

const expense = (index: number, amount: string, account: string): RetainageCheckLine => ({ index, amount, type: 'AccountBasedExpenseLineDetail', accountNetsuiteId: account });
const item = (index: number, amount: string): RetainageCheckLine => ({ index, amount, type: 'ItemBasedExpenseLineDetail', accountNetsuiteId: null });
const code = (fn: () => void): string | undefined => {
  try { fn(); } catch (e) { return (e as { code?: string }).code; }
  return undefined;
};

describe('isRetainageLine', () => {
  it('is an account-based line on the retainage account', () => {
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail', ledger_account_id: 'r' }, 'r')).toBe(true);
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail', ledger_account_id: 'x' }, 'r')).toBe(false);
    expect(isRetainageLine({ type: 'ItemBasedExpenseLineDetail', ledger_account_id: 'r' }, 'r')).toBe(false);
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail' }, 'r')).toBe(false);
  });
});

describe('validateRetainage', () => {
  it('accepts valid retainage, bills without it, and releases', () => {
    expect(() => validateRetainage([expense(0, '100000.00', '5'), expense(1, '-10000.00', '4')], '4')).not.toThrow();
    expect(() => validateRetainage([item(0, '10.00'), expense(1, '5.00', '5')], '4')).not.toThrow();
    expect(() => validateRetainage([expense(0, '10000.00', '4')], '4')).not.toThrow();
  });

  it('rejects negative lines anywhere but the retainage account', () => {
    expect(code(() => validateRetainage([expense(0, '100.00', '5'), expense(1, '-10.00', '5')], '4'))).toBe('invalid_retainage');
    expect(code(() => validateRetainage([item(0, '100.00'), item(1, '-10.00')], '4'))).toBe('invalid_retainage');
    expect(() => validateRetainage([expense(0, '100.00', '5'), expense(1, '-10.00', '6')], '4')).toThrow(/line_items\[1\].*source_id:4/);
  });

  it('rejects retainage larger than the bill', () => {
    expect(code(() => validateRetainage([expense(0, '100.00', '5'), expense(1, '-100.01', '4')], '4'))).toBe('invalid_retainage');
    expect(() => validateRetainage([expense(0, '100.00', '5'), expense(1, '-100.00', '4')], '4')).not.toThrow();
  });
});

describe('validateTotals', () => {
  it('compares in cents', () => {
    expect(() => validateTotals(undefined, ['1.00'])).not.toThrow();
    expect(() => validateTotals('0.30', ['0.10', '0.20'])).not.toThrow();
    expect(() => validateTotals('90000', ['100000.00', '-10000.00'])).not.toThrow();
    expect(code(() => validateTotals('90000.01', ['100000.00', '-10000.00']))).toBe('totals_mismatch');
  });
});
