import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { itemMapper } from '../mappers/item.js';
import { registerReadRoutes } from './read-routes.js';

/** Reads (M5). */
export function registerItemRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/items', itemMapper);
}
