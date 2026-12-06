import { App } from 'aws-cdk-lib';
import { ConnectorStack } from '../lib/connector-stack.js';

const app = new App();

const stageContext: unknown = app.node.tryGetContext('stage');
const stage = stageContext === 'prod' ? 'prod' : 'dev';
const overrideContext: unknown = app.node.tryGetContext('netsuiteBaseUrlOverride');

// MockNetSuiteStack is added in milestone 10 and will feed its URL into the connector.
new ConnectorStack(app, `NetSuiteAgaveConnector-${stage}`, {
  stage,
  netsuiteBaseUrlOverride: typeof overrideContext === 'string' && overrideContext !== '' ? overrideContext : null,
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
});
