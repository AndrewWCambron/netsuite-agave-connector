import { describe, expect, it } from 'vitest';
import { AGAVE_ID_NAMESPACE, createIdContext, parseRawId, resolveId, toAgaveId, uuidv5 } from '../../../src/agave/ids.js';
import { ApiError } from '../../../src/middleware/errors.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

describe('uuidv5', () => {
  it('matches known RFC 4122 v5 values', () => {
    // Python: uuid.uuid5(uuid.NAMESPACE_DNS, 'python.org')
    expect(uuidv5('python.org', DNS_NAMESPACE)).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
    // Python: uuid.uuid5(uuid.NAMESPACE_DNS, 'www.example.com')
    expect(uuidv5('www.example.com', DNS_NAMESPACE)).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });
});

describe('toAgaveId', () => {
  it('is stable and depends on account, object type and NetSuite ID', () => {
    const a = toAgaveId('acct1', 'vendor', '101');
    expect(a).toBe(uuidv5('acct1:vendor:101', AGAVE_ID_NAMESPACE));
    expect(toAgaveId('acct1', 'vendor', '101')).toBe(a);
    expect(new Set([a, toAgaveId('acct2', 'vendor', '101'), toAgaveId('acct1', 'project', '101'), toAgaveId('acct1', 'vendor', '102')]).size).toBe(4);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('parseRawId', () => {
  it('accepts Agave UUIDs and source_id:<n>', () => {
    expect(parseRawId('886313E1-3B8A-5372-9B90-0C9AEE199E5D')).toEqual({ kind: 'agave', agaveId: '886313e1-3b8a-5372-9b90-0c9aee199e5d' });
    expect(parseRawId('source_id:3404938')).toEqual({ kind: 'source', netsuiteId: '3404938' });
  });

  it('rejects everything else with 400', () => {
    for (const raw of ['101', 'source_id:', 'source_id:abc', "source_id:1' OR '1'='1", 'source_id:1 ', 'not-a-uuid', '']) {
      expect(() => parseRawId(raw)).toThrow(ApiError);
      try { parseRawId(raw); } catch (e) { expect((e as ApiError).status).toBe(400); }
    }
  });
});

describe('IdContext and resolveId', () => {
  it('queues computed IDs, writes them on flush and resolves them back', async () => {
    const store = memoryIdMapStore();
    const ids = createIdContext('acct1', store);
    const id = ids.agaveId('vendor', '101');
    expect(ids.agaveId('vendor', null)).toBeNull();
    expect(store.size()).toBe(0);
    // Resolvable before flush (same request) and after (later requests).
    await expect(resolveId({ ids }, 'vendor', id as string)).resolves.toBe('101');
    await ids.flush();
    expect(store.size()).toBe(1);
    const later = createIdContext('acct1', store);
    await expect(resolveId({ ids: later }, 'vendor', id as string)).resolves.toBe('101');
    await expect(resolveId({ ids: later }, 'vendor', 'source_id:7')).resolves.toBe('7');
  });

  it('404s for unknown IDs, other object types and other accounts', async () => {
    const store = memoryIdMapStore();
    const ids = createIdContext('acct1', store);
    const id = ids.agaveId('vendor', '101') as string;
    await ids.flush();
    await expect(resolveId({ ids }, 'project', id)).rejects.toMatchObject({ status: 404 });
    await expect(resolveId({ ids: createIdContext('acct2', store) }, 'vendor', id)).rejects.toMatchObject({ status: 404 });
    await expect(resolveId({ ids }, 'vendor', toAgaveId('acct1', 'vendor', '999'))).rejects.toMatchObject({ status: 404 });
  });
});
