import type { Hono } from 'hono';
import { BulkWriteBody } from '../agave/schemas/bulk.js';
import { VendorBulkUpdate, VendorCreate, VendorUpdate } from '../agave/schemas/vendor.js';
import { getCtx, type AppEnv } from '../context.js';
import { vendorMapper } from '../mappers/vendor.js';
import { bulkWriteResource, createResource, updateResource } from '../services/resources.js';
import { registerReadRoutes } from './read-routes.js';
import { readOptionalJsonBody } from './request.js';

/** Reads (M4); create, update and bulk write (M8). */
export function registerVendorRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/vendors', vendorMapper);
  const idempotency = (deps: AppEnv['Variables']['deps']) => ({ store: deps.idempotency, now: () => deps.now().getTime() });

  app.post('/vendors', async (c) => {
    const body = VendorCreate.parse((await readOptionalJsonBody(c)) ?? {});
    const { item, replayed } = await createResource(vendorMapper, getCtx(c), idempotency(c.get('deps')), '/vendors', body);
    if (replayed) c.header('Idempotent-Replayed', 'true');
    return c.json(item, 201);
  });
  app.put('/vendors/:id', async (c) => {
    const body = VendorUpdate.parse((await readOptionalJsonBody(c)) ?? {});
    return c.json(await updateResource(vendorMapper, getCtx(c), c.req.param('id'), body));
  });
  app.patch('/vendors', async (c) => {
    const body = BulkWriteBody.parse((await readOptionalJsonBody(c)) ?? {});
    const deps = c.get('deps');
    return c.json(await bulkWriteResource(vendorMapper, getCtx(c), { ...idempotency(deps), logger: deps.logger }, '/vendors', body,
      { create: VendorCreate, update: VendorBulkUpdate }));
  });
}
