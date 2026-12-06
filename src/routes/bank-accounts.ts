import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { bankAccountMapper } from '../mappers/ledger-account.js';
import { registerReadRoutes } from './read-routes.js';

/** Accounts with accttype Bank (M5). Read only. */
export function registerBankAccountRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/bank-accounts', bankAccountMapper);
}
