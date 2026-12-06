import type { Context } from 'hono';
import type { IdContext } from './agave/ids.js';
import type { Deps } from './app.js';
import type { Config } from './config.js';
import type { AccountSettings } from './mappers/types.js';
import type { NetSuiteClient } from './netsuite/client.js';
import type { Account } from './store/accounts.js';

/** Per-request context, built by authMiddleware and stored on the Hono context. */
export interface RequestContext {
  account: Account;
  settings: AccountSettings;
  config: Config;
  netsuite: NetSuiteClient;
  ids: IdContext;
  includeSourceData: boolean;
  idempotencyKey: string | null;
  /** Epoch ms; NetSuite calls stop before this so API Gateway's 29 s limit is never hit. */
  deadline: number;
  requestId: string;
}

/**
 * Bindings: on Node, @hono/node-server passes the raw IncomingMessage; on Lambda, the event
 * (src/handler.ts moves a GET body to agaveGetBody because a web Request can't carry it).
 */
export type AppEnv = {
  Variables: { ctx: RequestContext; deps: Deps };
  Bindings: { incoming?: unknown; event?: { agaveGetBody?: string } };
};

export function getCtx(c: Context<AppEnv>): RequestContext {
  const ctx = c.get('ctx');
  if (ctx === undefined) throw new Error('RequestContext missing: is authMiddleware registered for this route?');
  return ctx;
}
