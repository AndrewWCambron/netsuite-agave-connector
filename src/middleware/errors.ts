import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError, z } from 'zod';
import type { ErrorBody } from '../agave/schemas/errors.js';
import type { AppEnv } from '../context.js';
import { DeadlineExceededError, NETWORK_ERROR_STATUS, NetSuiteError } from '../netsuite/errors.js';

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

/**
 * Maps a NetSuite failure to the caller-facing error (docs/architecture.md, Errors).
 * Retryable statuses only reach here after withRetry gave up.
 */
export function fromNetSuiteError(err: NetSuiteError): ApiError {
  if (err.status === 401 || err.status === 403) {
    return new ApiError(401, 'netsuite_auth_failed', 'NetSuite rejected the account credentials', err.detail || undefined);
  }
  if (err.status === 404) return new ApiError(404, 'not_found', 'Record not found in NetSuite');
  if (err.status === 429 || err.status >= 500 || err.status === NETWORK_ERROR_STATUS) {
    return new ApiError(503, 'netsuite_unavailable', 'NetSuite is busy or unavailable; retry later');
  }
  return new ApiError(400, 'netsuite_rejected', 'NetSuite rejected the request', err.detail || undefined);
}

/** Any thrown error → the caller-facing ApiError (unknown errors become a bare 500). */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return new ApiError(400, 'invalid_request', z.prettifyError(err));
  if (err instanceof HTTPException) {
    return new ApiError(err.status, err.status === 401 ? 'unauthorized' : 'invalid_request', err.message || 'Request failed');
  }
  if (err instanceof NetSuiteError) return fromNetSuiteError(err);
  if (err instanceof DeadlineExceededError) {
    return new ApiError(504, 'timeout', 'The request would exceed the time budget; request a smaller page');
  }
  return new ApiError(500, 'internal_error', 'Internal server error');
}

export function errorHandler(err: Error, c: Context<AppEnv>): Response {
  const apiError = toApiError(err);
  if (apiError.status >= 500) {
    // err.message is safe to log: NetSuiteError keeps NetSuite's detail out of its message.
    c.get('deps')?.logger.error('request_failed', {
      method: c.req.method,
      path: c.req.path,
      status: apiError.status,
      code: apiError.code,
      error: err.name,
      ...(err instanceof NetSuiteError ? { netsuiteStatus: err.status, netsuiteCode: err.code } : { message: err.message }),
    });
  }
  return c.json(apiError.toBody(), apiError.status as ContentfulStatusCode);
}

export function notFoundHandler(c: Context<AppEnv>): Response {
  return c.json(new ApiError(404, 'not_found', `No route for ${c.req.method} ${c.req.path}`).toBody(), 404);
}
