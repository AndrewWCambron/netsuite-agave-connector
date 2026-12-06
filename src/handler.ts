import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { handle, type APIGatewayProxyResult, type LambdaContext, type LambdaEvent } from '@hono/aws-lambda';
import { createApp, netsuiteFactoryFor } from './app.js';
import { liftGetBody } from './lambda-event.js';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { dynamoAccountStore } from './store/accounts.js';
import { dynamoIdempotencyStore } from './store/idempotency.js';
import { dynamoIdMapStore } from './store/id-map.js';
import { secretsManagerStore } from './store/secrets.js';

// Real dependencies are created once per cold start. This is the only module that holds clients.
const config = loadConfig();
const logger = createLogger({ service: 'netsuite-agave-connector', stage: config.stage });
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const app = createApp({
  config,
  logger,
  accounts: dynamoAccountStore(doc, config.accountsTable),
  secrets: secretsManagerStore(new SecretsManagerClient({})),
  idMap: dynamoIdMapStore(doc, config.idMapTable),
  idempotency: dynamoIdempotencyStore(doc, config.idempotencyTable),
  netsuiteFactory: netsuiteFactoryFor(config, logger),
  now: () => new Date(),
});

const honoHandler = handle(app);

export const handler = (event: LambdaEvent, context: LambdaContext): Promise<APIGatewayProxyResult> =>
  honoHandler(liftGetBody(event), context);
