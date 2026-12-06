import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('applies local defaults', () => {
    expect(loadConfig({})).toEqual({
      stage: 'local',
      idMapTable: 'agave-id-map',
      idempotencyTable: 'agave-idempotency',
      accountsTable: 'agave-accounts',
      netsuiteBaseUrlOverride: null,
      changeQueryOverlapMinutes: 5,
      requestBudgetMs: 25000,
      netsuiteMaxConcurrency: 4,
      supportedApiVersions: ['2021-11-21'],
    });
  });

  it('reads overrides and treats empty strings as unset', () => {
    const c = loadConfig({ STAGE: 'dev', NETSUITE_BASE_URL_OVERRIDE: '', CHANGE_QUERY_OVERLAP_MINUTES: '10', SUPPORTED_API_VERSIONS: 'a, b' });
    expect(c.stage).toBe('dev');
    expect(c.netsuiteBaseUrlOverride).toBeNull();
    expect(c.changeQueryOverlapMinutes).toBe(10);
    expect(c.supportedApiVersions).toEqual(['a', 'b']);
  });

  it('rejects invalid values', () => {
    expect(() => loadConfig({ STAGE: 'staging' })).toThrow(/Invalid configuration/);
    expect(() => loadConfig({ REQUEST_BUDGET_MS: '60000' })).toThrow(/Invalid configuration/);
  });
});
