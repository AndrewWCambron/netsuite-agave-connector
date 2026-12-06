import { buildAuthorizationHeader, type NetSuiteCredentials } from '../../../src/netsuite/auth.js';
import { openDb, type Database } from '../../../mock-netsuite/src/db.js';
import { seed } from '../../../mock-netsuite/src/seed.js';
import { createMockApp, loadMockCredentials, type MockOptions } from '../../../mock-netsuite/src/server.js';

export const BASE = 'http://mock.test';
export const NOW_MS = Date.UTC(2026, 11, 6, 12, 0, 0);

export interface MockHarness {
  db: Database;
  credentials: NetSuiteCredentials;
  request: (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; credentials?: NetSuiteCredentials; sign?: boolean }) => Promise<Response>;
  suiteql: (q: string, page?: { limit?: number; offset?: number }, headers?: Record<string, string>) => Promise<Response>;
  setNow: (ms: number) => void;
}

export function createHarness(overrides: Partial<MockOptions> = {}, visibilityDelaySeconds = 0): MockHarness {
  let now = NOW_MS;
  const db = openDb(':memory:', { delaySeconds: () => visibilityDelaySeconds, now: () => now });
  seed(db);
  const credentials = loadMockCredentials();
  const app = createMockApp(db, {
    credentials,
    rate429: 0,
    latencyMs: 0,
    visibilityDelaySeconds,
    now: () => now,
    ...overrides,
  });
  let nonce = 0;

  const request: MockHarness['request'] = (path, init = {}) => {
    const method = init.method ?? 'GET';
    const url = `${BASE}${path}`;
    const headers: Record<string, string> = { ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers };
    if (init.sign !== false) {
      headers.Authorization = buildAuthorizationHeader({
        method, url, credentials: init.credentials ?? credentials, nonce: `n${nonce++}`, timestamp: Math.floor(now / 1000),
      });
    }
    return Promise.resolve(app.request(url, {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }));
  };

  const suiteql: MockHarness['suiteql'] = (q, page = {}, headers = { Prefer: 'transient' }) => {
    const params = new URLSearchParams();
    if (page.limit !== undefined) params.set('limit', String(page.limit));
    if (page.offset !== undefined) params.set('offset', String(page.offset));
    const qs = params.toString();
    return request(`/services/rest/query/v1/suiteql${qs ? `?${qs}` : ''}`, { method: 'POST', body: { q }, headers });
  };

  return { db, credentials, request, suiteql, setNow: (ms) => { now = ms; } };
}

export interface SuiteQLResponse {
  links: Array<{ rel: string; href: string }>;
  count: number;
  hasMore: boolean;
  items: Array<Record<string, string | unknown[]>>;
  offset: number;
  totalResults: number;
}

export interface NsErrorResponse {
  status: number;
  'o:errorDetails': Array<{ detail: string; 'o:errorCode': string }>;
}
