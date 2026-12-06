import { describe, expect, it } from 'vitest';
import { Semaphore, semaphoreFor } from '../../../src/netsuite/semaphore.js';

describe('Semaphore', () => {
  it('never runs more than max at once and releases on failure', async () => {
    const s = new Semaphore(2);
    let peak = 0;
    const task = (fail: boolean) => s.run(async () => {
      peak = Math.max(peak, s.inFlight);
      await new Promise((r) => setTimeout(r, 5));
      if (fail) throw new Error('x');
      return 1;
    });
    const results = await Promise.allSettled([task(false), task(true), task(false), task(false), task(true)]);
    expect(peak).toBe(2);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(s.inFlight).toBe(0);
  });

  it('shares one semaphore per account', () => {
    expect(semaphoreFor('A1', 4)).toBe(semaphoreFor('A1', 4));
    expect(semaphoreFor('A1', 4)).not.toBe(semaphoreFor('B2', 4));
  });
});
