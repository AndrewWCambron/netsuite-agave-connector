import { formatMoney, parseMoney } from '../lib/money.js';
import { ApiError } from '../middleware/errors.js';

/**
 * Retainage is a negative account-based line on the Retainage Payable account (docs/design-decisions.md §2).
 * A release is a later bill with a positive line on the same account.
 */
export function isRetainageLine(line: { type: string; ledger_account_id?: string | null }, retainageAgaveAccountId: string): boolean {
  return line.type === 'AccountBasedExpenseLineDetail' && line.ledger_account_id === retainageAgaveAccountId;
}

export interface RetainageCheckLine {
  index: number;
  amount: string;
  type: 'ItemBasedExpenseLineDetail' | 'AccountBasedExpenseLineDetail';
  /** The NetSuite account the line will post to (after defaults); null for item lines. */
  accountNetsuiteId: string | null;
}

/** Negative lines must be retainage on settings.retainageAccountId, and retainage can't exceed the bill. */
export function validateRetainage(lines: RetainageCheckLine[], retainageAccountId: string): void {
  for (const line of lines) {
    if (parseMoney(line.amount) >= 0) continue;
    if (line.type !== 'AccountBasedExpenseLineDetail' || line.accountNetsuiteId !== retainageAccountId) {
      throw new ApiError(422, 'invalid_retainage',
        `line_items[${line.index}]: a negative amount is only allowed as retainage on the Retainage Payable account (source_id:${retainageAccountId})`);
    }
  }
  const total = lines.reduce((sum, l) => sum + parseMoney(l.amount), 0);
  if (total < 0) throw new ApiError(422, 'invalid_retainage', `Retainage exceeds the bill: lines total ${formatMoney(total)}`);
}

/** total_amount, when sent, must equal the sum of line amounts. */
export function validateTotals(totalAmount: string | null | undefined, amounts: string[]): void {
  if (totalAmount === null || totalAmount === undefined) return;
  const sum = amounts.reduce((s, a) => s + parseMoney(a), 0);
  if (sum !== parseMoney(totalAmount)) {
    throw new ApiError(422, 'totals_mismatch', `total_amount ${formatMoney(parseMoney(totalAmount))} does not equal the sum of line amounts ${formatMoney(sum)}`);
  }
}
