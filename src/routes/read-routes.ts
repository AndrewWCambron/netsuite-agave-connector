import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { getCtx, type AppEnv } from '../context.js';
import type { AccountSettings, Mapper } from '../mappers/types.js';
import { ApiError } from '../middleware/errors.js';
import { listResource, showResource } from '../services/resources.js';
import { readOptionalJsonBody } from './request.js';

/**
 * A fixed mapper, or one chosen from the account's settings (cost codes). A null mapper means the
 * object isn't configured for this account: lists are empty and shows are 404.
 */
export type MapperSource<A> = Mapper<unknown, A> | ((settings: AccountSettings) => Mapper<unknown, A> | null);

/** GET <path> (list) and GET <path>/:id (show). */
export function registerReadRoutes<A>(app: Hono<AppEnv>, path: string, source: MapperSource<A>): void {
  const mapperFor = (settings: AccountSettings): Mapper<unknown, A> | null => (typeof source === 'function' ? source(settings) : source);

  app.get(path, async (c) => {
    const ctx = getCtx(c);
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    const mapper = mapperFor(ctx.settings);
    return c.json(mapper === null ? [] : await listResource(mapper, ctx, query));
  });
  app.get(`${path}/:id`, async (c) => {
    const ctx = getCtx(c);
    const mapper = mapperFor(ctx.settings);
    if (mapper === null) throw new ApiError(404, 'not_found', `No ${path.slice(1)} are configured for this account`);
    return c.json(await showResource(mapper, ctx, c.req.param('id')));
  });
}
