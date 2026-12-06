import type { MiddlewareHandler } from 'hono';
import { randomUUID } from 'node:crypto';
import { createIdContext } from '../agave/ids.js';
import type { Deps } from '../app.js';
import type { AppEnv } from '../context.js';
import { constantTimeEqual, sha256Hex } from '../lib/hash.js';
import { ApiError } from './errors.js';

/** Paths served without caller authentication. */
export const PUBLIC_PATHS = new Set(['/health']);

const REQUIRED_HEADERS = ['API-Version', 'Client-Id', 'Client-Secret', 'Account-Token'] as const;

function unauthorized(message: string): ApiError {
  return new ApiError(401, 'unauthorized', message);
}

/**
 * Checks API-Version, Client-Id, Client-Secret and Account-Token, loads the account and its
 * NetSuite credentials, and builds the RequestContext. Any failure is 401 `unauthorized`;
 * credential failures share one message so callers can't tell which part was wrong.
 */
export function authMiddleware(deps: Deps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (PUBLIC_PATHS.has(c.req.path)) return next();

    const values: Record<(typeof REQUIRED_HEADERS)[number], string> = { 'API-Version': '', 'Client-Id': '', 'Client-Secret': '', 'Account-Token': '' };
    for (const name of REQUIRED_HEADERS) {
      const v = c.req.header(name)?.trim();
      if (!v) throw unauthorized(`Missing ${name} header`);
      values[name] = v;
    }
    if (!deps.config.supportedApiVersions.includes(values['API-Version'])) {
      throw unauthorized(`Unsupported API-Version; supported: ${deps.config.supportedApiVersions.join(', ')}`);
    }

    const account = await deps.accounts.getByTokenHash(sha256Hex(values['Account-Token']));
    // Compare both values even when the account is missing so timing doesn't reveal which failed.
    const clientIdOk = constantTimeEqual(values['Client-Id'], account?.clientId ?? '');
    const secretOk = constantTimeEqual(sha256Hex(values['Client-Secret']), account?.clientSecretHash ?? '');
    if (!account || !clientIdOk || !secretOk) throw unauthorized('Invalid Client-Id, Client-Secret or Account-Token');

    const credentials = await deps.secrets.getNetSuiteCredentials(account.secretArn);
    const deadline = deps.now().getTime() + deps.config.requestBudgetMs;
    c.set('ctx', {
      account,
      settings: account.settings,
      config: deps.config,
      netsuite: deps.netsuiteFactory(account, credentials, deadline),
      ids: createIdContext(account.accountId, deps.idMap),
      includeSourceData: c.req.header('Include-Source-Data')?.trim().toLowerCase() === 'true',
      idempotencyKey: c.req.header('Idempotency-Key')?.trim() || null,
      deadline,
      requestId: randomUUID(),
    });
    await next();
  };
}
