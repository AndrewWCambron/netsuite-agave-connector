import { netsuiteFactoryFor, type Deps } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createLogger } from '../../src/lib/logger.js';
import { memoryAccountStore } from '../../src/store/accounts.js';
import { memoryIdMapStore } from '../../src/store/id-map.js';
import { memoryIdempotencyStore } from '../../src/store/idempotency.js';
import { memorySecretStore } from '../../src/store/secrets.js';

/** Deps with in-memory stores and a silent logger; override any part. */
export function testDeps(overrides: Partial<Deps> = {}, logs: string[] = []): Deps {
  const config = overrides.config ?? loadConfig({});
  const logger = overrides.logger ?? createLogger({}, (l) => logs.push(l));
  return {
    config,
    logger,
    accounts: memoryAccountStore(),
    secrets: memorySecretStore({}),
    idMap: memoryIdMapStore(),
    idempotency: memoryIdempotencyStore(),
    netsuiteFactory: netsuiteFactoryFor(config, logger),
    now: () => new Date(0),
    ...overrides,
  };
}
