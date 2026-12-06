import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError, z } from 'zod';
import type { ErrorBody } from '../agave/schemas/errors.js';
import type { AppEnv } from '../app.js';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly sourceError?: string;

  constructor(status: number, code: string, message: string, sourceError?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (sourceError !== undefined) this.sourceError = sourceError;
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.sourceError !== undefined ? { source_error: this.sourceError } : {}),
      },
    };
  }
}

function toApiError(err: Error): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return new ApiError(400, 'invalid_request', z.prettifyError(err));
  if (err instanceof HTTPException) {
    return new ApiError(err.status, err.status === 401 ? 'unauthorized' : 'invalid_request', err.message || 'Request failed');
  }
  // NetSuiteError handling (fromNetSuiteError) is added with the NetSuite client in milestone 3.
  return new ApiError(500, 'internal_error', 'Internal server error');
}

export function errorHandler(err: Error, c: Context<AppEnv>): Response {
  const apiError = toApiError(err);
  if (apiError.status >= 500) {
    c.get('deps')?.logger.error('unhandled_error', {
      method: c.req.method,
      path: c.req.path,
      status: apiError.status,
      error: err.name,
      message: err.message,
    });
  }
  return c.json(apiError.toBody(), apiError.status as ContentfulStatusCode);
}

export function notFoundHandler(c: Context<AppEnv>): Response {
  return c.json(new ApiError(404, 'not_found', `No route for ${c.req.method} ${c.req.path}`).toBody(), 404);
}
