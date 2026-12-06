import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { getCtx, type AppEnv } from '../context.js';
import { vendorMapper } from '../mappers/vendor.js';
import { listResource, showResource } from '../services/resources.js';
import { readOptionalJsonBody } from './request.js';

/** Reads (M4). POST, PUT and bulk PATCH arrive in milestone 8. */
export function registerVendorRoutes(app: Hono<AppEnv>): void {
  app.get('/vendors', async (c) => {
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    return c.json(await listResource(vendorMapper, getCtx(c), query));
  });
  app.get('/vendors/:id', async (c) => c.json(await showResource(vendorMapper, getCtx(c), c.req.param('id'))));
}
