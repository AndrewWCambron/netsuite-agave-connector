# Design decisions

Five Agave concepts have no direct NetSuite equivalent. Each is a per-account setting with a default.

## 1. Cost codes and cost types

**NetSuite lacks:** any built-in cost code or cost type.

**Default: custom segments.** Contractors usually add a "Cost Code" custom segment (tiered: division → code) and a "Cost Type" segment (flat: L, M, S, E, O). Segment values appear on each transaction line. This is the only option that supports Agave's `parent_id` for tiered codes, and it keeps codes independent of items.

**Alternatives (setting `costCodeDesign`):**
- `other_charge_item`: one "other charge" item per project + code + type, named `{project number}-{code}.{type}`. This is how Procore's own NetSuite connector represents cost codes. Simple, but items aren't project-scoped, so the project number has to live in the name, and there is no hierarchy.
- `project_task`: NetSuite project tasks as cost codes. Fits accounts that already use project task costing.

All three sit behind one `CostCodeStrategy` interface, so the rest of the code doesn't know which is active.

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
