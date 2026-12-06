/**
 * Creates an account: settings, hashed Account-Token and Client-Secret, and NetSuite credentials
 * in the secret store. Prints the headers to call the connector with (shown once; only hashes are stored).
 *
 *   npm run setup-account                                   # local: .local/ files, mock credentials
 *   npm run setup-account -- --target aws --credentials creds.json [--accounts-table T] [--settings file.json]
 */
import { CreateSecretCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { sha256Hex } from '../src/lib/hash.js';
import { LOCAL_ACCOUNTS_FILE, LOCAL_SECRETS_FILE } from '../src/local.js';
import { AccountSettingsSchema, dynamoAccountStore, fileAccountStore, type Account } from '../src/store/accounts.js';
import { readJsonFile, writeJsonFile } from '../src/store/json-file.js';
import { NetSuiteCredentialsSchema } from '../src/store/secrets.js';

const ExampleSchema = z.object({ netsuiteAccountId: z.string(), settings: AccountSettingsSchema });

const { values } = parseArgs({
  options: {
    target: { type: 'string', default: 'local' },
    settings: { type: 'string', default: 'scripts/account.example.json' },
    credentials: { type: 'string' },
    'accounts-table': { type: 'string', default: process.env.ACCOUNTS_TABLE ?? '' },
    'account-id': { type: 'string' },
  },
});

const token = (prefix: string): string => `${prefix}_${randomBytes(24).toString('base64url')}`;

async function main(): Promise<void> {
  if (values.target !== 'local' && values.target !== 'aws') throw new Error('--target must be local or aws');
  const example = ExampleSchema.parse(JSON.parse(readFileSync(values.settings, 'utf8')));
  const credentialsPath = values.credentials ?? (values.target === 'local' ? 'mock-netsuite/seed/credentials.json' : undefined);
  if (credentialsPath === undefined) throw new Error('--credentials <file> is required for --target aws');
  const credentials = NetSuiteCredentialsSchema.parse(JSON.parse(readFileSync(credentialsPath, 'utf8')));
  if (credentials.accountId !== example.netsuiteAccountId) {
    throw new Error(`Credentials are for ${credentials.accountId} but settings name ${example.netsuiteAccountId}`);
  }

  const accountId = values['account-id'] ?? `acct_${randomBytes(6).toString('hex')}`;
  const clientId = token('cid');
  const clientSecret = token('csec');
  const accountToken = token('atok');

  let secretArn: string;
  if (values.target === 'local') {
    secretArn = `local:netsuite/${accountId}`;
    const secrets = readJsonFile<Record<string, unknown>>(LOCAL_SECRETS_FILE, {});
    secrets[secretArn] = credentials;
    writeJsonFile(LOCAL_SECRETS_FILE, secrets);
  } else {
    const res = await new SecretsManagerClient({}).send(
      new CreateSecretCommand({ Name: `netsuite/${accountId}`, SecretString: JSON.stringify(credentials) }),
    );
    if (!res.ARN) throw new Error('Secrets Manager returned no ARN');
    secretArn = res.ARN;
  }

  const account: Account = {
    accountId,
    clientId,
    clientSecretHash: sha256Hex(clientSecret),
    netsuiteAccountId: example.netsuiteAccountId,
    secretArn,
    settings: example.settings,
  };
  if (values.target === 'local') {
    await fileAccountStore(LOCAL_ACCOUNTS_FILE).put(sha256Hex(accountToken), account);
  } else {
    const table = values['accounts-table'];
    if (!table) throw new Error('--accounts-table (or ACCOUNTS_TABLE) is required for --target aws');
    const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
    await dynamoAccountStore(doc, table).put(sha256Hex(accountToken), account);
  }

  process.stdout.write(
    [
      `Account ${accountId} created (${values.target}). These values are shown once:`,
      '',
      'API-Version: 2021-11-21',
      `Client-Id: ${clientId}`,
      `Client-Secret: ${clientSecret}`,
      `Account-Token: ${accountToken}`,
      '',
    ].join('\n'),
  );
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
