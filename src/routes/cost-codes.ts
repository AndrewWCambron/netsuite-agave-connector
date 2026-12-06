import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { costCodeMapper } from '../mappers/cost-code.js';
import { registerReadRoutes } from './read-routes.js';

/** Source follows settings.costCodeDesign (M5). */
export function registerCostCodeRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/cost-codes', costCodeMapper);
}
