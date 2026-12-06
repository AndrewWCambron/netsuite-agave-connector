import { describe, expect, it } from 'vitest';
import { utcToZone } from '../../../src/lib/time.js';

describe('utcToZone', () => {
  it('converts across DST boundaries', () => {
    expect(utcToZone('2026-03-08T09:59:59Z', 'America/Los_Angeles')).toBe('2026-03-08 01:59:59');
    expect(utcToZone('2026-03-08T10:00:00Z', 'America/Los_Angeles')).toBe('2026-03-08 03:00:00');
    expect(utcToZone('2026-11-01T08:30:00Z', 'America/Los_Angeles')).toBe('2026-11-01 01:30:00');
    expect(utcToZone('2026-11-01T09:30:00Z', 'America/Los_Angeles')).toBe('2026-11-01 01:30:00');
  });

  it('treats date-only and zone-less input as UTC and uses 00 for midnight', () => {
    expect(utcToZone('2026-12-06', 'UTC')).toBe('2026-12-06 00:00:00');
    expect(utcToZone('2026-12-06T07:00', 'Asia/Tokyo')).toBe('2026-12-06 16:00:00');
  });
});
