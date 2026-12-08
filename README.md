# NetSuite connector for Agave

A NetSuite source-system connector that speaks [Agave's](https://www.agaveapi.com/) unified construction API. Send it the same requests you'd send Agave (`GET /vendors`, `POST /ap-invoices`, ...) and it reads and writes Oracle NetSuite.

**Why:** Agave connects construction software (Procore, Sage, Viewpoint, QuickBooks, ...) through one API. NetSuite is common among mid-size contractors, but Agave's API lists it only as "coming soon". This project builds that connector the way Agave's other connectors behave.

> Built against a mock NetSuite server, because NetSuite has no free developer account. The mock runs real SuiteQL on SQLite and copies NetSuite's API behavior (signing, paging, 204 + `Location` on create, error format), so pointing the connector at a real account is a configuration change.

[![CI](https://github.com/AndrewWCambron/netsuite-agave-connector/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewWCambron/netsuite-agave-connector/actions/workflows/ci.yml)

**API docs:** `/docs` (Swagger UI) and `/openapi.json` when running

## What it does

| Resource | Read | Write |
| --- | --- | --- |
| Vendors | ✓ | create, update, bulk write |
| Projects | ✓ | |
| Cost codes, cost types | ✓ | |
| Ledger accounts, bank accounts, items | ✓ | |
| AP invoices + line items (with retainage) | ✓ | create |
| AP payments + line items | ✓ | |

It behaves like Agave's connectors:
- IDs work as Agave UUIDs or `source_id:<netsuite id>`.
- `Include-Source-Data: true` returns the raw NetSuite record in `source_data`.
- Agave's `filters` / `order_by` / `page` / `per_page` become SuiteQL.
- Bulk writes return a result per record; one bad record doesn't fail the rest.
- Writes are idempotent: retrying a create never makes a second bill.

## Results

- **Agave's own Postman collection:** 27 in-scope requests run with Newman in CI (`npm run collection`), using the collection's own test scripts. 25 pass those tests as written, including its field-by-field echo check on `New Vendor`. 2 can't, because they were written for another source system, and the connector answers them correctly: `Update Vendor` hard-codes a vendor ID from Agave's test system (404), and `New AP Invoice` links a subcontract, which v1 doesn't write (422). The list and the reasons are in [`postman/in-scope.json`](postman/in-scope.json).
- **Tests:** unit tests (mappers, SuiteQL escaping, request signing, idempotency, retainage) and end-to-end tests against the mock (duplicate and concurrent creates make one bill; 30% NetSuite 429s still succeed; delayed SuiteQL visibility; Agave's bulk vendor example).
- **What a real NetSuite account still has to confirm** is listed under [Tested vs assumed](#tested-vs-assumed).

## Quick start

Requires Node.js 24 (`nvm use` reads `.nvmrc`).

```bash
npm install
npm run setup-account     # seeds a local account and prints its headers
npm run dev               # mock NetSuite on :4010, connector on :3000
```

```bash
curl http://localhost:3000/vendors \
  -H "API-Version: 2021-11-21" \
  -H "Client-Id: local-client" -H "Client-Secret: local-secret" \
  -H "Account-Token: <printed by setup-account>"
```

Run Agave's own Postman collection against it:

```bash
npm run collection
```

## Architecture

```
Caller ──▶ API Gateway ──▶ Connector Lambda ──signed HTTPS──▶ NetSuite (mock in dev)
                              │          │
                   credentials│          │IDs, idempotency, settings
                              ▼          ▼
                     Secrets Manager   DynamoDB
```

One Lambda (TypeScript, Hono) handles every request. Each Agave object has a **mapper** that builds SuiteQL for reads and a NetSuite record body for writes; routing and the NetSuite client know nothing object-specific. DynamoDB stores only ID mappings, idempotency results and account settings. **No NetSuite record data is stored or logged.**

Details: [docs/architecture.md](docs/architecture.md) · field mapping: [docs/field-mapping.md](docs/field-mapping.md)

## Design decisions

NetSuite isn't built for construction, so five things needed decisions. Full reasoning in [docs/design-decisions.md](docs/design-decisions.md).

1. **Cost codes:** NetSuite has none. Default is custom segments (the only option that supports tiered codes); "other charge" items (Procore's approach) and project tasks are settings.
2. **Retainage:** neither NetSuite bills nor Agave AP invoices have a retainage field. Retainage is a negative line on a Retainage Payable liability account, so job cost shows the full amount and the bill shows what's due now.
3. **Subcontracts:** NetSuite has no subcontract record; they're purchase orders on a configured custom form.
4. **Payment method:** no single NetSuite field; derived from check number / print flag, overridable.
5. **Change tracking:** callers filter on `source_update_time`; the connector subtracts a 5-minute overlap because SuiteQL can lag behind writes. Callers keep their own cursor, so a lost response can't skip changes.

## Reliability

- Retries 429 and 5xx from NetSuite with exponential backoff and jitter; never retries 4xx.
- Caps concurrent NetSuite calls per account, since NetSuite limits concurrency per account.
- Idempotency keys (conditional DynamoDB writes) plus NetSuite `externalId` stop duplicate bills even when two retries race.
- References are checked before any write: a missing vendor or cost code returns 422 naming it, and nothing is half-written.
- SuiteQL is built only through a query builder with an allow-list of fields and escaped values.

## Testing

- **Unit:** every mapper with fixtures and edge cases (person vendors, missing addresses, retainage, negative amounts); request signing against known vectors; SuiteQL escaping including injection attempts.
- **End-to-end:** connector + mock, including a create sent twice that must produce one bill, and the mock's chaos settings (random 429s, delayed visibility) to prove retries and the overlap window.
- **Contract:** Agave's Postman collection run by Newman in CI, judged by its own test scripts plus an expected status per request.

## Deploy

```bash
npm run deploy    # CDK: MockNetSuite-dev (Lambda + function URL) and NetSuiteAgaveConnector-dev (API Gateway → Lambda, DynamoDB)
npm run setup-account -- --target aws --credentials mock-netsuite/seed/credentials.json --accounts-table <AccountsTableName output>
COLLECTION_URL=<ApiUrl output> COLLECTION_CLIENT_ID=... COLLECTION_CLIENT_SECRET=... COLLECTION_ACCOUNT_TOKEN=... npm run collection
npm run destroy   # removes both stacks and their tables
```

The `dev` stage deploys the mock and points the connector at it. Pass `-c netsuiteBaseUrlOverride=<url>` or `-c stage=prod` to deploy against real NetSuite instead. The mock's database lives in memory in a single Lambda instance, so demo writes disappear when it recycles.

CI runs `cdk synth` on every push, which bundles both Lambdas and builds the CloudFormation templates; the bundled mock Lambda was also run locally.

## Behaving like Agave

- **Creates return 200**, not 201: the collection's tests expect 200 on every POST and PUT, then check that each field sent comes back in the response.
- **GET bodies:** Agave callers send `filters` / `order_by` in GET bodies; a body of only `//` comment lines (as in the collection) counts as no body.
- **`Project-Id` header:** accepted and ignored in v1 (vendors aren't scoped to a project).
- **`/docs`** is the one HTML page served: Swagger UI loaded from jsDelivr, reading `/openapi.json`, which is generated from the same zod schemas that validate requests. It needs no credentials; nothing else is served without them.

## Tested vs assumed

Everything below works against the mock, but the mock copies NetSuite from documentation, so these need a real account (each is marked **verify** in [docs/field-mapping.md](docs/field-mapping.md)):

- **Error code** for a repeated `externalId` on create (`DUP_RCRD`). The connector also checks by `eid:` lookup, so a different code only costs one extra call.
- **Writes:** `projectTask` on bill lines; editing a vendor address-book line in place by its line `id`; whether REST clears a field when sent `null`.
- **Vendor payments:** that payments link to bills through `previoustransactionlinelink` (`linktype = 'Payment'`); where the discount taken is stored; that voiding drops those links.
- **Signs:** vendor credit line signs.
- **Agave's response shapes,** which the collection doesn't show: list responses as plain arrays, the bulk result format, and status strings. The collection's `source_data` check reads `source_data.data`, which suggests Agave wraps the raw record; this connector returns it unwrapped (CLAUDE.md rule 11).

## Project layout

```
src/            connector (handler, routes, agave schemas, mappers, netsuite client, store)
mock-netsuite/  NetSuite stand-in (Hono + SQLite)
infra/          AWS CDK stacks
test/           unit and end-to-end tests
postman/        Agave's collection + the in-scope request list
docs/           architecture, field mapping, design decisions, build plan, file plan
```

## Not built yet

- Push webhooks (scheduled poller → SQS → webhook sender), or a SuiteScript that pushes changes.
- Async requests for long jobs like a first full sync.
- Short read cache to protect NetSuite's concurrency limit at scale.
- Customers, purchase orders and subcontracts (mapping already designed in the field mapping doc); AR invoices and prime contracts.
- Multiple subsidiaries per account.
- A real NetSuite sandbox in CI.
