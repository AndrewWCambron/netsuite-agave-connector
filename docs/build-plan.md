# Build plan

Work top to bottom. Each milestone ends with something that runs. Tick a box only when its "Done when" checks pass.

- [x] **1. Skeleton**
  Repo, `package.json` scripts from `CLAUDE.md`, strict `tsconfig.json`, ESLint, Vitest, Hono app with `GET /health`, `src/handler.ts`, CDK stack with API Gateway, the Lambda and the three DynamoDB tables.
  Done when: `npm run typecheck`, `npm run lint`, `npm test` pass; `npm run dev` serves `GET /health` → `{"status":"ok"}`; `npx cdk synth` succeeds.

- [x] **2. Mock NetSuite**
  `mock-netsuite/`: SQLite schema, deterministic seed, SuiteQL endpoint, record endpoints, NetSuite-style errors, signature check, chaos settings.
  Done when: a signed `POST /services/rest/query/v1/suiteql` with `SELECT id, companyname FROM vendor` returns the 25 seeded vendors in pages; a request without `Prefer: transient` gets 400; a bad signature gets 401.

- [x] **3. NetSuite client**
  `src/netsuite/`: OAuth 1.0a HMAC-SHA256 signing, `NetSuiteClient` (suiteql paging, get, create, update), `withRetry`, error parsing, `SuiteQLBuilder` with escaping.
  Done when: unit tests cover signing against a known vector, escaping (including injection attempts), retry on 429/5xx and no retry on 400; the client reads vendors from the running mock.

- [x] **4. Auth, accounts and first reads**
  Auth middleware, Accounts table + Secrets Manager access (local fakes in dev), `scripts/setup-account.ts`, `GET /vendors`, `GET /vendors/{id}`, `GET /projects`, `GET /projects/{id}`. UUIDv5 IDs written to IdMap. `source_data`, filters, `order_by`, paging.
  Done when: e2e tests list and show vendors and projects by Agave ID and by `source_id:`; an unknown filter field returns 400; missing headers return 401.

- [x] **5. Reference data**
  Cost codes and cost types (custom segment strategy first, the other two strategies behind the same interface), ledger accounts, bank accounts, items.
  Done when: e2e tests list each; tiered cost codes return `parent_id`; switching `costCodeDesign` in settings changes the source without code changes.

- [x] **6. AP invoices: read**
  `GET /ap-invoices`, `/ap-invoices/{id}`, `/ap-invoices/{id}/line-items`, `/ap-invoices/{id}/line-items/{lineId}`. Item and expense lines, cost codes on lines, retainage lines.
  Done when: a seeded bill with retainage returns its negative retainage line on the Retainage Payable account and header totals that match.

- [x] **7. AP invoices: write**
  `POST /ap-invoices` with line items: reference resolution, retainage validation, `withIdempotency`, `externalId`, read-back response.
  Done when: e2e test sends the same create twice (same `Idempotency-Key`) and exactly one bill exists; a missing vendor returns 422 naming it; a retainage line on the wrong account returns 422.

- [x] **8. Vendor writes**
  `POST /vendors`, `PUT /vendors/{id}`, `PATCH /vendors` bulk write with per-record results.
  Done when: the bulk example from Agave's collection (two good creates, one failing create, updates) returns per-record results and the good records exist.

- [x] **9. AP payments: read**
  `GET /ap-payments`, `/ap-payments/{id}`, `/ap-payments/{id}/line-items`.
  Done when: a seeded payment applied to two bills returns two line items with the right `ap_invoice_id` values.

- [x] **10. Proof and polish**
  Newman runs the in-scope requests of Agave's collection in CI; OpenAPI spec generated from zod and served at `/docs`; README finished. (A deployed demo and video were dropped: the AWS account available was blocked by an organization policy; `cdk synth` in CI shows the stacks build.)
  Done when: CI is green on `main`; `/docs` renders.
