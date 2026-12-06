import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/lib/logger.js';

describe('createLogger', () => {
  it('writes JSON lines with base fields and drops record data at any depth', () => {
    const lines: string[] = [];
    const logger = createLogger({ service: 's' }, (l) => lines.push(l));
    logger.info('netsuite_call', {
      accountId: 'a1',
      body: { companyname: 'Acme' },
      nested: { row: { id: '1' }, count: 3, items: [{ source_data: 'x', id: '2' }] },
    });
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({ service: 's', level: 'info', event: 'netsuite_call', accountId: 'a1' });
    expect(entry).not.toHaveProperty('body');
    expect(entry.nested).toEqual({ count: 3, items: [{ id: '2' }] });
  });
});
