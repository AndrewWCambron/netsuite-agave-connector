# Design decisions

Five Agave concepts have no direct NetSuite equivalent. Each is a per-account setting with a default.

## 1. Cost codes and cost types

**NetSuite lacks:** any built-in cost code or cost type.

**Default: custom segments.** Contractors usually add a "Cost Code" custom segment (tiered: division → code) and a "Cost Type" segment (flat: L, M, S, E, O). Segment values appear on each transaction line. This is the only option that supports Agave's `parent_id` for tiered codes, and it keeps codes independent of items.

**Alternatives (setting `costCodeDesign`):**
- `other_charge_item`: one "other charge" item per project + code + type, named `{project number}-{code}.{type}`. This is how Procore's own NetSuite connector represents cost codes. Simple, but items aren't project-scoped, so the project number has to live in the name, and there is no hierarchy.
- `project_task`: NetSuite project tasks as cost codes. Fits accounts that already use project task costing.

All three sit behind one `CostCodeStrategy` interface, so the rest of the code doesn't know which is active. The strategy is chosen per request from the account's settings.

**Cost types** come from the cost type custom segment (`costTypeSegmentId`) under every design. The `.{type}` suffix of an other-charge item has no NetSuite record of its own, so it can't get a stable numeric `source_id`; deriving cost types from item names was dropped for that reason. With no cost type segment, `/cost-types` returns `[]`.

## 2. Retainage on AP invoices

**NetSuite lacks:** a retainage field on vendor bills. **Agave lacks:** a retainage field on AP invoices (none appears in its collection).

**Decision:** retainage is an ordinary account-based line on a "Retainage Payable" liability account with a negative amount. A $100,000 bill with 10% held has a $100,000 line to the job cost account and a −$10,000 line to Retainage Payable, so the bill total is $90,000 (due now), job cost shows the full $100,000, and the liability tracks what's still owed. Releasing it later is a new bill with a +$10,000 line to Retainage Payable.

This fits Agave's existing model without an extra field. The connector validates it on write: amount negative, account = the configured Retainage Payable account, lines total = header total.

## 3. Subcontracts

**NetSuite lacks:** a subcontract record. Contractors use purchase orders, often with a dedicated custom form.

**Decision:** `/subcontracts` lists purchase orders whose `customform` = `settings.subcontractFormId`; `/purchase-orders` lists the rest. Designed now, built after v1.

## 4. AP payment method

**NetSuite lacks:** a single "payment method" field on vendor payments.

**Decision:** `Check` when the payment has a check number or is marked to be printed, otherwise `Electronic`. Accounts that track the method in a custom field can point `settings.paymentMethodField` at it.

## 5. Change tracking

**NetSuite lacks:** a "changes since" endpoint or outbound webhooks without custom scripts.

**Decision:** callers filter on `source_update_time`, which becomes `lastmodifieddate >=` in SuiteQL, minus a 5-minute overlap because changes can take a short while to appear in SuiteQL. The caller keeps its own cursor, so a lost response can't skip changes, and the connector stays stateless. Deleted records come from NetSuite's deleted-records table on request.

**Not in v1:** push webhooks. Design for later: an EventBridge schedule runs the same change queries per account, puts changes on SQS, and a processor sends Agave-style webhooks; a SuiteScript User Event script could push in near real time, with polling kept as a fallback.

## Other choices worth stating

- **Agave IDs are UUIDv5**, computed from account, object type and NetSuite ID. Agave's own IDs look like UUIDv5 (third group starts with 5). Forward mapping needs no lookup; IdMap only serves the reverse.
- **No NetSuite data at rest.** Only IDs, idempotency results and settings are stored. Tax IDs and bank details never land in this service.
- **On-demand, not cached.** Every read goes to NetSuite. A 30–60 second cache is the first thing to add if NetSuite's concurrency limit becomes a problem.
- **List requests follow Agave's collection.** Filters and `order_by` arrive in a GET body or as `?filters[]=<json>`; plain `?field=value` parameters are `=` filters. Every field must be in the mapper's allow-list, so unknown query parameters get 400. GET bodies can't travel in a web `Request`, so `src/lambda-event.ts` and `src/routes/request.ts` carry them around the adapters.
- **`source_data.<field>` filters are rejected.** Agave's collection uses them, but they would put a caller-chosen column name into SuiteQL (rule 2). Supporting them later needs a per-account allow-list of raw columns.
- **`Project-Id` on `/vendors` is ignored in v1.** NetSuite vendors aren't project-scoped. A later version could return vendors with bills or POs on that job.
- **List responses are plain JSON arrays** with `page` / `per_page` paging. **(verify** against Agave's API reference; the collection has no response examples.)
- **Deleted records** (`include_deleted=true`) are appended to the last page as `{ id, source_id, source_create_time: null, source_update_time, status: "Deleted" }`, at most 1000 per request; narrow with `source_update_time`.
- **Idempotent creates survive crashes.** The idempotency record is claimed only after references and rules pass, so a 422 never uses up a key. A claim still "in progress" after 60 s (twice the Lambda timeout) is taken over, and a failed one can be retried with the same body; either way the connector first asks NetSuite for `eid:agave-<key>` over REST (which, unlike SuiteQL, sees new records at once) before creating. A retried POST that NetSuite rejects as a duplicate externalId is resolved the same way. So one key never makes two bills.
- **Write responses are read back over REST**, not SuiteQL, because SuiteQL can lag new records by minutes. The REST record lists the item sublist before the expense sublist, so response lines can come back in a different order than sent.
- **Creates return 200, not 201.** Agave's Postman collection tests every POST and PUT for `200` and then checks that each field sent comes back in the response, so the connector answers creates the way Agave does.
