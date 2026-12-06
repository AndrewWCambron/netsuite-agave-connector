import { describe, expect, it } from 'vitest';
import { dateOnly, minusMinutes, utcToZone, zoneToUtc } from '../../../src/lib/time.js';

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

describe('zoneToUtc', () => {
  it('converts local wall time to UTC, including DST changes', () => {
    expect(zoneToUtc('2026-12-01 14:00:00', 'America/Los_Angeles')).toBe('2026-12-01T22:00:00Z');
    expect(zoneToUtc('2026-07-01 14:00:00', 'America/Los_Angeles')).toBe('2026-07-01T21:00:00Z');
    expect(zoneToUtc('2026-03-08 03:30:00', 'America/Los_Angeles')).toBe('2026-03-08T10:30:00Z');
    // Fall back: 01:30 happens twice; the earlier (PDT) instant is used.
    expect(zoneToUtc('2026-11-01 01:30:00', 'America/Los_Angeles')).toBe('2026-11-01T08:30:00Z');
    expect(zoneToUtc('2026-12-06', 'Asia/Tokyo')).toBe('2026-12-05T15:00:00Z');
  });

  it('round-trips with utcToZone', () => {
    for (const iso of ['2026-01-15T03:04:05Z', '2026-06-30T23:59:59Z', '2026-11-01T09:30:00Z']) {
      expect(zoneToUtc(utcToZone(iso, 'America/New_York'), 'America/New_York')).toBe(iso);
    }
  });

  it('rejects malformed input', () => {
    expect(() => zoneToUtc('12/01/2026', 'UTC')).toThrow(RangeError);
  });
});

describe('minusMinutes and dateOnly', () => {
  it('works on ISO strings', () => {
    expect(minusMinutes('2026-12-01T00:03:00Z', 5)).toBe('2026-11-30T23:58:00Z');
    expect(dateOnly('2026-12-01T22:00:00Z')).toBe('2026-12-01');
    expect(dateOnly('2026-12-01 14:00:00')).toBe('2026-12-01');
  });
});
