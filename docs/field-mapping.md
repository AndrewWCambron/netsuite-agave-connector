# Field mapping: Agave ↔ NetSuite

Agave field names come from Agave's Postman collection (`postman/AgaveAPI-2024-09-10.json`, request bodies). The collection has no response examples, so read-only fields marked **(verify)** should be checked against Agave's live API reference. NetSuite names are SuiteQL columns unless noted as a REST record field.

## All objects

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `id` | — | UUIDv5 of `accountId:objectType:netsuiteId`. **(verify** that Agave returns `id`) |
| `source_id` | `id` | NetSuite internal ID, as a string |
| `source_create_time` | `datecreated` / `createddate` | UTC ISO. **(verify)** |
| `source_update_time` | `lastmodifieddate` | UTC ISO; filterable |
| `source_data` | whole row | Only with `Include-Source-Data: true` |
| `filters[] {field, operator, value}` | `WHERE` | Operators: `=`, `!=`, `>`, `>=`, `<`, `<=`, `in`, `like` |
| `order_by[] {field, dir}` | `ORDER BY` | |
| `page`, `per_page` | `offset`, `limit` | `per_page` ≤ 1000 |

## Vendors (`vendor`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `name` | `companyname` | Person vendors (`isperson = 'T'`): `firstname || ' ' || lastname` |
| `alternate_name` | `entityid` | The vendor's code |
| `email` | `email` | |
| `phone` | `phone` | |
| `fax` | `fax` | |
| `website` | `url` | |
| `tax_number` | `taxidnum` | Never logged |
| `status` | `isinactive` | `'T'` → `Inactive`, else `Active` **(verify** field name) |
| `address.street_1`, `street_2`, `city`, `state`, `postal_code`, `country` | `entityaddress.addr1`, `addr2`, `city`, `state`, `zip`, `country` | Join on the default billing address (`vendor.defaultbillingaddress`). No address → `address: null` |
| bulk write `PATCH /vendors` `{creates[], updates[]}` | one REST call per record | Per-record results |

**Writes (`POST /vendors`, `PUT /vendors/{id}`, `PATCH /vendors`):**
- REST fields: `name` → `companyName` (person vendors: `firstName` = first word, `lastName` = the rest), `alternate_name` → `entityId` (NetSuite numbers the vendor if absent), `email`, `phone`, `fax`, `website` → `url`, `tax_number` → `taxIdNum`, `status` → `isInactive`. Create sets `subsidiary` from settings and `externalId = agave-<key>`.
- `address` → `addressBook.items[]`: create adds one line, default billing and shipping; update edits the default billing line in place by its line `id` (other addresses kept), or adds one. `country` is a two-letter code → `{ id }`. **(verify** address book PATCH in a real account)
- `PUT` is partial: only sent fields change; `null` clears `email`, `phone`, `fax`, `website`, `tax_number`, address parts **(verify** NetSuite REST clears on `null`). `name`, `alternate_name`, `status` and `address` can't be cleared.
- Bulk: HTTP 200, `{ creates: [{ index, status: "success", data } | { index, status: "error", error }], updates: [...] }` in request order **(verify** against Agave's response shape). At most 50 records. Records not started 5 s before the deadline → `timeout`.

Edge cases to test: person vendor, inactive vendor, vendor without address, update by `source_id:`.

## Projects (`job`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `name` | `companyname` | |
| `number` | `entityid` | |
| `status` | `entitystatus` (display text) | Map to Agave values; inactive jobs → `Inactive` |
| `type` | `jobtype` (display text) | |
| `start_date` | `startdate` | Date only |
| `completion_date` | `projectedenddate` | Falls back to `enddate` |
| `amount` | — | **(verify)** Depends on how the account stores contract value; `null` in v1 |
| `address.*` | `entityaddress` via `defaultbillingaddress` | |
| `customer_id` **(verify)** | `parent` | Agave ID of the customer |

## Cost codes and cost types

Depends on `settings.costCodeDesign`. Default `custom_segment`:

| Agave | NetSuite (custom segment) | Notes |
| --- | --- | --- |
| cost code `code` | `customrecord_<costCodeSegmentId>.name` (code part) | |
| cost code `name` | segment value description | |
| cost code `parent_id` | `parent` | Tiered codes |
| cost code `project_id` | — | `null` (segments aren't project-scoped) |
| cost code `status` | `isinactive` | |
| cost type `code`, `name`, `status` | `customrecord_<costTypeSegmentId>.name`, `description`, `isinactive` | Flat list, e.g. L, M, S, E, O. Used for **every** design; no segment configured → `/cost-types` is empty |
| line `cost_code_id` / `cost_type_id` | `transactionline.<costCodeSegmentId>` / `<costTypeSegmentId>` | |

`other_charge_item` (item with `itemtype = 'OthCharge'` whose `itemid` starts with a job's `entityid` + `-`):

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `code` | `itemid` between `{project number}-` and the last `.` | `P-301-03-100.L` → `03-100`. One record per code **and type**, so a code can repeat |
| `name` | `displayname` | |
| `project_id` | the job whose `entityid` prefixes `itemid` | |
| `parent_id` | — | `null`: no hierarchy |
| line `cost_code_id` | derived from the line's item | M6 |

`project_task` (`projecttask`, column names **(verify)**):

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `code`, `name` | `title` split at the first space when it starts with a code | `03-100 Formwork` → `03-100`, `Formwork`; otherwise `code` is null |
| `parent_id` | `parent` | |
| `project_id` | `project` | |
| `status` | `status` | `Completed` → `Inactive` **(verify)** |

See `design-decisions.md`.

## Ledger accounts and bank accounts (`account`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `name` | `fullname` | Includes parents (`Job Cost : Labor`). **(verify** whether Agave expects the number in `name`) |
| `number` | `acctnumber` | |
| `status` | `isinactive` | |
| `type` | `accttype` | Readable: `COGS` → `Cost of Goods Sold`. Filters accept either form |
| `description` | `description` | |
| `parent_id` | `parent` | Ledger account Agave ID |
| bank accounts | `account WHERE accttype = 'Bank'` | Read only. Own Agave ID type (`bank_account`); `ledger_account_id` points at the same account |

## Items (`item`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `name` | `itemid` | |
| `type` | `itemtype` | `OthCharge` → `Other Charge`, `NonInvtPart` → `Non-inventory Item`, ... Filters accept either form (`?type=Service`) |
| `status` | `isinactive` | |
| `description` | `purchasedescription` | Falls back to `displayname` |
| `unit_cost` | `cost` | Decimal string, decimals kept (`"7.75000"`) |
| `expense_account_id`, `income_account_id`, `asset_account_id` | `expenseaccount`, `incomeaccount`, `assetaccount` | Agave IDs of ledger accounts |

## Customers (`customer`) — after v1

| Agave | NetSuite |
| --- | --- |
| `name`, `email`, `phone`, `website` | `companyname`, `email`, `phone`, `url` |
| `addresses[]` | `entityaddress` |
| `status`, `terms` | `isinactive`, `terms` |

## AP invoices (`transaction WHERE type = 'VendBill'`, REST record `vendorBill`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `number` | `tranid` | REST: `tranId` |
| `issue_date` | `trandate` | REST: `tranDate` |
| `due_date` | `duedate` | REST: `dueDate` |
| `description` | `memo` | |
| `vendor_id` | `entity` | REST: `entity: { id }` |
| `type` | `"Vendor Bill"` | `VendCred` rows → `"Vendor Credit"`; `/ap-invoices` returns both. Filter accepts either form |
| `total_amount` **(verify)** | `foreigntotal` | Amount due: equals the sum of line amounts, including negative retainage |
| `status` **(verify)** | `BUILTIN.DF(status)` | Open / Paid In Full / Pending Approval |
| `contract {id, type}` | PO the bill was created from | `null` in v1. Later: **(verify)** via `transactionline.createdfrom`; `type` = `purchase_order` or `subcontract` |
| `line_items[]` | `transactionline WHERE mainline = 'F' AND taxline = 'F'` | One lines query per page of invoices (`IN (...)`) |

### AP invoice line items

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `id` | — | UUIDv5 of `accountId:ap_invoice_line_item:<bill id>:<line id>` (line IDs repeat across bills) |
| `source_id` | `transactionline.id` | Unique only within the bill: `/ap-invoices/{id}/line-items/source_id:2` |
| `ap_invoice_id` | `transaction` | |
| `number` | `linesequencenumber` | |
| `type` | item line → `ItemBasedExpenseLineDetail`; expense line → `AccountBasedExpenseLineDetail` | REST: `item.items[]` vs `expense.items[]` |
| `amount` | `netamount` (sign flipped for bills; kept for vendor credits **(verify)**) | REST: `amount` |
| `quantity`, `unit_cost` | `quantity`, `rate` | Item lines only |
| `description` | `memo` | REST: item `description`, expense `memo` |
| `item_id` | `item` | Item lines |
| `ledger_account_id` | `expenseaccount` | Expense lines. Collection also shows `account_id`; accept both on write |
| `customer_id` | `entity` on the line (the job) | Agave ID of the **project** (resolves at `/projects`). REST: `customer: { id }` |
| `status` | `isbillable` | `Billable` / `NotBillable` |
| `cost_code_id`, `cost_type_id` | segment columns | Cost code per design: segment column; the line's item if it is a cost-code item of the line's job; `projecttask` **(verify)**. Cost type: cost type segment column |
| `contract.line_item_id` | `createdfrom` line | **(verify)** |

**Writes (`POST /ap-invoices`):**
- Line type: `item_id` (or, with `other_charge_item`, `cost_code_id`) → item sublist; otherwise expense sublist. A sent `type` must match.
- Expense account: `ledger_account_id` (or `account_id`), else `settings.costTypeAccounts[<cost type code>]`, else `settings.defaultJobCostAccountId`.
- Cost code: `custom_segment` → `<costCodeSegmentId>: {id}`; `other_charge_item` → the line's `item`; `project_task` → `projectTask: {id}` **(verify)**. Cost type → `<costTypeSegmentId>: {id}`.
- `status` → `isBillable`; `description` → item `description` / expense `memo`; `quantity`, `unit_cost` → `quantity`, `rate`.
- Header: `vendor_id` → `entity`, `number` → `tranId`, `issue_date` → `tranDate`, `due_date` → `dueDate`, `description` → `memo`, `subsidiary` from settings, `externalId = agave-<idempotency key>` (`source_data` can't override it).
- Not in v1 (422 `unsupported_field`): `contract` on header or lines, `type: "Vendor Credit"`.
- The response lists item lines first, then expense lines.

**Retainage:** an `AccountBasedExpenseLineDetail` line with `ledger_account_id` = Retainage Payable and a negative `amount`. Release: a later bill with a positive line on the same account. Edge cases: bill with retainage, bill without, retainage on the wrong account (422), totals that don't add up (422).

## AP payments (`transaction WHERE type = 'VendPymt'`)

| Agave | NetSuite | Notes |
| --- | --- | --- |
| `number` | `tranid` | Check number |
| `payment_date` | `trandate` | |
| `total_amount` | `foreigntotal` | |
| `description` | `memo` | |
| `vendor_id` | `entity` | |
| `bank_account_id` | `account` (main line) | |
| `status` | `BUILTIN.DF(status)` | `Voided` when `voided = 'T'`; then `total_amount` is `0.00` and there are no line items (NetSuite removes the links) |
| `payment_method` | — | `Check` if `tobeprinted = 'T'` or `tranid` is a number (check number), else `Electronic`. With `settings.paymentMethodField`, `BUILTIN.DF(t.<field>)` instead |
| line `ap_invoice_id` | `previoustransactionlinelink.previousdoc` where `nextdoc` = the payment | **(verify** join in a real account) |
| line `total_amount` | `previoustransactionlinelink.foreignamount` | |
| line `discount_taken_amount` | — | `null` in v1: the link has no discount **(verify** where NetSuite keeps it) |
| line `source_id` | `nextline` | Agave ID from `<payment id>:<nextline>` |

Edge cases: one payment applied to two bills, a voided payment.

## Purchase orders and subcontracts (`transaction WHERE type = 'PurchOrd'`) — after v1

| Agave | NetSuite |
| --- | --- |
| `number`, `name`, `description` | `tranid`, `memo`, `memo` |
| `order_date`, `delivery_date` | `trandate`, `duedate` |
| `vendor_id`, `project_id` | `entity`, line `entity` |
| `status`, `terms` | `status`, `terms` |
| line `item_id`, `description`, `quantity`, `unit_cost`, `unit_of_measure`, `amount` | `item`, `memo`, `quantity`, `rate`, `units`, `netamount` |

Subcontracts = purchase orders with `customform = settings.subcontractFormId`.
