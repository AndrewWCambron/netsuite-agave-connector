import type { LambdaEvent } from '@hono/aws-lambda';
import { describe, expect, it } from 'vitest';
import { liftGetBody } from '../../src/lambda-event.js';

const event = (method: string, body: string | null, isBase64Encoded = false) =>
  ({ version: '2.0', rawPath: '/vendors', requestContext: { http: { method } }, body, isBase64Encoded }) as unknown as LambdaEvent;

describe('liftGetBody', () => {
  it('moves a GET body out of the event', () => {
    const lifted = liftGetBody(event('GET', '{"filters":[]}')) as unknown as Record<string, unknown>;
    expect(lifted).toMatchObject({ body: null, agaveGetBody: '{"filters":[]}', isBase64Encoded: false });
  });

  it('decodes base64 GET bodies', () => {
    const lifted = liftGetBody(event('GET', Buffer.from('{"a":1}').toString('base64'), true)) as unknown as Record<string, unknown>;
    expect(lifted.agaveGetBody).toBe('{"a":1}');
  });

  it('leaves POST bodies and bodiless GETs alone', () => {
    const post = event('POST', '{"a":1}');
    expect(liftGetBody(post)).toBe(post);
    const get = event('GET', null);
    expect(liftGetBody(get)).toBe(get);
  });
});
