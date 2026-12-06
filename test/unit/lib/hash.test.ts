import { describe, expect, it } from 'vitest';
import { constantTimeEqual, sha256Hex, stableJsonHash } from '../../../src/lib/hash.js';

describe('hash', () => {
  it('sha256Hex matches a known value', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('constantTimeEqual compares any lengths', () => {
    expect(constantTimeEqual('a', 'a')).toBe(true);
    expect(constantTimeEqual('a', 'ab')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });
  it('stableJsonHash ignores key order and undefined values', () => {
    expect(stableJsonHash({ a: 1, b: { c: [1, 2], d: undefined } })).toBe(stableJsonHash({ b: { c: [1, 2] }, a: 1 }));
    expect(stableJsonHash({ a: [1, 2] })).not.toBe(stableJsonHash({ a: [2, 1] }));
  });
});
