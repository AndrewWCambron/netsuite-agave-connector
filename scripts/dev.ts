import { startMock } from '../mock-netsuite/src/server.js';
import { startLocal } from '../src/local.js';

/** `npm run dev`: mock NetSuite on :4010 and the connector on :3000 in one process. */
await startMock(Number(process.env.MOCK_PORT ?? 4010));
await startLocal(Number(process.env.PORT ?? 3000));
