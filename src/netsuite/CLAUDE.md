# src/netsuite: talking to NetSuite

Everything that knows NetSuite's HTTP API lives here. Nothing outside this folder builds NetSuite URLs or headers.

## Endpoints used

| Purpose | Method and path | Notes |
| --- | --- | --- |
| Reads | `POST /services/rest/query/v1/suiteql?limit=&offset=` | Body `{ "q": "<SuiteQL>" }`. Header `Prefer: transient` is required. Response: `items`, `hasMore`, `totalResults`, `count`, `offset`. |
| Get one record | `GET /services/rest/record/v1/{type}/{id}` | Use for full write-back responses only; lists use SuiteQL. `{id}` may be `eid:<externalId>` (`findByExternalId`); REST sees new records immediately, SuiteQL may not. |
| Create | `POST /services/rest/record/v1/{type}` | Returns **204** and a `Location` header ending in the new internal ID. A repeated `externalId` → 400 `DUP_RCRD` (**verify** the code); `isDuplicateRecord(err)`. |
| Update | `PATCH /services/rest/record/v1/{type}/{id}` | Returns 204. |

Base URL: `https://<account-id>.suitetalk.api.netsuite.com` (account ID lowercased, `_` → `-`). Locally and in the deployed demo it is the mock server, set by `NETSUITE_BASE_URL_OVERRIDE`.

## Auth (auth.ts)

Token-based authentication = OAuth 1.0a with `HMAC-SHA256`. Credentials: `accountId` (realm), `consumerKey`, `consumerSecret`, `tokenId`, `tokenSecret`.
- Signature base string = `METHOD&encode(url without query)&encode(sorted params)`, where params include all `oauth_*` values **and every query parameter** (`limit`, `offset`).
- Signing key = `encode(consumerSecret)&encode(tokenSecret)`.
- `Authorization: OAuth realm="<ACCOUNT_ID>", oauth_consumer_key=..., oauth_token=..., oauth_signature_method="HMAC-SHA256", oauth_timestamp=..., oauth_nonce=..., oauth_version="1.0", oauth_signature=...`
- `nonce` and `timestamp` come from injected functions so tests are deterministic.

## SuiteQL (suiteql.ts)

- Only `SuiteQLBuilder` produces query text. No string concatenation of user values anywhere else.
- `escapeLiteral`: strings → `'...'` with `'` doubled; numbers must be finite; booleans → `'T'` / `'F'`.
- Dates: `TO_DATE('2026-12-01 14:00:00', 'YYYY-MM-DD HH24:MI:SS')`, already converted to the account time zone.
- Change queries order by `lastmodifieddate, id` so paging is stable.
- The endpoint takes no bind parameters, so validation + escaping is the only defense. Unit-test injection attempts.

## Retries (retry.ts)

Retry on 429, 500, 502, 503, 504 and network errors. Exponential backoff with full jitter: base 200 ms, max 3 attempts, cap 2 s. Respect `Retry-After` if present. Never retry other 4xx.

## Concurrency

NetSuite limits concurrent requests per account. `NetSuiteClient` takes a per-account semaphore (default 4 in-flight calls per Lambda instance).

## Missing columns

SuiteQL omits null columns from each item. Pass the selected column names as `columns` to `suiteql()` / `suiteqlOne()` so they come back as `null` instead of missing.

## Errors (errors.ts)

NetSuite errors look like `{ "type", "title", "status", "o:errorDetails": [{ "detail", "o:errorCode", "o:errorPath"? }] }`. `parseNetSuiteError` turns them into `NetSuiteError` with `status`, `code`, `detail`. Services convert that to `ApiError` with `source_error` set to the original detail.
