import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { ledgerAccountMapper } from '../mappers/ledger-account.js';
import { registerReadRoutes } from './read-routes.js';

/** Reads (M5). */
export function registerLedgerAccountRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/ledger-accounts', ledgerAccountMapper);
}
