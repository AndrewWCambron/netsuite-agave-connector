# Demo script (about 2 minutes)

Record after `npm run deploy` and `npm run setup-account -- --target aws ...` (see the README). Set these in the terminal first:

```bash
export API=<ApiUrl output>
H=(-H "API-Version: 2021-11-21" -H "Client-Id: <id>" -H "Client-Secret: <secret>" -H "Account-Token: <token>" -H "Content-Type: application/json")
```

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | README top, then `$API/docs` in the browser | "Agave lists NetSuite as coming soon. This is that connector: Agave's endpoints in front of NetSuite, deployed on AWS. NetSuite has no free account, so it runs against a mock that executes real SuiteQL and checks OAuth signatures." |
| 0:15 | `curl -s "${H[@]}" "$API/vendors?per_page=3" \| jq` | "Agave's request shape: UUIDs computed from NetSuite IDs, and `source_id:` works too." |
| 0:30 | `curl -s "${H[@]}" "$API/ap-invoices/source_id:1001" \| jq '.line_items[] \| {amount, ledger_account_id}'` | "Retainage isn't a field in NetSuite or Agave. It's a negative line on Retainage Payable, so job cost keeps the full amount." |
| 0:45 | POST a bill twice with `-H "Idempotency-Key: demo-1"`; show `Idempotent-Replayed: true` and the same `id` | "Retrying a create never makes a second bill: an idempotency key in DynamoDB plus NetSuite's externalId." |
| 1:05 | POST with `vendor_id: "source_id:99999"` → 422 | "Every reference is checked before writing; nothing is half-written." |
| 1:15 | `curl -s "${H[@]}" "$API/ap-payments/source_id:2001" \| jq '.line_items'` | "One payment, two bills." |
| 1:25 | `COLLECTION_URL=$API ... npm run collection` | "Agave's own Postman collection against the deployed connector: 27 requests, judged by its own tests." |
| 1:45 | The CloudWatch log line of a request | "Logs carry IDs, counts and timings, never record data. Then `npm run destroy`." |

AP invoice body for 0:45:

```json
{ "vendor_id": "source_id:101", "number": "DEMO-1", "issue_date": "2026-12-01",
  "line_items": [
    { "amount": "10000.00", "ledger_account_id": "source_id:7", "customer_id": "source_id:301", "cost_code_id": "source_id:505", "cost_type_id": "source_id:603" },
    { "amount": "-1000.00", "ledger_account_id": "source_id:4", "description": "Retainage 10%" } ] }
```
