import { GetSecretValueCommand, type SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';
import type { NetSuiteCredentials } from '../netsuite/auth.js';
import { readJsonFile } from './json-file.js';

export interface SecretStore {
  getNetSuiteCredentials(secretArn: string): Promise<NetSuiteCredentials>;
}

export const NetSuiteCredentialsSchema = z.object({
  accountId: z.string().regex(/^[A-Za-z0-9_]+$/),
  consumerKey: z.string().min(1),
  consumerSecret: z.string().min(1),
  tokenId: z.string().min(1),
  tokenSecret: z.string().min(1),
}) satisfies z.ZodType<NetSuiteCredentials>;

export class SecretNotFoundError extends Error {
  constructor(secretArn: string) {
    super(`Secret not found: ${secretArn}`);
    this.name = 'SecretNotFoundError';
  }
}

function parseCredentials(raw: unknown): NetSuiteCredentials {
  return NetSuiteCredentialsSchema.parse(raw);
}

export function secretsManagerStore(client: SecretsManagerClient, ttlMs = 5 * 60_000, now: () => number = Date.now): SecretStore {
  const cache = new Map<string, { value: NetSuiteCredentials; expires: number }>();
  return {
    async getNetSuiteCredentials(secretArn) {
      const hit = cache.get(secretArn);
      if (hit && hit.expires > now()) return hit.value;
      const res = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
      if (res.SecretString === undefined) throw new SecretNotFoundError(secretArn);
      const value = parseCredentials(JSON.parse(res.SecretString));
      cache.set(secretArn, { value, expires: now() + ttlMs });
      return value;
    },
  };
}

export function memorySecretStore(secrets: Record<string, NetSuiteCredentials>): SecretStore {
  return {
    getNetSuiteCredentials(secretArn) {
      const found = Object.hasOwn(secrets, secretArn) ? secrets[secretArn] : undefined;
      return found ? Promise.resolve(found) : Promise.reject(new SecretNotFoundError(secretArn));
    },
  };
}

/** Local dev: { [secretArn]: credentials } in a JSON file (.local/secrets.json). */
export function fileSecretStore(path: string): SecretStore {
  return {
    getNetSuiteCredentials(secretArn) {
      const all = readJsonFile<Record<string, unknown>>(path, {});
      const found = Object.hasOwn(all, secretArn) ? all[secretArn] : undefined;
      return found === undefined ? Promise.reject(new SecretNotFoundError(secretArn)) : Promise.resolve(parseCredentials(found));
    },
  };
}
