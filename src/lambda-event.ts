import type { LambdaEvent } from '@hono/aws-lambda';

/**
 * Agave callers may send filters in a GET body. @hono/aws-lambda would build a web Request with
 * that body, which throws for GET/HEAD, so the body moves to `agaveGetBody` (read by
 * src/routes/request.ts through the `event` binding).
 */
export function liftGetBody(event: LambdaEvent): LambdaEvent {
  const e = event as { requestContext?: { http?: { method?: string } }; httpMethod?: string; body?: string | null; isBase64Encoded?: boolean };
  const method = e.requestContext?.http?.method ?? e.httpMethod;
  if ((method !== 'GET' && method !== 'HEAD') || !e.body) return event;
  const text = e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString('utf8') : e.body;
  return { ...event, body: null, isBase64Encoded: false, agaveGetBody: text } as unknown as LambdaEvent;
}
