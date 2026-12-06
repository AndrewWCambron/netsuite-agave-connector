import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { getCtx, type AppEnv } from '../context.js';
import { apPaymentMapper } from '../mappers/ap-payment.js';
import { listLineItems, showLineItem } from '../services/resources.js';
import { registerReadRoutes } from './read-routes.js';
import { readOptionalJsonBody } from './request.js';

/** Reads (M9). */
export function registerApPaymentRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/ap-payments', (settings) => apPaymentMapper(settings));
  app.get('/ap-payments/:id/line-items', async (c) => {
    const ctx = getCtx(c);
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    return c.json(await listLineItems(apPaymentMapper(ctx.settings), ctx, c.req.param('id'), query));
  });
  app.get('/ap-payments/:id/line-items/:lineId', async (c) => {
    const ctx = getCtx(c);
    return c.json(await showLineItem(apPaymentMapper(ctx.settings), ctx, c.req.param('id'), c.req.param('lineId')));
  });
}
