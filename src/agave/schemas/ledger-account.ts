import { z } from 'zod';
import { BaseRecord, RecordStatus } from './common.js';

export const LedgerAccount = BaseRecord.extend({
  /** NetSuite fullname, which includes parents ("Job Cost : Labor"). (verify Agave's name vs number split) */
  name: z.string().nullable(),
  number: z.string().nullable(),
  /** Readable NetSuite account type, e.g. "Cost of Goods Sold". (verify Agave's values) */
  type: z.string().nullable(),
  description: z.string().nullable(),
  parent_id: z.uuid().nullable(),
  status: RecordStatus,
});
export type LedgerAccount = z.infer<typeof LedgerAccount>;

/** Accounts with accttype = 'Bank'. Read only. */
export const BankAccount = BaseRecord.extend({
  name: z.string().nullable(),
  number: z.string().nullable(),
  description: z.string().nullable(),
  /** The same NetSuite account as a ledger account. */
  ledger_account_id: z.uuid(),
  status: RecordStatus,
});
export type BankAccount = z.infer<typeof BankAccount>;
