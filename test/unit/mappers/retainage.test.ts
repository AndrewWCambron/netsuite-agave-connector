import { describe, expect, it } from 'vitest';
import { isRetainageLine } from '../../../src/mappers/retainage.js';

describe('isRetainageLine', () => {
  it('is an account-based line on the retainage account', () => {
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail', ledger_account_id: 'r' }, 'r')).toBe(true);
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail', ledger_account_id: 'x' }, 'r')).toBe(false);
    expect(isRetainageLine({ type: 'ItemBasedExpenseLineDetail', ledger_account_id: 'r' }, 'r')).toBe(false);
    expect(isRetainageLine({ type: 'AccountBasedExpenseLineDetail' }, 'r')).toBe(false);
  });
});
