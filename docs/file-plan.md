# File plan

Every file in the repo and what it exports. Signatures are the contract; bodies are up to the implementer. Keep this file in sync when adding or renaming files or exported functions.

Milestone numbers (M1–M10) refer to `docs/build-plan.md`.

## Root

| File | Purpose | M |
| --- | --- | --- |
| `package.json` | Scripts listed in `CLAUDE.md` (`dev` runs `scripts/dev.ts`); workspaces for `infra` (M1) and `mock-netsuite` (M2). `vite` listed explicitly (a required peer of Vitest 5) | 1 |
| `package-lock.json` | Committed; created with npm 11 on Node 24 | 1 |
| `.nvmrc` | `24` | 1 |
| `cdk.json` | CDK app entry: `npx tsx infra/bin/app.ts` | 1 |
| `.gitignore` | `node_modules`, `cdk.out`, `.env*` (except `.env.example`), local credentials | 1 |
| `tsconfig.json` | `strict`, `noUncheckedIndexedAccess`, `module: NodeNext`, `target: ES2022` | 1 |
| `eslint.config.js` | typescript-eslint recommended + `no-floating-promises` | 1 |
| `vitest.config.ts` | `test/unit/**` default, `test/e2e/**` via `--project e2e` | 1 |
| `.env.example` | Variables in `src/config.ts` with local defaults | 1 |
| `.github/workflows/ci.yml` | typecheck, lint, unit, e2e, Newman on push and PR | 10 |
| `CLAUDE.md`, `README.md`, `docs/*` | Steering and documentation | — |

## src/ — the connector

### Entry and app

**`src/handler.ts`** (M1, M4): Lambda entry. Creates real dependencies (DynamoDB document client, Secrets Manager) once per cold start and passes each event through `liftGetBody`. Event types come from `@hono/aws-lambda` (its `LambdaEvent` is not assignable from `@types/aws-lambda`'s event).
```ts
export const handler: (event: LambdaEvent, context: LambdaContext) => Promise<APIGatewayProxyResult>;
```

**`src/lambda-event.ts`** (M4): `liftGetBody(event: LambdaEvent): LambdaEvent`. The Lambda adapter can't build a GET Request with a body, so a GET body moves to `event.agaveGetBody`.

**`src/local.ts`** (M1, M4): runs the same app on Node for `npm run dev`: accounts and secrets from `.local/` (or `LOCAL_STATE_DIR`) JSON files written by `setup-account`, IdMap in memory, NetSuite = mock on `MOCK_PORT` unless `NETSUITE_BASE_URL_OVERRIDE` is set.
```ts
export const LOCAL_DIR: string; export const LOCAL_ACCOUNTS_FILE: string; export const LOCAL_SECRETS_FILE: string;
export async function startLocal(port?: number): Promise<void>;
```

**`src/app.ts`** (M1): builds the Hono app; registers middleware and every route file. In M1, `Deps` is only `{ config, logger, now }` and a temporary `AppEnv = { Variables: { deps: Deps } }` lives here; M4 adds the remaining fields below and moves `AppEnv` to `src/context.ts`.
```ts
export interface Deps {
  config: Config;
  accounts: AccountStore;
  secrets: SecretStore;
  idMap: IdMapStore;
  idempotency: IdempotencyStore;                       // M7
  netsuiteFactory: (account: Account, creds: NetSuiteCredentials, deadline: number) => NetSuiteClient;
  logger: Logger;
  now: () => Date;
}
export function netsuiteFactoryFor(config: Config, logger: Logger, fetchFn?: typeof fetch): Deps['netsuiteFactory'];
export function createApp(deps: Deps): Hono<AppEnv>;   // request log → deps → /health → auth → resource routes
```

**`src/config.ts`** (M1)
```ts
export interface Config {
  stage: 'local' | 'dev' | 'prod';
  idMapTable: string;
  idempotencyTable: string;
  accountsTable: string;
  netsuiteBaseUrlOverride: string | null;
  changeQueryOverlapMinutes: number;   // default 5
  requestBudgetMs: number;             // default 25000
  netsuiteMaxConcurrency: number;      // default 4
  supportedApiVersions: string[];      // ['2021-11-21']
}
export function loadConfig(env?: NodeJS.ProcessEnv): Config;
```

**`src/context.ts`** (M4): per-request context stored on the Hono context.
```ts
export interface RequestContext {
  account: Account;
  settings: AccountSettings;
  config: Config;
  netsuite: NetSuiteClient;
  ids: IdContext;
  includeSourceData: boolean;
  idempotencyKey: string | null;
  deadline: number;                    // epoch ms
  requestId: string;
}
export type AppEnv = {
  Variables: { ctx: RequestContext; deps: Deps };
  Bindings: { incoming?: unknown; event?: { agaveGetBody?: string } };   // raw Node request / Lambda event
};
export function getCtx(c: Context<AppEnv>): RequestContext;
```

### Middleware

**`src/middleware/auth.ts`** (M4)
```ts
export function authMiddleware(deps: Deps): MiddlewareHandler<AppEnv>;
// Checks API-Version, Client-Id, Client-Secret (hash, constant time), Account-Token (hash → Accounts table),
// loads credentials, builds RequestContext. 401 `unauthorized` on any failure. Skips PUBLIC_PATHS (/health).
export const PUBLIC_PATHS: Set<string>;
```

**`src/middleware/errors.ts`** (M1)
```ts
export class ApiError extends Error {
  constructor(status: number, code: string, message: string, sourceError?: string);
  readonly status: number; readonly code: string; readonly sourceError?: string;
}
export function errorHandler(err: Error, c: Context<AppEnv>): Response;   // ApiError, ZodError, NetSuiteError → error body
export function notFoundHandler(c: Context<AppEnv>): Response;                   // 404 not_found in the error body
export function fromNetSuiteError(err: NetSuiteError): ApiError;
// 400 → netsuite_rejected (+source_error), 401/403 → netsuite_auth_failed, 404 → not_found,
// 429/5xx/network → 503 netsuite_unavailable; DeadlineExceededError → 504 timeout
```

**`src/middleware/request-log.ts`** (M4)
```ts
export function requestLogMiddleware(logger: Logger, now?: () => number): MiddlewareHandler<AppEnv>;
// One line per request: method, route, account, status, duration, netsuite calls + time. No bodies.
```

### Routes (one file per resource)

Each exports a function that registers its routes on the app.

| File | Exports | Routes | M |
| --- | --- | --- | --- |
| `src/routes/health.ts` | `registerHealthRoutes(app)` | `GET /health` | 1 |
| `src/routes/vendors.ts` | `registerVendorRoutes(app)` | `GET /vendors`, `GET /vendors/:id`, `POST /vendors`, `PUT /vendors/:id`, `PATCH /vendors` (bulk) | 4, 8 |
| `src/routes/projects.ts` | `registerProjectRoutes(app)` | `GET /projects`, `GET /projects/:id` | 4 |
| `src/routes/cost-codes.ts` | `registerCostCodeRoutes(app)` | `GET /cost-codes`, `GET /cost-codes/:id` | 5 |
| `src/routes/cost-types.ts` | `registerCostTypeRoutes(app)` | `GET /cost-types`, `GET /cost-types/:id` | 5 |
| `src/routes/ledger-accounts.ts` | `registerLedgerAccountRoutes(app)` | `GET /ledger-accounts`, `GET /ledger-accounts/:id` | 5 |
| `src/routes/bank-accounts.ts` | `registerBankAccountRoutes(app)` | `GET /bank-accounts`, `GET /bank-accounts/:id` | 5 |
| `src/routes/items.ts` | `registerItemRoutes(app)` | `GET /items`, `GET /items/:id` | 5 |
| `src/routes/ap-invoices.ts` | `registerApInvoiceRoutes(app)` | `GET /ap-invoices`, `GET /ap-invoices/:id`, `GET /ap-invoices/:id/line-items`, `GET /ap-invoices/:id/line-items/:lineId` (M6); `POST /ap-invoices` (M7) | 6, 7 |
| `src/routes/ap-payments.ts` | `registerApPaymentRoutes(app)` | `GET /ap-payments`, `GET /ap-payments/:id`, `GET /ap-payments/:id/line-items`, `GET /ap-payments/:id/line-items/:lineId` | 9 |
| `src/routes/docs.ts` | `registerDocsRoutes(app)` (before auth) | `GET /openapi.json`, `GET /docs` (Swagger UI 5.17.14 from jsDelivr) | 10 |
| `src/routes/request.ts` | `readOptionalJsonBody(c)`, `isOnlyLineComments(text)` (M10), `MAX_GET_BODY_BYTES` | Body reading for every method; GET bodies of only `//` lines are no body | 4, 10 |

Routes contain no mapping or NetSuite logic: validate with the schema, call a service, return JSON.

**`src/routes/read-routes.ts`** (M5): `registerReadRoutes(app, path, source: MapperSource<A>)` registers `GET <path>` and `GET <path>/:id`. `MapperSource<A> = Mapper<unknown, A> | ((settings) => Mapper<unknown, A> | null)`; a null mapper (object not configured) lists `[]` and shows 404. Every read-only route file calls it.

**`src/routes/request.ts`** (M4): `readOptionalJsonBody(c): Promise<unknown>` reads a JSON body for any method, including GET (from the Lambda event or the raw Node request); `MAX_GET_BODY_BYTES`.

### Services

**`src/services/resources.ts`** (M4): generic, object-agnostic operations.
```ts
// Appends deleted records (include_deleted=true) to the last page.
export async function listResource<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, query: ListQuery): Promise<Array<A | DeletedRecord>>;
export async function showResource<R, A>(mapper: Mapper<R, A>, ctx: RequestContext, rawId: string): Promise<A>;
export async function createResource<R, A, C>(mapper: WritableMapper<R, A, C>, ctx: RequestContext, deps: IdempotencyDeps, path: string, body: C): Promise<{ item: A; replayed: boolean }>;   // M7
export async function updateResource<R, A, C, U>(mapper: WritableMapper<R, A, C, U>, ctx: RequestContext, rawId: string, body: U): Promise<A>;   // M8: GET current → PATCH → GET
export const BULK_START_MARGIN_MS = 5000;
export interface BulkSchemas<C, U> { create: z.ZodType<C>; update: z.ZodType<U & { id: string }>; }
export async function bulkWriteResource<R, A, C, U>(
  mapper: WritableMapper<R, A, C, U>, ctx: RequestContext, deps: IdempotencyDeps & { logger: Logger }, path: string,
  body: BulkWriteBody, schemas: BulkSchemas<C, U>,
): Promise<BulkWriteResult<A>>;   // M8: 4 at a time; create keys <Idempotency-Key>:c<i> or a hash of the record
// M6: list/show also fill Mapper.children (e.g. line_items) with one lines query per page.
export async function listLineItems<R, A>(parent: Mapper<R, A>, ctx: RequestContext, parentRawId: string, query: ListQuery): Promise<unknown[]>;   // 404 if parent missing
export async function showLineItem<R, A>(parent: Mapper<R, A>, ctx: RequestContext, parentRawId: string, lineRawId: string): Promise<unknown>;
// lineRawId: the line's Agave ID (404 if it belongs to another parent) or source_id:<line ID within the parent>
```

**`src/services/references.ts`** (M7)
```ts
export async function resolveReferences(ctx: RequestContext, refs: ReferenceRequest[]): Promise<ResolvedRefs>;
// Resolves all IDs in parallel, then checks they exist with one SuiteQL query per target mapper (its own listQuery,
// so its scoping applies). Throws ApiError(422, 'missing_reference', 'vendor_id "…" not found') on the first missing one.
```

**`src/services/idempotency.ts`** (M7)
```ts
export const IDEMPOTENCY_TTL_SECONDS = 86400; export const STALE_CLAIM_MS = 60_000; export const IDEMPOTENCY_KEY_PATTERN;
export interface IdempotencyDeps { store: IdempotencyStore; now: () => number; }
export async function withIdempotency(
  ctx: RequestContext, deps: IdempotencyDeps, key: string, requestHash: string,
  fn: (attempt: { takeover: boolean }) => Promise<IdempotentResult>,          // takeover: look for an earlier create first
): Promise<{ result: IdempotentResult; replayed: boolean }>;
export function deriveIdempotencyKey(ctx: RequestContext, method: string, path: string, body: unknown): string;   // header (validated) or auto-<sha256>
export function externalIdFor(key: string): string;                                                              // agave-<key>
```

**`src/services/change-query.ts`** (M4)
```ts
export function applyOverlap(filters: AgaveFilter[], overlapMinutes: number): AgaveFilter[];   // shifts source_update_time >= / >; > becomes >=
export function changeQuerySince(filters: AgaveFilter[]): string | null;
export async function listDeleted(ctx: RequestContext, mapper: Pick<Mapper, 'objectType' | 'netsuiteRecordType'>, since: string | null): Promise<DeletedRecord[]>;  // ≤ 1000
```

### Agave side: schemas, IDs, filters

**`src/agave/schemas/common.ts`** (M4)
```ts
export const Money: z.ZodType<string>;                     // "10.00"
export const Decimal: z.ZodType<string>;                   // unit costs, quantities: "7.75000" (M5)
export const IsoDate: z.ZodType<string>;                   // "2026-12-06"
export const IsoDateTime: z.ZodType<string>;
export const AgaveRawId: z.ZodType<string>;                // uuid | `source_id:${string}`
export const Address: z.ZodObject<…>;                      // street_1, street_2, city, state, postal_code, country
export const AgaveFilterSchema: z.ZodObject<…>;            // { field, operator, value }
export const OrderBySchema: z.ZodObject<…>;                // { field, dir: 'ASC' | 'DESC' }
export const ListQuerySchema: z.ZodObject<…>;              // page, per_page (≤1000, default 100), filters[], order_by[], include_deleted
export const BaseRecord: z.ZodObject<…>;                   // id, source_id, source_create_time, source_update_time, source_data?
export const DeletedRecord: z.ZodObject<…>;                // BaseRecord + status: 'Deleted'
export const RecordStatus: z.ZodEnum<['Active', 'Inactive']>;
export const FILTER_OPERATORS; export const MAX_PER_PAGE = 1000; export const DEFAULT_PER_PAGE = 100;
export type ListQuery = z.infer<typeof ListQuerySchema>;
export type AgaveFilter = z.infer<typeof AgaveFilterSchema>;   // operator lower-cased; 'in' takes a list
export type OrderBy; export type AgaveAddress; export type BaseRecordFields;
```

One file per resource, each exporting the response schema and (if writable) create/update schemas and inferred types:

| File | Exports | M |
| --- | --- | --- |
| `src/agave/schemas/vendor.ts` | `Vendor` (M4); `AddressInput`, `VendorCreate`, `VendorUpdate` (partial), `VendorBulkUpdate` (+ `id`) (M8) | 4, 8 |
| `src/agave/schemas/project.ts` | `Project` | 4 |
| `src/agave/schemas/cost-code.ts` | `CostCode` | 5 |
| `src/agave/schemas/cost-type.ts` | `CostType` | 5 |
| `src/agave/schemas/ledger-account.ts` | `LedgerAccount`, `BankAccount` | 5 |
| `src/agave/schemas/item.ts` | `Item` | 5 |
| `src/agave/schemas/ap-invoice.ts` | `ApInvoice`, `ApInvoiceLineItem`, `AP_INVOICE_LINE_TYPES` (M6); `ApInvoiceCreate`, `ApInvoiceLineItemCreate` (M7) | 6, 7 |
| `src/agave/schemas/ap-payment.ts` | `ApPayment`, `ApPaymentLineItem`, `PAYMENT_METHODS` | 9 |
| `src/agave/schemas/errors.ts` | `ErrorBody` | 1 |
| `src/agave/schemas/bulk.ts` | `MAX_BULK_RECORDS` (50), `BulkWriteBody` (items validated per record), `BulkItemResult<A>`, `BulkWriteResult<A>` | 8 |

**`src/agave/ids.ts`** (M4)
```ts
export const AGAVE_ID_NAMESPACE: string;                   // fixed UUID for uuidv5
export type ObjectType = 'vendor' | 'project' | 'customer' | 'cost_code' | 'cost_type' | 'ledger_account'
  | 'bank_account' | 'item' | 'ap_invoice' | 'ap_invoice_line_item' | 'ap_payment' | 'ap_payment_line_item';
export type ParsedId = { kind: 'agave'; agaveId: string } | { kind: 'source'; netsuiteId: string };
export function parseRawId(raw: string): ParsedId;         // 400 on anything else
export function uuidv5(name: string, namespace: string): string;
export function toAgaveId(accountId: string, objectType: ObjectType, netsuiteId: string): string;
export interface IdContext {
  agaveId(objectType: ObjectType, netsuiteId: string | null): string | null;   // computes + queues for IdMap
  flush(): Promise<void>;                                                      // batch-writes queued pairs
  lookup(agaveId: string): Promise<IdMapEntry | null>;                         // queued pairs, then IdMap; this account only
}
export function createIdContext(accountId: string, idMap: IdMapStore): IdContext;
export async function resolveId(ctx: { ids: IdContext }, objectType: ObjectType, raw: string): Promise<string>; // → NetSuite ID or 404
```

**`src/agave/filters.ts`** (M4)
```ts
// filters/order_by from the GET body, ?filters[]=<json> or plain ?field=value ("=" filters); page/per_page from the query
export function parseListQuery(query: Record<string, string[]>, body: unknown): ListQuery;
export type IdResolver = (objectType: ObjectType, raw: string) => Promise<string>;
export async function filtersToWhere(filters: AgaveFilter[], fields: FilterFieldMap, tz: string, resolve: IdResolver): Promise<SuiteQLCondition[]>;
// Unknown field (including source_data.*) → ApiError(400, 'invalid_request'). Operators: = != > >= < <= in like.
export const MAX_RESULT_WINDOW = 100_000;               // page * per_page limit
export function orderByToSql(orderBy: OrderBy[], fields: FilterFieldMap): SuiteQLOrder[];
export function toLimitOffset(page: number, perPage: number): { limit: number; offset: number };
```

**`src/agave/openapi.ts`** (M10)
```ts
export const RESOURCES: Resource[];                        // route table; a unit test checks it against app.routes
export function buildOpenApiDocument(): Record<string, unknown>;   // OpenAPI 3.1 from the zod schemas via z.toJSONSchema (no extra dependency)
```

### NetSuite side

`toApiError(err: unknown): ApiError` is exported from `src/middleware/errors.ts` (M8; bulk results and idempotency failures).

`NetSuiteClient.findByExternalId(type, externalId): Promise<{ id } | null>` (M7) reads `…/{type}/eid:<externalId>`; `isDuplicateRecord(err)` / `DUPLICATE_RECORD_CODE` in `src/netsuite/errors.ts` (M7).

**`src/netsuite/types.ts`** (M3+): row shapes as returned by SuiteQL. Values are strings; NetSuite omits null columns from items, so the client fills missing keys with null. Mappers select dates with `TO_CHAR` so they arrive as ISO text in the account zone.
```ts
export interface NsVendorRow { id: string; entityid: string; companyname: string | null; isperson: 'T' | 'F'; firstname: string | null; lastname: string | null; email: string | null; phone: string | null; fax: string | null; url: string | null; taxidnum: string | null; isinactive: 'T' | 'F'; datecreated: string; lastmodifieddate: string; addr1: string | null; addr2: string | null; city: string | null; state: string | null; zip: string | null; country: string | null; }
export interface NsJobRow { id; entityid; companyname; entitystatus; jobtype; startdate; projectedenddate; enddate; parent; isinactive; datecreated; lastmodifieddate; addr1…country }
export interface NsAccountRow { id; acctnumber; fullname; accttype; description; parent; isinactive; datecreated; lastmodifieddate }
export interface NsItemRow { id; itemid; displayname; itemtype; purchasedescription; cost; expenseaccount; incomeaccount; assetaccount; isinactive; datecreated; lastmodifieddate }
export interface NsSegmentValueRow { id; name; description; parent; isinactive; datecreated; lastmodifieddate }   // customrecord_<segmentId>
export interface NsCostCodeItemRow { id; itemid; displayname; project; projectnumber; isinactive; datecreated; lastmodifieddate }
export interface NsProjectTaskRow { id; title; project; parent; status; datecreated; lastmodifieddate }
export interface NsSegmentValueRow { … }
export interface NsBillRow { id; type: 'VendBill' | 'VendCred'; tranid; entity; trandate; duedate; memo; foreigntotal; status; datecreated; lastmodifieddate }
export interface NsBillLineRow { bill; billtype; id; linesequencenumber; item; expenseaccount; entity; memo; quantity; rate; netamount; isbillable; costcode; costtype; datecreated; lastmodifieddate }
export interface NsPaymentRow { … }
export interface NsPaymentApplyRow { … }
export interface NsDeletedRow { id: string; recordtype: string; deleteddate: string; }
export interface SuiteQLPage<T> { items: T[]; hasMore: boolean; totalResults: number; offset: number; count: number; }
```

**`src/netsuite/auth.ts`** (M2, built early because the mock verifies signatures with it)
```ts
export interface NetSuiteCredentials { accountId: string; consumerKey: string; consumerSecret: string; tokenId: string; tokenSecret: string; }
export interface SignInput { method: string; url: string; credentials: NetSuiteCredentials; nonce: string; timestamp: number; }
export const SIGNATURE_METHOD = 'HMAC-SHA256';
export function buildAuthorizationHeader(input: SignInput): string;
export function signatureBaseString(method: string, url: string, oauthParams: Record<string, string>): string;  // query params of url included
export function hmacSha256Base64(key: string, text: string): string;
export function signingKey(credentials: Pick<NetSuiteCredentials, 'consumerSecret' | 'tokenSecret'>): string;
export function oauthParamsFor(input: SignInput): Record<string, string>;
export function percentEncode(s: string): string;          // RFC 3986
```

**`src/netsuite/client.ts`** (M3)
```ts
export interface NetSuiteClientOptions {
  baseUrl: string; credentials: NetSuiteCredentials; maxConcurrency: number;
  fetch?: typeof fetch; nonce?: () => string; now?: () => number; logger: Logger;
  deadline?: number;                                   // epoch ms request budget
  retry?: { attempts?; baseMs?; capMs?; sleep?; random? };
  semaphore?: Semaphore;                               // default semaphoreFor(accountId, maxConcurrency)
}
export const SUITEQL_MAX_LIMIT = 1000;
export class NetSuiteClient {
  constructor(opts: NetSuiteClientOptions);
  // columns: names to fill with null when NetSuite omits them
  suiteql<T>(query: string, page: { limit: number; offset: number }, columns?: readonly string[]): Promise<SuiteQLPage<T>>;
  suiteqlOne<T>(query: string, columns?: readonly string[]): Promise<T | null>;
  getRecord<T>(type: string, id: string, opts?: { expandSubResources?: boolean }): Promise<T>;
  createRecord(type: string, body: Record<string, unknown>): Promise<{ id: string }>;   // parses Location header
  updateRecord(type: string, id: string, body: Record<string, unknown>): Promise<void>;
  readonly stats: { calls: number; totalMs: number };
}
export function baseUrlFor(accountId: string, override: string | null): string;
```

**`src/netsuite/suiteql.ts`** (M3)
```ts
export type SqlLiteral = string & { __brand: 'SqlLiteral' };
export type SqlOperator = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'IN' | 'NOT IN' | 'LIKE';
export interface SuiteQLOrder { column: string; dir: 'ASC' | 'DESC'; }           // column: plain identifier
export interface SqlExpr { readonly text: string }                               // branded
export function expr(text: string): SqlExpr;               // trusted column expression from mapper code, e.g. NVL(a, b)
export type SqlColumn = string | SqlExpr;                  // conditions and ORDER BY take either
export function escapeLiteral(value: string | number | boolean | null): SqlLiteral;
export function toDateOnlyLiteral(date: string): SqlLiteral;                      // TO_DATE('YYYY-MM-DD','YYYY-MM-DD')
export function toDateLiteral(isoUtc: string, timeZone: string): SqlLiteral;      // TO_DATE('…','YYYY-MM-DD HH24:MI:SS')
export interface SuiteQLCondition { readonly sql: string; }                       // branded; built only by helpers below
export function condition(column: string, op: SqlOperator, value: SqlLiteral | SqlLiteral[]): SuiteQLCondition;  // column: plain identifier
export function isNull(column: string, negate?: boolean): SuiteQLCondition;
export function and(...conds: SuiteQLCondition[]): SuiteQLCondition;
export function or(...conds: SuiteQLCondition[]): SuiteQLCondition;
export class SuiteQLBuilder {
  select(...columns: string[]): this;
  from(table: string, alias?: string): this;
  leftJoin(table: string, alias: string, on: string): this;
  where(...conds: SuiteQLCondition[]): this;
  orderBy(...orders: SuiteQLOrder[]): this;
  build(): string;
}
```

**`src/netsuite/retry.ts`** (M3)
```ts
export interface RetryOptions { attempts: number; baseMs: number; capMs: number; deadline: number; sleep?: (ms: number) => Promise<void>; random?: () => number; }
// RetryOptions also takes now?: () => number
export const DEFAULT_RETRY: { attempts: 3; baseMs: 200; capMs: 2000 };
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T>;
export function isRetryable(err: unknown): boolean;        // 429, 500, 502, 503, 504, network
export function backoffMs(attempt: number, opts: RetryOptions, retryAfterHeader?: string | null): number;
```

**`src/netsuite/semaphore.ts`** (M3)
```ts
export class Semaphore { constructor(max: number); run<T>(fn: () => Promise<T>): Promise<T>; readonly inFlight: number; }
export function semaphoreFor(accountId: string, max: number): Semaphore;           // one per account per Lambda instance
```

**`src/netsuite/errors.ts`** (M3)
```ts
export class NetSuiteError extends Error { status: number; code: string | null; detail: string; path: string | null; retryAfter: string | null; }
// message is `NetSuite responded <status> <code>`; detail (may quote record values) is never in the message
export const NETWORK_ERROR_STATUS = 0;                    // NetSuiteError.status when no HTTP response arrived
export class DeadlineExceededError extends Error {}
export async function parseNetSuiteError(res: Response): Promise<NetSuiteError>;
```

### Mappers

**`src/mappers/types.ts`** (M4)
```ts
export interface AccountSettings {
  subsidiaryId: string | null;
  timeZone: string;                                   // IANA, e.g. 'America/Los_Angeles'
  costCodeDesign: 'custom_segment' | 'other_charge_item' | 'project_task';
  costCodeSegmentId: string | null;                   // e.g. 'cseg_cost_code'
  costTypeSegmentId: string | null;
  retainageAccountId: string;                          // NetSuite internal ID
  defaultJobCostAccountId: string;
  costTypeAccounts: Record<string, string>;            // cost type code → NetSuite account ID
  subcontractFormId: string | null;
  paymentMethodField: string | null;
}
export interface FilterField {
  column: SqlColumn; type: 'string' | 'number' | 'date' | 'datetime' | 'boolean' | 'id'; objectType?: ObjectType;
  toNetSuite?: (value) => string | number | boolean | null;   // e.g. status 'Inactive' → isinactive 'T'
  sortable?: boolean;                                          // default true
}
export type FilterFieldMap = Record<string, FilterField>;
export interface MapContext { ids: IdContext; settings: AccountSettings; includeSourceData: boolean; }
export interface Mapper<Row, Agave> {
  objectType: ObjectType;
  netsuiteRecordType: string;
  columns: readonly string[];                         // output column names; passed to suiteql() to fill omitted nulls
  defaultOrder: readonly SuiteQLOrder[];              // appended after the caller's order_by for stable paging
  filterFields: FilterFieldMap;
  listQuery(where: SuiteQLCondition[], order: SuiteQLOrder[], settings: AccountSettings): SuiteQLBuilder;
  byIdQuery(netsuiteId: string, settings: AccountSettings): SuiteQLBuilder;
  toAgave(row: Row, ctx: MapContext): Agave;
  children?: ChildLines;                              // M6: embedded lines, one query per page
}
export interface ChildLines { field: string; mapperFor(settings: AccountSettings): LineItemMapper<unknown, unknown>; }
export interface WritableMapper<Row, Agave, Create, Update = never> extends Mapper<Row, Agave> {   // M7; Update in M8
  restRecordType: string;                                                                   // 'vendorBill'
  referencesOf(body: Create | Update, settings: AccountSettings): ReferenceRequest[];
  validate?(body: Create, refs: ResolvedRefs, settings: AccountSettings): void;              // throws ApiError(422)
  toNetSuite(body: Create, refs: ResolvedRefs, settings: AccountSettings): Record<string, unknown>;   // no externalId
  fromRecord(record: Record<string, unknown>, ctx: MapContext, body: Create | Update, refs: ResolvedRefs): Agave;   // REST read-back
  toNetSuiteUpdate?(body: Update, refs: ResolvedRefs, settings: AccountSettings, current: Record<string, unknown>): Record<string, unknown>;   // M8; {} = no change
  inScope?(record: Record<string, unknown>, settings: AccountSettings): boolean;   // M8; false → 404
}
export interface ReferenceRequest { field: string; rawId: string; target: Mapper<unknown, unknown>; }   // field = JSON path
export interface ResolvedRef { netsuiteId: string; row: unknown; }
export interface LineItemMapper<Row, Agave> extends Mapper<Row, Agave> {
  parentObjectType: ObjectType;
  parentIdOf(row: Row): string;
  linesQuery(parentNetsuiteIds: string[], settings: AccountSettings): SuiteQLBuilder;   // ≤ 1000 parents
}
// Line "NetSuite IDs" (Agave ID input, IdMap, byIdQuery) are `${parentId}:${lineId}`; source_id is the line ID.
export type ResolvedRefs = Map<string, ResolvedRef>;  // field path → NetSuite ID + the target row
```

**`src/mappers/shared.ts`** (M4)
```ts
export function fromNsBool(v: string | null): boolean;
export function statusFromInactive(isinactive: string | null): 'Active' | 'Inactive';
export function inactiveFromStatus(status): 'T' | 'F' | null;   // filter value conversion
export function toUtc(local: string | null, ctx: MapContext): string | null;
export function selectDateTime(column: string, alias: string): string;   // TO_CHAR(..., 'YYYY-MM-DD HH24:MI:SS') AS alias
export function selectDate(column: string, alias: string): string;
export const ADDRESS_COLUMNS; export const ADDRESS_OUTPUT;               // entityaddress a.* via defaultbillingaddress
export function entityNameExpr(alias: string): SqlExpr;                  // NVL(companyname, firstname || ' ' || lastname)
export function refId(ctx: MapContext, objectType: ObjectType, netsuiteId: string | null): string | null;   // M5
export function decimalOrNull(v: string | null): string | null;          // M5
export function codeNames(names: Record<string, string>): { toName(code), toCode(filterValue) };   // M5: type code ↔ readable name
export function nullIfEmpty(v: string | null | undefined): string | null;
export function addressFromRow(row: { addr1: string | null; addr2: string | null; city: string | null; state: string | null; zip: string | null; country: string | null }): AgaveAddress | null;
export function baseFields(row: { id: string; datecreated: string; lastmodifieddate: string }, objectType: ObjectType, ctx: MapContext, rawRow: unknown): BaseRecordFields;
export function copySourceData(target: Record<string, unknown>, sourceData: Record<string, unknown> | undefined): Record<string, unknown>;
```

| File | Exports | Notes | M |
| --- | --- | --- | --- |
| `src/mappers/vendor.ts` | `vendorMapper: WritableMapper<NsVendorRow, Vendor, VendorCreate, VendorUpdate>` (`Mapper` until M8); `vendorToNetSuite`, `vendorUpdateToNetSuite`, `vendorFromRecord`, `addressToNetSuite`, `splitPersonName` (M8) | Joins default billing address; person vendors | 4, 8 |
| `src/mappers/project.ts` | `projectMapper: Mapper<NsJobRow, Project>` | | 4 |
| `src/mappers/cost-code.ts` | `costCodeMapper(settings): Mapper<unknown, CostCode>`, `costTypeMapper(settings): Mapper<unknown, CostType> \| null`, `interface CostCodeStrategy { design; costCodes; costTypes; lineColumns }`, `interface LineCostColumns`, `lineCostColumns(settings)` (M6), `strategyFor(settings)`, `customSegmentStrategy(settings)`, `otherChargeItemStrategy()`, `projectTaskStrategy()`, `segmentCostTypeMapper(segmentId)`, `parseCostCodeItemName(itemid, projectNumber)`, `splitTaskTitle(title)` | Strategy picked per request from `costCodeDesign`; cost types always from the cost type segment | 5 |
| `src/mappers/ledger-account.ts` | `ledgerAccountMapper`, `bankAccountMapper`, `ACCOUNT_TYPES` | Bank accounts = `accttype = 'Bank'`, own ID type | 5 |
| `src/mappers/item.ts` | `itemMapper`, `ITEM_TYPES` | | 5 |
| `src/mappers/ap-invoice.ts` | `apInvoiceMapper: WritableMapper<NsBillRow, ApInvoice, ApInvoiceCreate>` (`Mapper` until M7), `apInvoiceLineMapper(settings): LineItemMapper<NsBillLineRow, ApInvoiceLineItem>`, `lineAmount(row)`, `splitLineId(id)`, `BILL_TYPES` (M6); `apInvoiceReferences`, `validateApInvoice`, `apInvoiceToNetSuite`, `apInvoiceFromRecord`, `lineTypeOf`, `expenseAccountOf` (M7; `restDateTime` moved to `shared.ts` in M8 and re-exported) | Bills and vendor credits; item vs expense lines; cost code columns from strategy | 6, 7 |
| `src/mappers/ap-payment.ts` | `apPaymentMapper(settings): Mapper<NsPaymentRow, ApPayment>`, `apPaymentLineMapper(settings): LineItemMapper<NsPaymentApplyRow, ApPaymentLineItem>`, `paymentMethodOf(row, settings)` | Payment method rule; lines from `previoustransactionlinelink` (`linktype = 'Payment'`), line ID `<payment>:<nextline>` | 9 |

**`src/mappers/retainage.ts`** (M6, M7)
```ts
export function isRetainageLine(line: { type: string; ledger_account_id?: string | null }, retainageAgaveAccountId: string): boolean;
export interface RetainageCheckLine { index: number; amount: string; type: LineType; accountNetsuiteId: string | null; }
export function validateRetainage(lines: RetainageCheckLine[], retainageAccountId: string): void;   // 422 invalid_retainage
export function validateTotals(totalAmount: string | null | undefined, amounts: string[]): void;   // 422 totals_mismatch
```

### Store (DynamoDB, Secrets Manager)

**`src/store/accounts.ts`** (M4)
```ts
export interface Account { accountId: string; clientId: string; clientSecretHash: string; netsuiteAccountId: string; secretArn: string; settings: AccountSettings; }
export interface AccountStore { getByTokenHash(tokenHash: string): Promise<Account | null>; put(tokenHash: string, account: Account): Promise<void>; }
export const AccountSettingsSchema; export const AccountSchema;   // zod, validated on every read and write
export function dynamoAccountStore(doc: DynamoDBDocumentClient, table: string): AccountStore;
export function memoryAccountStore(initial?: Record<string, Account>): AccountStore;   // tests
export function fileAccountStore(path: string): AccountStore;                          // local dev (.local/accounts.json)
```

**`src/store/secrets.ts`** (M4)
```ts
export interface SecretStore { getNetSuiteCredentials(secretArn: string): Promise<NetSuiteCredentials>; }
export const NetSuiteCredentialsSchema;
export class SecretNotFoundError extends Error {}
export function secretsManagerStore(client: SecretsManagerClient, ttlMs?: number, now?: () => number): SecretStore;   // 5-minute cache
export function memorySecretStore(secrets: Record<string, NetSuiteCredentials>): SecretStore;                        // tests
export function fileSecretStore(path: string): SecretStore;                                                          // local dev (.local/secrets.json)
```

**`src/store/id-map.ts`** (M4)
```ts
export interface IdMapEntry { agaveId: string; accountId: string; objectType: ObjectType; netsuiteId: string; parentAgaveId?: string; }
export interface IdMapStore { get(agaveId: string): Promise<IdMapEntry | null>; putMany(entries: IdMapEntry[]): Promise<void>; }
export function dynamoIdMapStore(doc: DynamoDBDocumentClient, table: string): IdMapStore;   // BatchWrite, 25 per call, skips known IDs
export function memoryIdMapStore(): IdMapStore & { size(): number };
```

**`src/store/idempotency.ts`** (M7)
```ts
export type IdempotencyStatus = 'in_progress' | 'done' | 'failed';
export interface IdempotencyRecord { pk: string; status: IdempotencyStatus; requestHash: string; claimedAt: number; result?: IdempotentResult; error?: ErrorBody['error']; expiresAt: number; }
export interface IdempotentResult { agaveId: string; netsuiteId: string; }   // line IDs are recomputed (UUIDv5) on read-back
export type ClaimResult = { claimed: true; takeover: boolean } | { claimed: false; existing: IdempotencyRecord };
export interface IdempotencyStore {
  // Free, expired, or same request that failed / went stale → claimed (takeover when a record was replaced).
  claim(pk: string, requestHash: string, opts: { now: number; ttlSeconds: number; staleBefore: number }): Promise<ClaimResult>;
  complete(pk: string, result: IdempotentResult): Promise<void>;
  fail(pk: string, error: ErrorBody['error']): Promise<void>;
}
export function dynamoIdempotencyStore(doc: DynamoDBDocumentClient, table: string): IdempotencyStore;   // conditional put, ReturnValues ALL_OLD
export function memoryIdempotencyStore(): IdempotencyStore & { records: Map<string, IdempotencyRecord> };
```

**`src/store/json-file.ts`** (M4): `readJsonFile<T>(path, fallback)`, `writeJsonFile(path, value)` (atomic, mode 600) for the local stores.

### Lib

| File | Exports | M |
| --- | --- | --- |
| `src/lib/money.ts` | `parseMoney(s: string): number` (cents), `formatMoney(cents: number): string`, `sumMoney(values: string[]): string` | 6 |
| `src/lib/time.ts` | `utcToZone(isoUtc, tz): string` (M3), `zoneToUtc(local, tz): string`, `minusMinutes(isoUtc, n): string`, `dateOnly(iso): string`, `isIsoDateTime(s): boolean` | 3, 4 |
| `src/lib/hash.ts` | `sha256Hex(s): string`, `constantTimeEqual(a, b): boolean`, `stableJsonHash(value: unknown): string` | 4 |
| `src/lib/logger.ts` | `interface Logger { info(event: string, fields?: LogFields): void; warn(...); error(...) }`, `createLogger(base, sink?): Logger` (JSON lines to stdout or `sink`; drops any field named body, row, source_data at any depth) | 1 |

## mock-netsuite/

| File | Exports | M |
| --- | --- | --- |
| `mock-netsuite/package.json` | Workspace (`hono`, `@hono/node-server`) | 2 |
| `mock-netsuite/src/server.ts` | `interface MockOptions { credentials; rate429; latencyMs; visibilityDelaySeconds; now?; random? }`, `createMockApp(db: Database, opts: MockOptions): Hono`, `startMock(port?: number): Promise<void>` (in-memory DB, seeded on start), `mockOptionsFromEnv(env?)`, `loadMockCredentials(path?)` | 2 |
| `mock-netsuite/src/lambda.ts` | `handler` (for the deployed demo; seeds an in-memory database on cold start; credentials bundled from `seed/credentials.json`) | 10 |
| `mock-netsuite/src/db.ts` | `type Database` (`node:sqlite` `DatabaseSync`), `openDb(path?: string, visibility?: VisibilityOptions): Database` (schema + one view per `ns_` table), `registerNetSuiteFunctions(db)` (`TO_DATE`, `NVL`, `BUILTIN_DF`), `toSqlite(suiteql): string` (rewrites `BUILTIN.DF`, quotes `transaction`), `toDate(text, format)` | 2 |
| `mock-netsuite/src/schema.sql` | Physical `ns_`-prefixed tables (views get NetSuite's names): `vendor`, `customer`, `job`, `entityaddress`, `account`, `item`, `customrecord_cseg_cost_code`, `customrecord_cseg_cost_type`, `transaction`, `transactionline`, `previoustransactionlinelink`, `deletedrecord` | 2 |
| `mock-netsuite/src/seed.ts` | `seed(db: Database, rngSeed?: number): SeedSummary`, `SEED_IDS` (fixed IDs tests reference; M5 adds `costCodeItems` 451–455 and `projectTasks` 701–705; M6 adds `vendorCredit` 1101) | 2, 5, 6 |
| `mock-netsuite/src/routes/suiteql.ts` | `registerSuiteQLRoute(app, db)`: `Prefer: transient` check, limit ≤ 1000, offset + limit ≤ 100,000, SELECT only, paging envelope with links (visibility delay is in the views) | 2 |
| `mock-netsuite/src/routes/records.ts` | `registerRecordRoutes(app, db, now?)`: get for `vendor`, `vendorBill` (`expandSubResources`, `eid:<externalId>`, ISO datetimes) in M2/M7; create `vendorBill` (204 + Location, duplicate externalId → 400 `DUP_RCRD`) in M7; vendor create and patch in M8 | 2, 7, 8 |
| `mock-netsuite/src/record-writers.ts` | `writeVendorBill(db, body, now)` (M7), `writeVendor(db, body, now, id?)` (M8: create or patch, address book lines, phone/email checks): REST body → table rows; `idByExternalId`, `MockRecordError`, `MOCK_TIME_ZONE` | 7, 8 |
| `mock-netsuite/src/auth.ts` | `verifyOAuth(c, credentials, nowSeconds?): boolean` (parses the header, rebuilds the base string from the received URL, constant-time compare; realm, keys, method and ±300 s timestamp checked) | 2 |
| `mock-netsuite/src/errors.ts` | `nsError(c, status, code, detail, path?)`: NetSuite-format error response; `nsErrorBody(...)` | 2 |
| `mock-netsuite/src/chaos.ts` | `chaosMiddleware(opts: ChaosOptions)`: random 429s (`CONCURRENCY_LIMIT_EXCEEDED`), latency | 2 |
| `mock-netsuite/seed/credentials.json` | Test-only TBA credentials | 2 |

## infra/ (AWS CDK)

| File | Exports | M |
| --- | --- | --- |
| `infra/package.json` | Workspace with `aws-cdk-lib`, `constructs`, `aws-cdk` | 1 |
| `infra/bin/app.ts` | CDK app: `ConnectorStack` (context `stage`, `netsuiteBaseUrlOverride`) + `MockNetSuiteStack` | 1, 10 |
| `infra/lib/connector-stack.ts` | `class ConnectorStack extends Stack`: HTTP API, Node 24 arm64 Lambda (esbuild bundle, 1024 MB, 28 s timeout), tables IdMap / Idempotency (TTL `expiresAt`) / Accounts (on-demand), IAM scoped to tables + `netsuite/*` secrets, env vars from `Config` | 1 |
| `infra/lib/mock-stack.ts` | `class MockNetSuiteStack extends Stack` (`url`): Lambda (reserved concurrency 1, `schema.sql` copied next to the bundle) + function URL; the URL is fed to the connector | 10 |

## scripts/

| File | Exports | M |
| --- | --- | --- |
| `scripts/dev.ts` | `npm run dev`: starts the mock (`MOCK_PORT`, default 4010) and the connector (`PORT`, default 3000) in one process | 2 |
| `scripts/setup-account.ts` | CLI: creates an account (settings from `scripts/account.example.json`), stores a hashed token and client secret, writes credentials to the secret store, prints the headers to use. `--target local\|aws`, `--settings`, `--credentials` (default: mock credentials for local), `--accounts-table`, `--account-id` | 4 |
| `scripts/account.example.json` | `netsuiteAccountId` + `settings` matching the mock seed | 4 |
| `scripts/run-collection.ts` | `filterCollection(collection, keys)`: runs Newman over the requests listed in `postman/in-scope.json` (folder + name, expected status, `pass` or `mismatch` with a reason) against the e2e stack, or `COLLECTION_URL`; fails on a 5xx, a status mismatch, or a failed collection test on a `pass` request | 10 |
| `postman/in-scope.json` | Allow-list, expected outcomes and variables (seeded `source_id:` values) | 10 |

## test/

| File | Covers | M |
| --- | --- | --- |
| `test/unit/config.test.ts` | Defaults, overrides, invalid values | 1 |
| `test/unit/lib/logger.test.ts` | JSON lines, forbidden fields dropped | 1 |
| `test/unit/middleware/errors.test.ts` | ApiError, ZodError, unknown error → error body | 1 |
| `test/unit/routes/health.test.ts` | `GET /health`, 404 body | 1 |
| `test/unit/netsuite/auth.test.ts` | RFC 5849 base string vector, RFC 4231 HMAC-SHA256 vector, query params included, header format | 2 |
| `test/unit/mock-netsuite/helpers.ts` | `createHarness()`: seeded in-memory mock + signed requests | 2 |
| `test/unit/mock-netsuite/suiteql.test.ts` | M2 checks (25 vendors in pages, no `Prefer` → 400, bad signature → 401), value format, limits, functions, visibility delay, auth, chaos | 2 |
| `test/unit/mock-netsuite/records.test.ts` | Vendor and bill GET, 404/400, writes rejected until M7 | 2 |
| `test/unit/mock-netsuite/seed.test.ts` | Determinism and the documented seed facts | 2 |
| `test/unit/mock-netsuite/db.test.ts` | `toDate`, `toSqlite` | 2 |
| `test/unit/netsuite/suiteql.test.ts` | Escaping, injection attempts, date literals, builder output | 3 |
| `test/unit/netsuite/retry.test.ts` | Retries 429/5xx, not 4xx; Retry-After; deadline | 3 |
| `test/unit/netsuite/client.test.ts` | Signed transient SuiteQL, null filling, retries, deadline, Location parsing, no query text in logs | 3 |
| `test/unit/netsuite/errors.test.ts` | `parseNetSuiteError` | 3 |
| `test/unit/netsuite/semaphore.test.ts` | Concurrency cap, per-account instances | 3 |
| `test/unit/lib/time.test.ts` | `utcToZone` across DST | 3 |
| `test/e2e/netsuite-client.test.ts` | Client reads the 25 vendors from the mock over HTTP; injection stays a value; 404/401; retries through 429s | 3 |
| `test/support/deps.ts` | `testDeps(overrides?, logs?)`: full `Deps` with memory stores | 4 |
| `test/unit/agave/ids.test.ts` | `parseRawId`, UUIDv5 known vectors and stability, IdContext, `resolveId` | 4 |
| `test/unit/agave/filters.test.ts` | Query parsing, operators, unknown fields rejected, overlap applied | 4 |
| `test/unit/lambda-event.test.ts` | `liftGetBody` | 4 |
| `test/unit/lib/hash.test.ts` | Hash helpers | 4 |
| `test/unit/mappers/*.test.ts` | One per mapper: fixtures + edge cases from `docs/field-mapping.md` | 4–9 |
| `test/unit/mappers/ap-payment.test.ts` | Header, voided, payment method (derived and configured field), application lines, queries | 9 |
| `test/unit/mappers/retainage.test.ts` | Valid retainage, wrong account, release, retainage > bill, totals mismatch | 6, 7 |
| `test/unit/services/idempotency.test.ts` | Replay, conflict, 409, failed/stale takeover, TTL, key derivation | 7 |
| `test/unit/services/bulk.test.ts` | Bulk result order, per-record keys, deadline → `timeout`, bad key | 8 |
| `test/unit/store/idempotency.test.ts` | DynamoDB store commands against a fake document client | 7 |
| `test/unit/lib/money.test.ts` | Cents arithmetic, rounding, negative values | 6 |
| `test/e2e/setup.ts` | `startStack(opts?)`: mock + connector on random ports with memory stores and one account (`opts.settings` overrides its settings); `call`/`json` helpers (GET bodies via node:http) | 4 |
| `test/e2e/vendors.test.ts` | List, show by both ID forms, filters (body, `filters[]`, plain params), paging, auth 401s, logging (M4); create, partial PUT, person rename, Agave's bulk example (M8, own stack) | 4, 8 |
| `test/e2e/projects.test.ts` | List, show by both ID forms, status/date/customer filters | 4 |
| `test/e2e/reference-data.test.ts` | Cost codes (tiers, `parent_id`), cost types, ledger and bank accounts, items; one stack per `costCodeDesign` | 5 |
| `test/e2e/ap-payments.test.ts` | List, payment applied to two bills, voided payment, filters, 2 queries per page, line endpoints, 404s | 9 |
| `test/e2e/ap-invoices.test.ts` | Read with retainage; create; duplicate / concurrent / crashed creates → one bill; 409; missing references → 422; wrong retainage account → 422; other cost code designs | 6, 7 |
| `test/e2e/change-queries.test.ts` | Visibility delay + overlap returns late records; deleted records | 4 |
| `test/unit/agave/openapi.test.ts` | Every served route documented, refs resolve, money is a string | 10 |
| `test/unit/routes/request.test.ts` | `isOnlyLineComments` | 10 |
| `test/e2e/docs.test.ts` | `/openapi.json` and `/docs` without credentials; comment-only GET bodies | 10 |
| `docs/demo-script.md` | The 2-minute demo walkthrough | 10 |
| `test/e2e/resilience.test.ts` | 30% 429s (seeded) still succeed with one bill per key; NetSuite 400 passes `source_error` through and frees the key | 7 |

## postman/

| File | Purpose |
| --- | --- |
| `postman/AgaveAPI-2024-09-10.json` | Agave's collection, unchanged |
| `postman/in-scope.json` | Folder and request names Newman runs in CI (the v1 resources) |
