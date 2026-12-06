import { handle, type APIGatewayProxyResult, type LambdaContext, type LambdaEvent } from '@hono/aws-lambda';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';

// Real dependencies are created once per cold start. This is the only module that holds clients.
const config = loadConfig();
const logger = createLogger({ service: 'netsuite-agave-connector', stage: config.stage });
const app = createApp({ config, logger, now: () => new Date() });

export const handler: (event: LambdaEvent, context: LambdaContext) => Promise<APIGatewayProxyResult> = handle(app);
