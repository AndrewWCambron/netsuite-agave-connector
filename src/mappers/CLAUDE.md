# src/mappers: NetSuite ↔ Agave translation

One file per Agave object. Each exports one object implementing `Mapper` (see `types.ts`). Mappers are pure: no I/O, no clock, no randomness. Everything they need arrives as arguments (`AccountSettings`, `ResolvedRefs`, an `IdContext` for computing Agave IDs).

The source of truth for field names is `docs/field-mapping.md`. If you change a mapping, update that file in the same change.

## What a mapper provides

- `objectType`: Agave's name, e.g. `vendor`, `ap_invoice`.
- `netsuiteRecordType`: REST record type, e.g. `vendor`, `vendorBill`.
- `filterFields`: allow-list of Agave filter fields → SuiteQL column expressions. Anything not here is rejected with 400.
- `listQuery(where, order, settings)`: a `SuiteQLBuilder` for the list endpoint. `where` and `order` arrive already translated from Agave's filters by `src/agave/filters.ts`; no limit/offset (the service adds paging).
- `byIdQuery(netsuiteId, settings)`: the same query narrowed to one record.
- `toAgave(row, ctx)`: one NetSuite row → Agave object (`ctx` = `MapContext`: IDs, settings, whether to include `source_data`).
- `toNetSuite(body, refs, settings)` (writable objects only): Agave create/update body → NetSuite REST body.
- `referencesOf(body)` (writable objects only): which Agave IDs in a body must be resolved before writing.

## Shared rules

- Always set `id` (computed UUIDv5), `source_id` (NetSuite internal ID as string), `source_create_time`, `source_update_time` (UTC ISO).
- Missing NetSuite values map to `null`, never `undefined` and never `""`.
- Money out: strings with two decimals. Money in: parse with `parseMoney` to integer cents.
- Booleans in NetSuite SuiteQL rows are `'T'` / `'F'`; convert with `fromNsBool`.
- `isinactive` → Agave `status`: `'T'` → `"Inactive"`, otherwise `"Active"`.

## Design decisions that live here

- **Cost codes** (`cost-code.ts`): strategy chosen per account by `settings.costCodeDesign`: `custom_segment` (default), `other_charge_item`, `project_task`. One strategy object per design behind the same mapper.
- **Cost code segment names:** a custom segment's script ID (e.g. `cseg_cost_code`) differs per account, so it comes from `settings.costCodeSegmentId` / `settings.costTypeSegmentId`. The segment's values live in `customrecord_<segment id>`; transaction lines carry the value in a column named after the segment ID.
- **Retainage** (`retainage.ts`): Agave's AP invoice has no retainage field, so retainage is an ordinary `AccountBasedExpenseLineDetail` line whose `ledger_account_id` is the Retainage Payable account and whose amount is negative. The mapper does not hide or reshape it. `retainage.ts` only validates it on write (negative amount, account = `settings.retainageAccountId`, header total = lines total) and identifies it on read for logging and tests. A retainage release is a later bill with a positive line on the same account.
- **Line types:** `ItemBasedExpenseLineDetail` ↔ NetSuite item sublist; `AccountBasedExpenseLineDetail` ↔ expense sublist.
- **Subcontracts** read purchase orders whose `customform` equals `settings.subcontractFormId`.
