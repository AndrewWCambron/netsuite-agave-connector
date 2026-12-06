import type { Context } from 'hono';
import type { Readable } from 'node:stream';
import type { AppEnv } from '../context.js';
import { ApiError } from '../middleware/errors.js';

/** Largest GET body accepted (filters and order_by only). */
export const MAX_GET_BODY_BYTES = 64 * 1024;

/**
 * Agave callers may send filters in a GET body, which a web Request cannot carry. The runtimes
 * keep it for us: src/handler.ts moves a Lambda GET body to `event.agaveGetBody`, and on Node
 * (src/local.ts, tests) the raw IncomingMessage is still readable as `incoming`.
 */
async function rawGetBody(c: Context<AppEnv>): Promise<string> {
  const env = (c.env ?? {}) as AppEnv['Bindings'];
  if (typeof env.event?.agaveGetBody === 'string') return env.event.agaveGetBody;
  const incoming = env.incoming as (Readable & { readableEnded?: boolean }) | undefined;
  if (!incoming || incoming.readableEnded) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_GET_BODY_BYTES) throw new ApiError(400, 'invalid_request', 'Request body is too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The JSON body of the request, or undefined when there is none (any method). */
export async function readOptionalJsonBody(c: Context<AppEnv>): Promise<unknown> {
  const text = c.req.method === 'GET' || c.req.method === 'HEAD' ? await rawGetBody(c) : await c.req.text();
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Request body is not valid JSON');
  }
}
