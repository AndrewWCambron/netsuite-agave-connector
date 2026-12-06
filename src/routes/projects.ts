import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';
import { projectMapper } from '../mappers/project.js';
import { registerReadRoutes } from './read-routes.js';

/** Reads (M4). */
export function registerProjectRoutes(app: Hono<AppEnv>): void {
  registerReadRoutes(app, '/projects', projectMapper);
}
