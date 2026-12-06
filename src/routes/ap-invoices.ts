import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { getCtx, type AppEnv } from '../context.js';
import { apInvoiceMapper } from '../mappers/ap-invoice.js';
import { listLineItems, showLineItem } from '../services/resources.js';
import { registerReadRoutes } from './read-routes.js';
import { readOptionalJsonBody } from './request.js';

/** Reads (M6). POST /ap-invoices arrives in milestone 7. */
export function registerApInvoiceRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/ap-invoices', apInvoiceMapper);
  app.get('/ap-invoices/:id/line-items', async (c) => {
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    return c.json(await listLineItems(apInvoiceMapper, getCtx(c), c.req.param('id'), query));
  });
  app.get('/ap-invoices/:id/line-items/:lineId', async (c) =>
    c.json(await showLineItem(apInvoiceMapper, getCtx(c), c.req.param('id'), c.req.param('lineId'))));
}
