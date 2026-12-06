import type { Hono } from 'hono';
import { parseListQuery } from '../agave/filters.js';
import { getCtx, type AppEnv } from '../context.js';
import { projectMapper } from '../mappers/project.js';
import { listResource, showResource } from '../services/resources.js';
import { readOptionalJsonBody } from './request.js';

export function registerProjectRoutes(app: Hono<AppEnv>): void {
  app.get('/projects', async (c) => {
    const query = parseListQuery(c.req.queries(), await readOptionalJsonBody(c));
    return c.json(await listResource(projectMapper, getCtx(c), query));
  });
  app.get('/projects/:id', async (c) => c.json(await showResource(projectMapper, getCtx(c), c.req.param('id'))));
}
