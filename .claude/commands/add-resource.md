Add support for the Agave resource: $ARGUMENTS

Follow this checklist in order. Do not skip steps.

1. Read `docs/field-mapping.md` for this resource. If it isn't there, stop and ask which NetSuite record and fields it maps to.
2. Read `src/mappers/types.ts` and one finished mapper (`src/mappers/vendor.ts`) as the pattern to copy.
3. Add the zod schemas to `src/agave/schemas/<resource>.ts`: the response object, and the create/update bodies if the resource is writable. Field names must match Agave's Postman collection in `postman/`.
4. Add the NetSuite row type to `src/netsuite/types.ts`.
5. Write `src/mappers/<resource>.ts` implementing `Mapper`, including `filterFields`.
6. Write `test/unit/mappers/<resource>.test.ts` with fixtures: a normal row, a row with nulls, and every edge case listed in `docs/field-mapping.md`. Run `npm test` and make it pass before going on.
7. Add seed data for the resource in `mock-netsuite/src/seed.ts` and its table in `mock-netsuite/src/schema.sql` if missing.
8. Add `src/routes/<resource>.ts` using `listResource`, `showResource` (and `createResource` / `updateResource` if writable). Register it in `src/app.ts`.
9. Add an end-to-end test in `test/e2e/<resource>.test.ts`.
10. Update `docs/file-plan.md` with the new files and exported functions.
11. Run `npm run typecheck && npm run lint && npm test && npm run test:e2e`. Report what passed.
