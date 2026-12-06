import type { Context } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import {
  hmacSha256Base64,
  SIGNATURE_METHOD,
  signatureBaseString,
  signingKey,
  type NetSuiteCredentials,
} from '../../src/netsuite/auth.js';

/** Accepts timestamps within this many seconds of the mock's clock. */
export const TIMESTAMP_WINDOW_SECONDS = 300;

function parseAuthorization(header: string): Record<string, string> | null {
  if (!header.startsWith('OAuth ')) return null;
  const params: Record<string, string> = {};
  const re = /([A-Za-z0-9_]+)="([^"]*)"/g;
  for (const m of header.slice(6).matchAll(re)) {
    const [, key, value] = m;
    if (key === undefined || value === undefined) continue;
    try {
      params[key] = decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return params;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Checks the request's OAuth 1.0a HMAC-SHA256 signature independently of the client:
 * parses the header the client sent, rebuilds the base string from the URL the mock
 * actually received, and compares in constant time.
 */
export function verifyOAuth(c: Context, credentials: NetSuiteCredentials, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const header = c.req.header('Authorization');
  if (header === undefined) return false;
  const params = parseAuthorization(header);
  if (params === null) return false;

  const { realm, oauth_signature: signature, ...oauthParams } = params;
  if (realm !== credentials.accountId) return false;
  if (oauthParams.oauth_consumer_key !== credentials.consumerKey) return false;
  if (oauthParams.oauth_token !== credentials.tokenId) return false;
  if (oauthParams.oauth_signature_method !== SIGNATURE_METHOD) return false;
  if (oauthParams.oauth_version !== undefined && oauthParams.oauth_version !== '1.0') return false;
  if (oauthParams.oauth_nonce === undefined || oauthParams.oauth_nonce === '') return false;
  const timestamp = Number(oauthParams.oauth_timestamp);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > TIMESTAMP_WINDOW_SECONDS) return false;
  if (signature === undefined) return false;

  const expected = hmacSha256Base64(signingKey(credentials), signatureBaseString(c.req.method, c.req.url, oauthParams));
  return safeEqual(signature, expected);
}
