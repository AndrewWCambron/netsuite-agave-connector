# Architecture

One Lambda behind API Gateway handles every request. DynamoDB holds only IDs, idempotency records and account settings. NetSuite stays the source of truth.

```
Caller ──HTTPS──▶ API Gateway ──▶ Connector Lambda ──signed HTTPS──▶ NetSuite (mock in dev)
                                      │        │
                          credentials │        │ IDs, idempotency, settings
                                      ▼        ▼
                              Secrets Manager  DynamoDB (IdMap, Idempotency, Accounts)
```

## Read workflow (e.g. `GET /vendors`)

1. API Gateway passes the request to the Lambda (Hono app).
2. `authMiddleware` checks `Client-Id` / `Client-Secret`, hashes `Account-Token`, loads the account from the Accounts table and its NetSuite credentials from Secrets Manager (cached 5 minutes).
3. The route validates path, query, headers and body with zod.
4. Path IDs are resolved: Agave UUID → IdMap lookup; `source_id:123` → used directly.
5. The mapper builds SuiteQL with `SuiteQLBuilder`: Agave `filters` → `WHERE`, `order_by` → `ORDER BY`, `page` / `per_page` → `offset` / `limit`.
6. `NetSuiteClient.suiteql` calls `POST /services/rest/query/v1/suiteql` with `Prefer: transient`, signed, with retries on 429/5xx.
7. `mapper.toAgave` maps each row; Agave IDs are computed (UUIDv5) and new pairs written to IdMap.
8. `source_data` (raw row) is added when `Include-Source-Data: true`.
9. The response returns; the log line has endpoint, account, count, NetSuite time and status only.

## Write workflow (e.g. `POST /ap-invoices`)

1. Authenticate and validate as above.
2. `withIdempotency` claims the key (`Idempotency-Key` header, or a hash of account + body) with a conditional put. Done → return saved result. In progress → 409. Same key, different body → 422.
3. `resolveReferences` turns every Agave ID in the body into a NetSuite ID (vendor, project, cost code, cost type, item, ledger account). Any missing → 422 naming it.
4. `validateRetainage` checks retainage lines (negative amount, Retainage Payable account) and that lines sum to the header total.
5. `mapper.toNetSuite` builds the `vendorBill` body: item lines → item sublist, account lines → expense sublist, job + cost code fields per line, `externalId = agave-<key>`.
6. `NetSuiteClient.create` → 204 + `Location`; the internal ID is parsed from it.
7. IDs for the bill and its lines go to IdMap; the idempotency record is marked done with the new IDs (TTL 24 h).
8. The bill is read back through the read path and returned, so the response equals a later `GET`.

## Change queries

- Callers keep their own "last synced" time and pass `source_update_time >= <time>` as a filter. The connector stores no cursor.
- The connector subtracts `CHANGE_QUERY_OVERLAP_MINUTES` (default 5) because changes can take a short while to appear in SuiteQL. Callers may see a record twice; IDs are stable, so that's safe.
- Change queries sort by `lastmodifieddate, id`.
- Deleted records: `GET /<resource>?include_deleted=true` adds rows from NetSuite's deleted-records table since the same time, returned with `status: "Deleted"`.
- First pull: no filter; the caller pages with `page` / `per_page` (≤ 1000).

## DynamoDB tables

| Table | Partition key | Attributes | TTL |
| --- | --- | --- | --- |
| IdMap | `agaveId` | `accountId`, `objectType`, `netsuiteId`, `parentAgaveId` | none |
| Idempotency | `pk` = `accountId#key` | `status`, `requestHash`, `result`, `error`, `expiresAt` | `expiresAt`, 24 h |
| Accounts | `accountTokenHash` | `accountId`, `clientId`, `clientSecretHash`, `netsuiteAccountId`, `secretArn`, `timeZone`, settings (below) | none |

Account settings: `subsidiaryId`, `costCodeDesign`, `costCodeSegmentId`, `costTypeSegmentId`, `retainageAccountId`, `defaultJobCostAccountId`, `costTypeAccounts` (map), `subcontractFormId`, `paymentMethodField`.

## Auth

- Inbound: `API-Version` (`2021-11-21`), `Client-Id`, `Client-Secret`, `Account-Token`, optional `Include-Source-Data`, `Idempotency-Key`. Secrets compared as hashes in constant time.
- Outbound: NetSuite token-based auth (OAuth 1.0a, HMAC-SHA256). Credentials in Secrets Manager, one secret per account.

## Errors

| Situation | Status | `error.code` | Retry |
| --- | --- | --- | --- |
| Missing or bad caller credentials | 401 | `unauthorized` | no |
| Invalid request / unknown filter field | 400 | `invalid_request` | no |
| Reference not found | 422 | `missing_reference` | no |
| Retainage or totals invalid | 422 | `invalid_retainage` / `totals_mismatch` | no |
| Same idempotency key, other body | 422 | `idempotency_conflict` | no |
| Same idempotency key, still running | 409 | `request_in_progress` | caller later |
| NetSuite validation error | 400 | `netsuite_rejected` (+ `source_error`) | no |
| NetSuite credentials invalid | 401 | `netsuite_auth_failed` | no |
| NetSuite busy after 3 tries | 503 | `netsuite_unavailable` | caller later |
| Would exceed 25 s | 504 | `timeout` | narrower page |

## Deployment

CDK app with two stacks: `ConnectorStack` (HTTP API, Lambda Node 24 arm64, three on-demand tables, IAM scoped to them and to `netsuite/*` secrets) and `MockNetSuiteStack` (a second Lambda serving the mock, with its SQLite file bundled and copied to `/tmp` on cold start). The connector reads the mock URL from `NETSUITE_BASE_URL_OVERRIDE`. Deploy for the demo, then destroy.
