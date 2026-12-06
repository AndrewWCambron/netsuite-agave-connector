import { Hono } from 'hono';
import type { Config } from './config.js';
import type { AppEnv } from './context.js';
import type { Logger } from './lib/logger.js';
import { authMiddleware } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { requestLogMiddleware } from './middleware/request-log.js';
import type { NetSuiteCredentials } from './netsuite/auth.js';
import { baseUrlFor, NetSuiteClient } from './netsuite/client.js';
import { registerApInvoiceRoutes } from './routes/ap-invoices.js';
import { registerApPaymentRoutes } from './routes/ap-payments.js';
import { registerDocsRoutes } from './routes/docs.js';
import { registerBankAccountRoutes } from './routes/bank-accounts.js';
import { registerCostCodeRoutes } from './routes/cost-codes.js';
import { registerCostTypeRoutes } from './routes/cost-types.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerItemRoutes } from './routes/items.js';
import { registerLedgerAccountRoutes } from './routes/ledger-accounts.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerVendorRoutes } from './routes/vendors.js';
import type { Account, AccountStore } from './store/accounts.js';
import type { IdMapStore } from './store/id-map.js';
import type { IdempotencyStore } from './store/idempotency.js';
import type { SecretStore } from './store/secrets.js';

export type { AppEnv } from './context.js';

export interface Deps {
  config: Config;
  accounts: AccountStore;
  secrets: SecretStore;
  idMap: IdMapStore;
  idempotency: IdempotencyStore;
  netsuiteFactory: (account: Account, creds: NetSuiteCredentials, deadline: number) => NetSuiteClient;
  logger: Logger;
  now: () => Date;
}

export function netsuiteFactoryFor(config: Config, logger: Logger, fetchFn?: typeof fetch): Deps['netsuiteFactory'] {
  return (account, credentials, deadline) =>
    new NetSuiteClient({
      baseUrl: baseUrlFor(credentials.accountId, config.netsuiteBaseUrlOverride),
      credentials,
      maxConcurrency: config.netsuiteMaxConcurrency,
      logger,
      deadline,
      ...(fetchFn ? { fetch: fetchFn } : {}),
    });
}

export function createApp(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('*', requestLogMiddleware(deps.logger, () => deps.now().getTime()));
  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });

  registerHealthRoutes(app);
  registerDocsRoutes(app);
  app.use('*', authMiddleware(deps));
  registerVendorRoutes(app);
  registerProjectRoutes(app);
  registerCostCodeRoutes(app);
  registerCostTypeRoutes(app);
  registerLedgerAccountRoutes(app);
  registerBankAccountRoutes(app);
  registerItemRoutes(app);
  registerApInvoiceRoutes(app);
  registerApPaymentRoutes(app);

  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
