# mock-netsuite: local stand-in for NetSuite

A Hono app that imitates the parts of NetSuite's REST API the connector uses, so the project runs without a NetSuite account. It must behave like NetSuite closely enough that switching `NETSUITE_BASE_URL_OVERRIDE` to a real account would need no code changes in the connector.

## Must match NetSuite

- `POST /services/rest/query/v1/suiteql` runs the query **for real** against SQLite. Reject requests without `Prefer: transient` (400). Enforce `limit` ≤ 1000. Return `{ links, count, hasMore, items, offset, totalResults }`.
- `POST /services/rest/record/v1/{type}` returns **204** with `Location: <base>/services/rest/record/v1/{type}/{id}`. Reject a duplicate `externalId` for the same type with 400 and an `o:errorDetails` entry.
- `GET` and `PATCH /services/rest/record/v1/{type}/{id}` as NetSuite does (404 when missing). `{id}` may be `eid:<externalId>`. Datetimes in REST records are ISO UTC (`2026-12-06T20:47:04Z`); tables hold account-zone text (`America/Los_Angeles`).
- Duplicate externalId on create → 400 with `o:errorCode` `DUP_RCRD`. Bad references → 400 `INVALID_KEY_OR_REF` naming the field.
- Vendors: create and PATCH (`writeVendor`). Unknown body fields are ignored, as NetSuite does. Phone/fax with fewer than 7 digits or a malformed email → 400 `USER_ERROR`; duplicate `entityId` → 400 `DUP_ENTITY`. `addressBook.items` lines with an `id` edit that address, others are added. `GET` returns `addressBook` (items only with `expandSubResources=true`).
- Verify the OAuth 1.0a HMAC-SHA256 signature using the credentials in `seed/credentials.json`; 401 if it doesn't match. Reuse the connector's signing code to build the expected signature, but compare independently.
- Error bodies use NetSuite's format (see `src/netsuite/CLAUDE.md`).

## SQLite specifics (db.ts)

- Uses Node's built-in `node:sqlite` (`DatabaseSync`).
- Physical tables are named `ns_<table>` and carry a hidden `_written_at` (epoch ms) column. `openDb` creates a view per table under NetSuite's name; SuiteQL runs against the views, which drop `_written_at` and hide rows inside the visibility delay. Record endpoints and seed code use the `ns_` tables directly.
- `toSqlite()` translates SuiteQL before running it: `BUILTIN.DF(` → `BUILTIN_DF(`, and the SQLite reserved word `transaction` is quoted. String literals and quoted identifiers are left alone. Quote `"transaction"` yourself in the mock's own SQL.
- SuiteQL responses copy NetSuite: every value is a string, null columns are omitted from items, each item has `links: []`.

- Table and column names copy NetSuite's analytics tables: `vendor`, `customer`, `job`, `account`, `item`, `transaction`, `transactionline`, `previoustransactionlinelink` (payment → bill links), `entityaddress`, `customrecord_cseg_cost_code`, `customrecord_cseg_cost_type`, `projecttask`, `deletedrecord`.
- Register SQLite functions for NetSuite/Oracle SQL used by the connector: `TO_DATE(text, format)` → ISO text (date-only formats give date-only text), `TO_CHAR(date, format)`, `NVL(a, b)`, `BUILTIN.DF(x)` → x.
- Dates are stored as ISO text in the account time zone so comparisons work.
- Creating a record writes `datecreated` and `lastmodifieddate`.

## Chaos settings (chaos.ts)

Controlled by env vars so tests can turn them on:
- `MOCK_429_RATE` (0 to 1): share of requests answered with 429.
- `MOCK_LATENCY_MS`: added delay.
- `MOCK_VISIBILITY_DELAY_SECONDS`: a written record does not appear in SuiteQL results until this many seconds after its `lastmodifieddate`. Proves the connector's overlap window.

## Seed data (seed.ts)

Deterministic (fixed seed): 25 vendors (3 are persons, 2 inactive, some without addresses), 6 jobs with customers, a two-tier cost code segment (divisions → codes), cost types L/M/S/E/O, a chart of accounts including `2050 Retainage Payable` and job cost accounts, 15 vendor bills (some with retainage lines), 8 payments applied to bills. Keep IDs stable so tests can reference them.
