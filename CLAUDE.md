# NetSuite connector for Agave

A TypeScript service on AWS that serves Agave-style REST endpoints (`/vendors`, `/projects`, `/cost-codes`, `/ap-invoices`, ...) and translates each request into Oracle NetSuite calls. It behaves like one of Agave's source-system connectors. Development runs against a local mock NetSuite server because NetSuite has no free developer account.

Read these before changing code in an area:
- `docs/architecture.md`: components, read/write workflows, DynamoDB tables
- `docs/field-mapping.md`: every Agave field and its NetSuite field
- `docs/design-decisions.md`: cost codes, retainage, subcontracts, payment method
- `docs/file-plan.md`: every file and function signature. Follow it; update it when you add or rename a file or exported function.

## Commands

```bash
npm install
npm run dev            # starts mock NetSuite (:4010) and the connector (:3000) locally
npm run typecheck      # tsc --noEmit, must pass
npm run lint           # eslint, must pass
npm test               # vitest unit tests
npm run test:e2e       # starts mock + connector, runs end-to-end tests
npm run collection     # runs Agave's Postman collection with Newman against localhost
npm run setup-account  # seeds an account (settings + credentials) for local use
npm run deploy         # cdk deploy (connector + mock stacks)
npm run destroy        # cdk destroy
```

Before saying a task is done: `npm run typecheck && npm run lint && npm test` all pass. For changes to routes, mappers or the NetSuite client, also run `npm run test:e2e`.

## Stack

Node.js 24, TypeScript strict mode, ES modules. Hono for routing (same app runs on Lambda and locally). zod for every request and response schema. AWS SDK v3. AWS CDK in TypeScript. Vitest. Newman. Mock NetSuite: Hono + `node:sqlite` (built into Node 24; no native build).

## Architecture in one paragraph

API Gateway → one Lambda (`src/handler.ts`) → Hono app. Middleware authenticates the caller (`Client-Id`, `Client-Secret`, `Account-Token`) and loads the account's settings and NetSuite credentials. A route calls a service, which uses a per-object **mapper** to build SuiteQL (reads) or a NetSuite record body (writes), calls NetSuite through `NetSuiteClient`, and maps the result back to Agave's shape. DynamoDB holds only IDs, idempotency records and account settings. NetSuite is the only source of truth.

## Rules (do not break these)

1. **Never store NetSuite record data.** No record bodies in DynamoDB, logs, or caches. Logs carry endpoint, account ID, record IDs, counts, durations and status only. The idempotency table stores only new IDs and status.
2. **Never put raw input into SuiteQL.** Build queries only with `SuiteQLBuilder` (`src/netsuite/suiteql.ts`). Filter field names must be in the mapper's `filterFields` allow-list; values go through `escapeLiteral` / `toDateLiteral`.
3. **Every mapper implements `Mapper` from `src/mappers/types.ts`.** Routing, services and the NetSuite client stay object-agnostic. Adding an object = schema + mapper + route file + tests, nothing else.
4. **Agave IDs are UUIDv5** of `${accountId}:${objectType}:${netsuiteId}` with the namespace in `src/agave/ids.ts`. Compute them; never generate random IDs. Every ID returned to a caller must also be written to IdMap so the reverse lookup works.
5. **Path IDs accept both forms:** an Agave UUID or `source_id:<netsuite internal id>`. Always resolve with `resolveId()`.
6. **Writes are idempotent.** Every create goes through `withIdempotency()` and sets NetSuite `externalId` to `agave-<idempotency key>`.
7. **Resolve every reference before writing.** If a vendor, project, cost code, item or account is missing, throw `ApiError(422, 'missing_reference', ...)` naming it. Never write half a record.
8. **Money is a string** in Agave payloads (`"10.00"`). Do arithmetic in integer cents (`src/lib/money.ts`), never with floats.
9. **Dates:** Agave uses UTC ISO strings. Convert to the account's NetSuite time zone with `src/lib/time.ts` before querying, and back to UTC in responses.
10. **Retry only what is safe:** 429 and 5xx from NetSuite, via `withRetry`. Never retry 4xx.
11. **`source_data`** is the raw NetSuite row, included only when the `Include-Source-Data` header is `true`. On writes, keys in `source_data` are copied onto the NetSuite body after the mapped fields.
12. **Error responses** always use `{ "error": { "code", "message", "source_error"? } }` via `ApiError`.
13. Do not add a frontend, push webhooks, or SQS/EventBridge in v1. They are documented as future work.

## Conventions

- File names kebab-case; one exported mapper per object file; named exports only.
- Functions that call AWS or NetSuite take their dependencies as arguments (a `Deps` or `RequestContext` object) so tests can pass fakes. No module-level clients except in `src/handler.ts`.
- Types for NetSuite rows live in `src/netsuite/types.ts`; types for Agave objects are inferred from zod schemas (`z.infer`).
- Tests sit in `test/unit/<same path as src>.test.ts`. Every mapper has fixture-based tests for `toAgave` and `toNetSuite`, including edge cases listed in `docs/field-mapping.md`.
- Commit messages: imperative, one line summary, e.g. `Add AP invoice read mapper`.

## Build order

Work through `docs/build-plan.md` in order. Don't start a milestone until the previous one's checks pass.

## Things that are easy to get wrong

- NetSuite REST `POST` to create a record returns **204 with a `Location` header**; parse the internal ID from it.
- SuiteQL requires the header `Prefer: transient`; max `limit` is 1000; one query returns at most 100,000 rows.
- OAuth 1.0a signatures must include query parameters (`limit`, `offset`) in the base string.
- Changes can take a few minutes to appear in SuiteQL: change queries subtract `CHANGE_QUERY_OVERLAP_MINUTES` (default 5) from the caller's time.
- A vendor with `isperson = 'T'` has no `companyname`; use `firstname lastname`.
- Retainage is a negative expense line to the Retainage Payable account, not a field. See `docs/design-decisions.md`.
- API Gateway times out at 29 seconds. Keep `per_page` ≤ 1000 and never page through everything inside one request.
