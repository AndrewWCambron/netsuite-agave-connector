/**
 * Retainage is a negative account-based line on the Retainage Payable account (docs/design-decisions.md §2).
 * validateRetainage / validateTotals for writes arrive in M7.
 */
export function isRetainageLine(line: { type: string; ledger_account_id?: string | null }, retainageAgaveAccountId: string): boolean {
  return line.type === 'AccountBasedExpenseLineDetail' && line.ledger_account_id === retainageAgaveAccountId;
}
