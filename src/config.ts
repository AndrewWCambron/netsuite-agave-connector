import { z } from 'zod';

export interface Config {
  stage: 'local' | 'dev' | 'prod';
  idMapTable: string;
  idempotencyTable: string;
  accountsTable: string;
  netsuiteBaseUrlOverride: string | null;
  changeQueryOverlapMinutes: number;
  requestBudgetMs: number;
  netsuiteMaxConcurrency: number;
  supportedApiVersions: string[];
}

const emptyToUndefined = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const EnvSchema = z.object({
  STAGE: z.preprocess(emptyToUndefined, z.enum(['local', 'dev', 'prod']).default('local')),
  ID_MAP_TABLE: z.preprocess(emptyToUndefined, z.string().default('agave-id-map')),
  IDEMPOTENCY_TABLE: z.preprocess(emptyToUndefined, z.string().default('agave-idempotency')),
  ACCOUNTS_TABLE: z.preprocess(emptyToUndefined, z.string().default('agave-accounts')),
  NETSUITE_BASE_URL_OVERRIDE: z.preprocess(emptyToUndefined, z.url().optional()),
  CHANGE_QUERY_OVERLAP_MINUTES: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).default(5)),
  REQUEST_BUDGET_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().max(28_000).default(25_000)),
  NETSUITE_MAX_CONCURRENCY: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(4)),
  SUPPORTED_API_VERSIONS: z.preprocess(emptyToUndefined, z.string().default('2021-11-21')),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  return {
    stage: e.STAGE,
    idMapTable: e.ID_MAP_TABLE,
    idempotencyTable: e.IDEMPOTENCY_TABLE,
    accountsTable: e.ACCOUNTS_TABLE,
    netsuiteBaseUrlOverride: e.NETSUITE_BASE_URL_OVERRIDE ?? null,
    changeQueryOverlapMinutes: e.CHANGE_QUERY_OVERLAP_MINUTES,
    requestBudgetMs: e.REQUEST_BUDGET_MS,
    netsuiteMaxConcurrency: e.NETSUITE_MAX_CONCURRENCY,
    supportedApiVersions: e.SUPPORTED_API_VERSIONS.split(',').map((v) => v.trim()).filter((v) => v.length > 0),
  };
}
