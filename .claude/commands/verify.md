Run the full verification and report the results.

1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. `npm run test:e2e`
5. `npm run collection`

For each step, report pass or fail. For failures, show the first error and propose a fix, but do not change code unless I ask. Then check the diff since the last commit against the rules in `CLAUDE.md` (especially: no NetSuite data stored or logged, SuiteQL built only through `SuiteQLBuilder`, writes go through `withIdempotency`) and list any violations.
