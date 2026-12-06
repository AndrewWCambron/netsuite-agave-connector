import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { ApInvoiceCreate } from '../agave/schemas/ap-invoice.js';
import { getCtx, type AppEnv } from '../context.js';
import { apInvoiceMapper } from '../mappers/ap-invoice.js';
import { createResource, listLineItems, showLineItem } from '../services/resources.js';
import { registerReadRoutes } from './read-routes.js';
import { readOptionalJsonBody } from './request.js';

/** Reads (M6) and create (M7). */
export function registerApInvoiceRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/ap-invoices', apInvoiceMapper);
  app.post('/ap-invoices', async (c) => {
    const body = ApInvoiceCreate.parse((await readOptionalJsonBody(c)) ?? {});
    const deps = c.get('deps');
    const { item, replayed } = await createResource(apInvoiceMapper, getCtx(c), { store: deps.idempotency, now: () => deps.now().getTime() }, '/ap-invoices', body);
    if (replayed) c.header('Idempotent-Replayed', 'true');
    return c.json(item, 200);
  });
  app.get('/ap-invoices/:id/line-items', async (c) => {
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    return c.json(await listLineItems(apInvoiceMapper, getCtx(c), c.req.param('id'), query));
  });
  app.get('/ap-invoices/:id/line-items/:lineId', async (c) =>
    c.json(await showLineItem(apInvoiceMapper, getCtx(c), c.req.param('id'), c.req.param('lineId'))));
}
