import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { Architecture, FunctionUrlAuthType, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Mock NetSuite for the demo deployment: one Lambda behind a function URL. The URL is public,
 * but every call still needs a valid OAuth 1.0a signature, and the data is the made-up seed.
 */
export class MockNetSuiteStack extends Stack {
  readonly url: string;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const logGroup = new LogGroup(this, 'MockLogs', { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });
    const fn = new NodejsFunction(this, 'MockNetSuiteFunction', {
      entry: path.join(repoRoot, 'mock-netsuite/src/lambda.ts'),
      handler: 'handler',
      projectRoot: repoRoot,
      depsLockFilePath: path.join(repoRoot, 'package-lock.json'),
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(10),
      // One instance, so the in-memory database (and demo writes) is shared by every request.
      reservedConcurrentExecutions: 1,
      logGroup,
      bundling: {
        format: OutputFormat.ESM,
        target: 'node24',
        minify: true,
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        // db.ts reads schema.sql next to itself at runtime; put it next to the bundle.
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (inputDir: string, outputDir: string) => [`cp "${inputDir}/mock-netsuite/src/schema.sql" "${outputDir}/schema.sql"`],
        },
      },
    });
    const fnUrl = fn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE });
    this.url = fnUrl.url;
    new CfnOutput(this, 'MockUrl', { value: fnUrl.url });
  }
}
