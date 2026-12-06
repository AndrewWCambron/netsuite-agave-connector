import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { vendorMapper } from '../mappers/vendor.js';
import { registerReadRoutes } from './read-routes.js';

/** Reads (M4). POST, PUT and bulk PATCH arrive in milestone 8. */
export function registerVendorRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/vendors', vendorMapper);
}
