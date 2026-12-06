import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { costTypeMapper } from '../mappers/cost-code.js';
import { registerReadRoutes } from './read-routes.js';

/** From the cost type segment; empty when settings.costTypeSegmentId is null (M5). */
export function registerCostTypeRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/cost-types', costTypeMapper);
}
