import { createHmac } from 'node:crypto';

/** NetSuite token-based authentication (OAuth 1.0a, HMAC-SHA256). See src/netsuite/CLAUDE.md. */
export interface NetSuiteCredentials {
  accountId: string;
  consumerKey: string;
  consumerSecret: string;
  tokenId: string;
  tokenSecret: string;
}

export interface SignInput {
  method: string;
  url: string;
  credentials: NetSuiteCredentials;
  nonce: string;
  timestamp: number;
}

export const SIGNATURE_METHOD = 'HMAC-SHA256';

/** RFC 3986 percent-encoding: everything except ALPHA / DIGIT / "-" / "." / "_" / "~". */
export function percentEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function decodeFormComponent(s: string): string {
  return decodeURIComponent(s.replace(/\+/g, ' '));
}

/** Splits a URL into the base string URI (RFC 5849 3.4.1.2) and its decoded query parameters. */
function splitUrl(url: string): { baseUri: string; query: Array<[string, string]> } {
  const u = new URL(url);
  const scheme = u.protocol.toLowerCase();
  const defaultPort = (scheme === 'http:' && u.port === '80') || (scheme === 'https:' && u.port === '443') || u.port === '';
  const host = u.hostname.toLowerCase() + (defaultPort ? '' : `:${u.port}`);
  const baseUri = `${scheme}//${host}${u.pathname}`;
  const rawQuery = u.search.startsWith('?') ? u.search.slice(1) : u.search;
  const query: Array<[string, string]> = [];
  if (rawQuery !== '') {
    for (const part of rawQuery.split('&')) {
      if (part === '') continue;
      const eq = part.indexOf('=');
      const key = eq === -1 ? part : part.slice(0, eq);
      const value = eq === -1 ? '' : part.slice(eq + 1);
      query.push([decodeFormComponent(key), decodeFormComponent(value)]);
    }
  }
  return { baseUri, query };
}

/**
 * RFC 5849 3.4.1: METHOD&encode(base URI)&encode(normalized params). Params are every
 * query parameter of `url` plus `oauthParams`; `oauth_signature` and `realm` are excluded.
 */
export function signatureBaseString(method: string, url: string, oauthParams: Record<string, string>): string {
  const { baseUri, query } = splitUrl(url);
  const pairs: Array<[string, string]> = [...query, ...Object.entries(oauthParams)]
    .filter(([k]) => k !== 'oauth_signature' && k !== 'realm')
    .map(([k, v]) => [percentEncode(k), percentEncode(v)]);
  pairs.sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const normalized = pairs.map(([k, v]) => `${k}=${v}`).join('&');
  return `${method.toUpperCase()}&${percentEncode(baseUri)}&${percentEncode(normalized)}`;
}

export function hmacSha256Base64(key: string, text: string): string {
  return createHmac('sha256', key).update(text).digest('base64');
}

export function signingKey(credentials: Pick<NetSuiteCredentials, 'consumerSecret' | 'tokenSecret'>): string {
  return `${percentEncode(credentials.consumerSecret)}&${percentEncode(credentials.tokenSecret)}`;
}

export function oauthParamsFor(input: SignInput): Record<string, string> {
  return {
    oauth_consumer_key: input.credentials.consumerKey,
    oauth_token: input.credentials.tokenId,
    oauth_signature_method: SIGNATURE_METHOD,
    oauth_timestamp: String(input.timestamp),
    oauth_nonce: input.nonce,
    oauth_version: '1.0',
  };
}

export function buildAuthorizationHeader(input: SignInput): string {
  const params = oauthParamsFor(input);
  const signature = hmacSha256Base64(
    signingKey(input.credentials),
    signatureBaseString(input.method, input.url, params),
  );
  const fields = [
    `realm="${percentEncode(input.credentials.accountId)}"`,
    ...Object.entries({ ...params, oauth_signature: signature }).map(([k, v]) => `${k}="${percentEncode(v)}"`),
  ];
  return `OAuth ${fields.join(', ')}`;
}
