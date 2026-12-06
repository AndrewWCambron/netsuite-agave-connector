import { describe, expect, it } from 'vitest';
import { decimalOrNull } from '../../../src/mappers/shared.js';
import { AccountSettingsSchema } from '../../../src/store/accounts.js';

describe('decimalOrNull', () => {
  it('normalizes NetSuite number text', () => {
    expect(decimalOrNull('18.5')).toBe('18.5');
    expect(decimalOrNull('-.25')).toBe('-0.25');
    expect(decimalOrNull('')).toBeNull();
    expect(decimalOrNull('1.2E-4')).toBeNull();
  });
});

describe('AccountSettingsSchema', () => {
  const base = {
    subsidiaryId: '1', timeZone: 'UTC', costCodeDesign: 'custom_segment', costCodeSegmentId: 'cseg_cost_code', costTypeSegmentId: null,
    retainageAccountId: '4', defaultJobCostAccountId: '5', costTypeAccounts: {}, subcontractFormId: null, paymentMethodField: null,
  };
  it('requires a cost code segment for custom_segment only', () => {
    expect(AccountSettingsSchema.safeParse(base).success).toBe(true);
    expect(AccountSettingsSchema.safeParse({ ...base, costCodeSegmentId: null }).success).toBe(false);
    expect(AccountSettingsSchema.safeParse({ ...base, costCodeSegmentId: null, costCodeDesign: 'project_task' }).success).toBe(true);
  });
  it('rejects segment IDs that are not plain identifiers', () => {
    expect(AccountSettingsSchema.safeParse({ ...base, costCodeSegmentId: 'x s; DROP' }).success).toBe(false);
  });
});
