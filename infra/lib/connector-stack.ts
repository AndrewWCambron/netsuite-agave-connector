import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export interface ConnectorStackProps extends StackProps {
  stage: 'dev' | 'prod';
  /** Mock NetSuite URL for the demo deployment; null means real NetSuite. */
  netsuiteBaseUrlOverride: string | null;
}

export class ConnectorStack extends Stack {
  constructor(scope: Construct, id: string, props: ConnectorStackProps) {
    super(scope, id, props);

    // Demo stacks are deployed and destroyed; tables hold only IDs and settings.
    const removalPolicy = props.stage === 'prod' ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    const idMapTable = new Table(this, 'IdMapTable', {
      partitionKey: { name: 'agaveId', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy,
    });

    const idempotencyTable = new Table(this, 'IdempotencyTable', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      removalPolicy,
    });

    const accountsTable = new Table(this, 'AccountsTable', {
      partitionKey: { name: 'accountTokenHash', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy,
    });

    const logGroup = new LogGroup(this, 'ConnectorLogs', {
      retention: RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const fn = new NodejsFunction(this, 'ConnectorFunction', {
      entry: path.join(repoRoot, 'src/handler.ts'),
      handler: 'handler',
      projectRoot: repoRoot,
      depsLockFilePath: path.join(repoRoot, 'package-lock.json'),
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 1024,
      timeout: Duration.seconds(28),
      logGroup,
      environment: {
        STAGE: props.stage,
        ID_MAP_TABLE: idMapTable.tableName,
        IDEMPOTENCY_TABLE: idempotencyTable.tableName,
        ACCOUNTS_TABLE: accountsTable.tableName,
        NETSUITE_BASE_URL_OVERRIDE: props.netsuiteBaseUrlOverride ?? '',
        CHANGE_QUERY_OVERLAP_MINUTES: '5',
        REQUEST_BUDGET_MS: '25000',
        NETSUITE_MAX_CONCURRENCY: '4',
        SUPPORTED_API_VERSIONS: '2021-11-21',
      },
      bundling: {
        format: OutputFormat.ESM,
        target: 'node24',
        minify: true,
        sourceMap: true,
        // Some dependencies still call require(); give the ESM bundle a require shim.
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
    });

    idMapTable.grantReadWriteData(fn);
    idempotencyTable.grantReadWriteData(fn);
    accountsTable.grantReadWriteData(fn);
    fn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['secretsmanager:GetSecretValue'],
        resources: [`arn:${this.partition}:secretsmanager:${this.region}:${this.account}:secret:netsuite/*`],
      }),
    );

    const api = new HttpApi(this, 'ConnectorApi', {
      defaultIntegration: new HttpLambdaIntegration('ConnectorIntegration', fn),
    });

    new CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new CfnOutput(this, 'IdMapTableName', { value: idMapTable.tableName });
    new CfnOutput(this, 'IdempotencyTableName', { value: idempotencyTable.tableName });
    new CfnOutput(this, 'AccountsTableName', { value: accountsTable.tableName });
  }
}
