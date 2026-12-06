# NetSuite connector for Agave

A NetSuite source-system connector that speaks [Agave's](https://www.agaveapi.com/) unified construction API. Send it the same requests you'd send Agave (`GET /vendors`, `POST /ap-invoices`, ...) and it reads and writes Oracle NetSuite.

**Why:** Agave connects construction software (Procore, Sage, Viewpoint, QuickBooks, ...) through one API. NetSuite is common among mid-size contractors, but Agave's API lists it only as "coming soon". This project builds that connector the way Agave's other connectors behave.

> Built against a mock NetSuite server, because NetSuite has no free developer account. The mock runs real SuiteQL on SQLite and copies NetSuite's API behavior (signing, paging, 204 + `Location` on create, error format), so pointing the connector at a real account is a configuration change.

**Demo video:** _link_ · **API docs:** `/docs` when running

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
- **Contract:** Agave's Postman collection run by Newman in CI.

## Deploy

```bash
npm run deploy    # CDK: connector stack + mock NetSuite stack
npm run destroy
```

## Project layout

```
src/            connector (handler, routes, agave schemas, mappers, netsuite client, store)
mock-netsuite/  NetSuite stand-in (Hono + SQLite)
infra/          AWS CDK stacks
test/           unit and end-to-end tests
postman/        Agave's collection + local environment
docs/           architecture, field mapping, design decisions, build plan, file plan
```

## Not built yet

- Push webhooks (scheduled poller → SQS → webhook sender), or a SuiteScript that pushes changes.
- Async requests for long jobs like a first full sync.
- Short read cache to protect NetSuite's concurrency limit at scale.
- Customers, purchase orders and subcontracts (mapping already designed in the field mapping doc); AR invoices and prime contracts.
- Multiple subsidiaries per account.
- A real NetSuite sandbox in CI.
