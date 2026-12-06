import { GetCommand, PutCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import type { AccountSettings } from '../mappers/types.js';
import { readJsonFile, writeJsonFile } from './json-file.js';

export interface Account {
  accountId: string;
  clientId: string;
  clientSecretHash: string;
  netsuiteAccountId: string;
  secretArn: string;
  settings: AccountSettings;
}

export interface AccountStore {
  getByTokenHash(tokenHash: string): Promise<Account | null>;
  put(tokenHash: string, account: Account): Promise<void>;
}

const isTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const AccountSettingsSchema = z.object({
  subsidiaryId: z.string().regex(/^\d+$/).nullable(),
  timeZone: z.string().refine(isTimeZone, 'Unknown IANA time zone'),
  costCodeDesign: z.enum(['custom_segment', 'other_charge_item', 'project_task']),
  costCodeSegmentId: z.string().regex(/^[a-z][a-z0-9_]*$/).nullable(),
  costTypeSegmentId: z.string().regex(/^[a-z][a-z0-9_]*$/).nullable(),
  retainageAccountId: z.string().regex(/^\d+$/),
  defaultJobCostAccountId: z.string().regex(/^\d+$/),
  costTypeAccounts: z.record(z.string(), z.string().regex(/^\d+$/)),
  subcontractFormId: z.string().regex(/^\d+$/).nullable(),
  paymentMethodField: z.string().regex(/^[a-z][a-z0-9_]*$/).nullable(),
}).refine((s) => s.costCodeDesign !== 'custom_segment' || s.costCodeSegmentId !== null, {
  message: 'costCodeSegmentId is required when costCodeDesign is custom_segment',
  path: ['costCodeSegmentId'],
}) satisfies z.ZodType<AccountSettings>;

export const AccountSchema = z.object({
  accountId: z.string().min(1),
  clientId: z.string().min(1),
  clientSecretHash: z.string().regex(/^[0-9a-f]{64}$/),
  netsuiteAccountId: z.string().regex(/^[A-Za-z0-9_]+$/),
  secretArn: z.string().min(1),
  settings: AccountSettingsSchema,
}) satisfies z.ZodType<Account>;

export function dynamoAccountStore(doc: DynamoDBDocumentClient, table: string): AccountStore {
  return {
    async getByTokenHash(tokenHash) {
      const res = await doc.send(new GetCommand({ TableName: table, Key: { accountTokenHash: tokenHash } }));
      if (!res.Item) return null;
      const { accountTokenHash: _key, ...account } = res.Item;
      return AccountSchema.parse(account);
    },
    async put(tokenHash, account) {
      await doc.send(new PutCommand({ TableName: table, Item: { accountTokenHash: tokenHash, ...AccountSchema.parse(account) } }));
    },
  };
}

export function memoryAccountStore(initial: Record<string, Account> = {}): AccountStore {
  const accounts = new Map(Object.entries(initial));
  return {
    getByTokenHash: (tokenHash) => Promise.resolve(accounts.get(tokenHash) ?? null),
    put: (tokenHash, account) => {
      accounts.set(tokenHash, AccountSchema.parse(account));
      return Promise.resolve();
    },
  };
}

/** Local dev: accounts in a JSON file written by `npm run setup-account -- --target local`. */
export function fileAccountStore(path: string): AccountStore {
  return {
    getByTokenHash(tokenHash) {
      const all = readJsonFile<Record<string, unknown>>(path, {});
      const found = Object.hasOwn(all, tokenHash) ? all[tokenHash] : undefined;
      return Promise.resolve(found === undefined ? null : AccountSchema.parse(found));
    },
    put(tokenHash, account) {
      const all = readJsonFile<Record<string, unknown>>(path, {});
      all[tokenHash] = AccountSchema.parse(account);
      writeJsonFile(path, all);
      return Promise.resolve();
    },
  };
}
