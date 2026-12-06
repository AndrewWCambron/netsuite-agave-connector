import type { BankAccount, LedgerAccount } from '../agave/schemas/ledger-account.js';
import { condition, escapeLiteral, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsAccountRow } from '../netsuite/types.js';
import { baseFields, codeNames, inactiveFromStatus, nullIfEmpty, refId, selectDateTime, statusFromInactive } from './shared.js';
import type { FilterFieldMap, Mapper } from './types.js';

/** NetSuite accttype codes → readable names. Unknown codes pass through. */
export const ACCOUNT_TYPES = codeNames({
  Bank: 'Bank', AcctRec: 'Accounts Receivable', OthCurrAsset: 'Other Current Asset', FixedAsset: 'Fixed Asset',
  OthAsset: 'Other Asset', AcctPay: 'Accounts Payable', CredCard: 'Credit Card', OthCurrLiab: 'Other Current Liability',
  LongTermLiab: 'Long Term Liability', Equity: 'Equity', Income: 'Income', COGS: 'Cost of Goods Sold', Expense: 'Expense',
  OthIncome: 'Other Income', OthExpense: 'Other Expense', DeferRevenue: 'Deferred Revenue', DeferExpense: 'Deferred Expense',
  UnbilledRec: 'Unbilled Receivable', NonPosting: 'Non Posting', Stat: 'Statistical',
});

const COLUMNS = ['id', 'acctnumber', 'fullname', 'accttype', 'description', 'parent', 'isinactive', 'datecreated', 'lastmodifieddate'] as const;
const DEFAULT_ORDER: SuiteQLOrder[] = [{ column: 'a.id', dir: 'ASC' }];

function accountQuery(bankOnly: boolean): SuiteQLBuilder {
  const q = new SuiteQLBuilder()
    .select(
      'a.id', 'a.acctnumber', 'a.fullname', 'a.accttype', 'a.description', 'a.parent', 'a.isinactive',
      selectDateTime('a.datecreated', 'datecreated'), selectDateTime('a.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('account', 'a');
  if (bankOnly) q.where(condition('a.accttype', '=', escapeLiteral('Bank')));
  return q;
}

const COMMON_FILTERS: FilterFieldMap = {
  name: { column: 'a.fullname', type: 'string' },
  number: { column: 'a.acctnumber', type: 'string' },
  description: { column: 'a.description', type: 'string' },
  status: { column: 'a.isinactive', type: 'string', toNetSuite: inactiveFromStatus },
  source_id: { column: 'a.id', type: 'number' },
  source_create_time: { column: 'a.datecreated', type: 'datetime' },
  source_update_time: { column: 'a.lastmodifieddate', type: 'datetime' },
};

export const ledgerAccountMapper: Mapper<NsAccountRow, LedgerAccount> = {
  objectType: 'ledger_account',
  netsuiteRecordType: 'account',
  columns: COLUMNS,
  defaultOrder: DEFAULT_ORDER,
  filterFields: {
    ...COMMON_FILTERS,
    type: { column: 'a.accttype', type: 'string', toNetSuite: ACCOUNT_TYPES.toCode },
    parent_id: { column: 'a.parent', type: 'id', objectType: 'ledger_account' },
  },
  listQuery: (where, order) => accountQuery(false).where(...where).orderBy(...order),
  byIdQuery: (id) => accountQuery(false).where(condition('a.id', '=', escapeLiteral(Number(id)))),
  toAgave: (row, ctx) => ({
    ...baseFields(row, 'ledger_account', ctx, row),
    name: nullIfEmpty(row.fullname),
    number: nullIfEmpty(row.acctnumber),
    type: ACCOUNT_TYPES.toName(row.accttype),
    description: nullIfEmpty(row.description),
    parent_id: refId(ctx, 'ledger_account', row.parent),
    status: statusFromInactive(row.isinactive),
  }),
};

/** Ledger accounts with accttype = 'Bank'. Has its own Agave ID type; ledger_account_id links the two. */
export const bankAccountMapper: Mapper<NsAccountRow, BankAccount> = {
  objectType: 'bank_account',
  netsuiteRecordType: 'account',
  columns: COLUMNS,
  defaultOrder: DEFAULT_ORDER,
  filterFields: COMMON_FILTERS,
  listQuery: (where, order) => accountQuery(true).where(...where).orderBy(...order),
  byIdQuery: (id) => accountQuery(true).where(condition('a.id', '=', escapeLiteral(Number(id)))),
  toAgave: (row, ctx) => ({
    ...baseFields(row, 'bank_account', ctx, row),
    name: nullIfEmpty(row.fullname),
    number: nullIfEmpty(row.acctnumber),
    description: nullIfEmpty(row.description),
    ledger_account_id: ctx.ids.agaveId('ledger_account', row.id) as string,
    status: statusFromInactive(row.isinactive),
  }),
};
