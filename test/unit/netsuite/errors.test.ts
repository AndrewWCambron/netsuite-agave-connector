import { describe, expect, it } from 'vitest';
import { NetSuiteError, parseNetSuiteError } from '../../../src/netsuite/errors.js';

describe('parseNetSuiteError', () => {
  it('reads NetSuite error details', async () => {
    const res = new Response(JSON.stringify({
      type: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.1', title: 'Bad Request', status: 400,
      'o:errorDetails': [{ detail: "Invalid value for field companyName: 'Acme'", 'o:errorCode': 'USER_ERROR', 'o:errorPath': 'companyName' }],
    }), { status: 400, headers: { 'Retry-After': '2' } });
    const err = await parseNetSuiteError(res);
    expect(err).toBeInstanceOf(NetSuiteError);
    expect(err).toMatchObject({ status: 400, code: 'USER_ERROR', path: 'companyName', retryAfter: '2' });
    expect(err.detail).toContain('companyName');
    // The message never carries NetSuite's detail (it can quote record values).
    expect(err.message).toBe('NetSuite responded 400 USER_ERROR');
  });

  it('handles non-JSON bodies', async () => {
    const err = await parseNetSuiteError(new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }));
    expect(err).toMatchObject({ status: 502, code: null, detail: '<html>Bad gateway</html>' });
    const empty = await parseNetSuiteError(new Response(null, { status: 503, statusText: 'Service Unavailable' }));
    expect(empty.detail).toBe('Service Unavailable');
  });
});
