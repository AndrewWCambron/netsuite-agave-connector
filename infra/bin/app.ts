import { App } from 'aws-cdk-lib';
import { ConnectorStack } from '../lib/connector-stack.js';
import { MockNetSuiteStack } from '../lib/mock-stack.js';

const app = new App();

const stageContext: unknown = app.node.tryGetContext('stage');
const stage = stageContext === 'prod' ? 'prod' : 'dev';
const overrideContext: unknown = app.node.tryGetContext('netsuiteBaseUrlOverride');
const override = typeof overrideContext === 'string' && overrideContext !== '' ? overrideContext : null;
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION };

// dev without an explicit override = the demo: deploy mock NetSuite and point the connector at it.
const mock = stage === 'dev' && override === null ? new MockNetSuiteStack(app, `MockNetSuite-${stage}`, { env }) : null;

new ConnectorStack(app, `NetSuiteAgaveConnector-${stage}`, {
  stage,
  netsuiteBaseUrlOverride: override ?? mock?.url ?? null,
  env,
});
