/**
 * `npm run collection`: runs the in-scope requests of Agave's Postman collection with Newman
 * (postman/in-scope.json) and checks each against its expected outcome.
 *
 * By default it starts mock NetSuite and the connector in this process (the e2e stack). To run
 * against a deployed connector, set COLLECTION_URL, COLLECTION_CLIENT_ID, COLLECTION_CLIENT_SECRET
 * and COLLECTION_ACCOUNT_TOKEN.
 */
import { readFileSync } from 'node:fs';
import newman, { type NewmanRunSummary } from 'newman';
import { HEADERS, startStack, type Stack } from '../test/e2e/setup.js';

interface ScopeRequest { folder: string; name: string; expect: 'pass' | 'mismatch'; status: number; reason?: string }
interface Scope { collection: string; variables: Record<string, string>; requests: ScopeRequest[] }
interface CollectionItem { name: string; item?: CollectionItem[]; [k: string]: unknown }
interface Collection { item: CollectionItem[]; [k: string]: unknown }

const keyOf = (folder: string, name: string): string => `${folder}/${name}`;

/** The collection with only the in-scope requests, keeping folders and collection-level scripts. */
export function filterCollection(collection: Collection, keys: Set<string>): { collection: Collection; found: Set<string> } {
  const found = new Set<string>();
  const walk = (items: CollectionItem[], path: string): CollectionItem[] =>
    items.flatMap((it) => {
      if (Array.isArray(it.item)) {
        const children = walk(it.item, path === '' ? it.name : `${path}/${it.name}`);
        return children.length > 0 ? [{ ...it, item: children }] : [];
      }
      const key = keyOf(path, it.name);
      if (!keys.has(key)) return [];
      found.add(key);
      return [it];
    });
  return { collection: { ...collection, item: walk(collection.item, '') }, found };
}

function runNewman(options: newman.NewmanRunOptions): Promise<NewmanRunSummary> {
  return new Promise((resolve, reject) => {
    newman.run(options, (err, summary) => (err ? reject(err) : resolve(summary)));
  });
}

async function main(): Promise<number> {
  const scope = JSON.parse(readFileSync('postman/in-scope.json', 'utf8')) as Scope;
  const keys = new Set(scope.requests.map((r) => keyOf(r.folder, r.name)));
  const { collection, found } = filterCollection(JSON.parse(readFileSync(scope.collection, 'utf8')) as Collection, keys);
  const missing = [...keys].filter((k) => !found.has(k));
  if (missing.length > 0) {
    console.error(`Not in the collection: ${missing.join(', ')}`);
    return 1;
  }

  let stack: Stack | null = null;
  let target: { url: string; clientId: string; clientSecret: string; accountToken: string };
  if (process.env.COLLECTION_URL) {
    target = {
      url: process.env.COLLECTION_URL.replace(/\/+$/, ''),
      clientId: process.env.COLLECTION_CLIENT_ID ?? '',
      clientSecret: process.env.COLLECTION_CLIENT_SECRET ?? '',
      accountToken: process.env.COLLECTION_ACCOUNT_TOKEN ?? '',
    };
  } else {
    stack = await startStack();
    target = { url: stack.url, clientId: HEADERS['Client-Id'], clientSecret: HEADERS['Client-Secret'], accountToken: HEADERS['Account-Token'] };
  }

  try {
    const values = Object.entries({
      ...scope.variables,
      domain: target.url, client_id: target.clientId, client_secret: target.clientSecret, account_token: target.accountToken,
    }).map(([key, value]) => ({ key, value, type: 'text', enabled: true }));
    const summary = await runNewman({
      collection: collection as never,
      environment: { name: 'connector', values } as never,
      reporters: [],
      timeoutRequest: 30_000,
    });

    const expected = new Map(scope.requests.map((r) => [r.name, r]));
    const rows: string[] = [];
    let failures = 0;
    const seen = new Set<string>();
    for (const ex of summary.run.executions) {
      const name = ex.item.name;
      seen.add(name);
      const want = expected.get(name);
      const status = ex.response?.code ?? 0;
      const failed = (ex.assertions ?? []).filter((a) => a.error).map((a) => a.assertion);
      let ok: boolean;
      let note = '';
      if (status >= 500 || status === 0) {
        ok = false;
        note = 'server error or no response';
      } else if (!want) {
        ok = false;
        note = 'not in in-scope.json';
      } else if (status !== want.status) {
        ok = false;
        note = `expected ${want.status}`;
      } else if (want.expect === 'pass' && failed.length > 0) {
        ok = false;
        note = `collection tests failed: ${failed.join('; ')}`;
      } else {
        ok = true;
        note = want.expect === 'mismatch' ? `expected mismatch: ${want.reason ?? ''}` : `${(ex.assertions ?? []).length} collection tests passed`;
      }
      if (!ok) failures++;
      rows.push(`${ok ? 'PASS' : 'FAIL'}  ${String(status).padEnd(3)}  ${ex.request.method.padEnd(6)} ${name}  (${note})`);
    }
    for (const r of scope.requests) {
      if (!seen.has(r.name)) {
        failures++;
        rows.push(`FAIL  ---  ${r.name}  (did not run)`);
      }
    }
    console.log(rows.join('\n'));
    const passed = scope.requests.length - failures;
    console.log(`\n${passed}/${scope.requests.length} requests as expected against ${process.env.COLLECTION_URL ? target.url : 'the local stack'}`);
    return failures === 0 ? 0 : 1;
  } finally {
    await stack?.close();
  }
}

process.exitCode = await main();
