import { describe, expect, it } from 'vitest';
import {
  buildAuthorizationHeader,
  hmacSha256Base64,
  percentEncode,
  signatureBaseString,
  signingKey,
} from '../../../src/netsuite/auth.js';

describe('percentEncode', () => {
  it('follows RFC 3986', () => {
    expect(percentEncode("a b!'()*~-._")).toBe('a%20b%21%27%28%29%2A~-._');
    expect(percentEncode('é')).toBe('%C3%A9');
  });
});

describe('signatureBaseString', () => {
  it('matches the RFC 5849 section 3.4.1.1 example', () => {
    // The RFC's example sends c2 and a3="2 q" in a form body; here they are passed as extra params.
    const base = signatureBaseString('post', 'http://EXAMPLE.COM:80/request?b5=%3D%253D&a3=a&c%40=&a2=r%20b', {
      oauth_consumer_key: '9djdj82h48djs9d2',
      oauth_token: 'kkk9d7dh3k39sjv7',
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: '137131201',
      oauth_nonce: '7d8f3e4a',
      oauth_signature: 'ignored',
      realm: 'ignored',
      c2: '',
      a3: '2 q',
    });
    expect(base).toBe(
      'POST&http%3A%2F%2Fexample.com%2Frequest&a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26oauth_token%3Dkkk9d7dh3k39sjv7',
    );
  });

  it('includes limit and offset query parameters', () => {
    const base = signatureBaseString('POST', 'https://123456.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=10&offset=20', {
      oauth_nonce: 'n',
    });
    expect(base).toBe(
      'POST&https%3A%2F%2F123456.suitetalk.api.netsuite.com%2Fservices%2Frest%2Fquery%2Fv1%2Fsuiteql&limit%3D10%26oauth_nonce%3Dn%26offset%3D20',
    );
  });
});

describe('hmacSha256Base64', () => {
  it('matches RFC 4231 test case 2', () => {
    const expectedHex = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';
    expect(hmacSha256Base64('Jefe', 'what do ya want for nothing?')).toBe(Buffer.from(expectedHex, 'hex').toString('base64'));
  });
});

describe('buildAuthorizationHeader', () => {
  const credentials = { accountId: 'TSTDRV123', consumerKey: 'ck', consumerSecret: 'cs&x', tokenId: 'tk', tokenSecret: 'ts' };

  it('builds a deterministic header with every oauth field', () => {
    const header = buildAuthorizationHeader({
      method: 'POST',
      url: 'https://tstdrv123.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=5&offset=0',
      credentials,
      nonce: 'abc',
      timestamp: 1700000000,
    });
    expect(header).toMatch(/^OAuth realm="TSTDRV123", oauth_consumer_key="ck", oauth_token="tk", oauth_signature_method="HMAC-SHA256", oauth_timestamp="1700000000", oauth_nonce="abc", oauth_version="1.0", oauth_signature="[^"]+"$/);

    const expected = hmacSha256Base64(
      signingKey(credentials),
      signatureBaseString('POST', 'https://tstdrv123.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=5&offset=0', {
        oauth_consumer_key: 'ck', oauth_token: 'tk', oauth_signature_method: 'HMAC-SHA256',
        oauth_timestamp: '1700000000', oauth_nonce: 'abc', oauth_version: '1.0',
      }),
    );
    expect(header).toContain(`oauth_signature="${percentEncode(expected)}"`);
  });

  it('encodes secrets in the signing key', () => {
    expect(signingKey(credentials)).toBe('cs%26x&ts');
  });
});
