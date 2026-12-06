/** Limits in-flight NetSuite calls; NetSuite enforces a per-account concurrency limit. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error('Semaphore max must be a positive integer');
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  get inFlight(): number {
    return this.active;
  }
}

const semaphores = new Map<string, Semaphore>();

/** One semaphore per NetSuite account per Lambda instance; the first max wins. */
export function semaphoreFor(accountId: string, max: number): Semaphore {
  let s = semaphores.get(accountId);
  if (!s) {
    s = new Semaphore(max);
    semaphores.set(accountId, s);
  }
  return s;
}
