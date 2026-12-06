import { describe, expect, it } from 'vitest';
import { filtersToWhere, orderByToSql, parseListQuery, toLimitOffset } from '../../../src/agave/filters.js';
import type { FilterFieldMap } from '../../../src/mappers/types.js';
import { expr } from '../../../src/netsuite/suiteql.js';
import { applyOverlap } from '../../../src/services/change-query.js';

const FIELDS: FilterFieldMap = {
  name: { column: expr("NVL(v.companyname, v.firstname || ' ' || v.lastname)"), type: 'string' },
  email: { column: 'v.email', type: 'string' },
  status: { column: 'v.isinactive', type: 'string', toNetSuite: (s) => (s === 'Active' ? 'F' : s === 'Inactive' ? 'T' : null) },
  amount: { column: 't.foreigntotal', type: 'number' },
  issue_date: { column: 't.trandate', type: 'date' },
  source_update_time: { column: 'v.lastmodifieddate', type: 'datetime' },
  is_billable: { column: 'tl.isbillable', type: 'boolean' },
  customer_id: { column: 'j.parent', type: 'id', objectType: 'customer' },
  internal: { column: 'v.internal', type: 'string', sortable: false },
};
const LA = 'America/Los_Angeles';
const resolve = (_type: string, raw: string) => Promise.resolve(raw === 'source_id:5' ? '5' : '42');

describe('parseListQuery', () => {
  it('reads defaults', () => {
    expect(parseListQuery({}, undefined)).toEqual({ page: 1, per_page: 100, filters: [], order_by: [], include_deleted: false });
  });

  it('merges body filters, filters[] query params and plain params', () => {
    const q = parseListQuery(
      { page: ['2'], per_page: ['50'], 'filters[]': ['{"field":"email","operator":"LIKE","value":"%@x.com"}'], status: ['Active'], include_deleted: ['true'] },
      { filters: [{ field: 'amount', operator: 'IN', value: [1, 2] }], order_by: [{ field: 'name', dir: 'desc' }] },
    );
    expect(q).toEqual({
      page: 2, per_page: 50, include_deleted: true,
      filters: [
        { field: 'amount', operator: 'in', value: [1, 2] },
        { field: 'email', operator: 'like', value: '%@x.com' },
        { field: 'status', operator: '=', value: 'Active' },
      ],
      order_by: [{ field: 'name', dir: 'DESC' }],
    });
  });

  it('rejects bad input with 400', () => {
    const bad: Array<[Record<string, string[]>, unknown]> = [
      [{ per_page: ['1001'] }, undefined],
      [{ page: ['0'] }, undefined],
      [{ page: ['1', '2'] }, undefined],
      [{ 'filters[]': ['{nope'] }, undefined],
      [{}, { filters: 'x' }],
      [{}, { filters: [{ field: 'a', operator: 'between', value: 1 }] }],
      [{}, { filters: [{ field: 'a', operator: 'in', value: 1 }] }],
      [{}, { filters: [{ field: 'a', operator: '=', value: [1] }] }],
      [{}, { order_by: [{ field: 'a', dir: 'sideways' }] }],
      [{}, []],
      [{ page: ['101'], per_page: ['1000'] }, undefined],
    ];
    for (const [query, body] of bad) {
      expect(() => parseListQuery(query, body), JSON.stringify([query, body])).toThrow(expect.objectContaining({ status: 400 }));
    }
  });
});

describe('filtersToWhere', () => {
  it('translates every operator and type with escaping', async () => {
    const where = await filtersToWhere([
      { field: 'name', operator: '=', value: "O'Brien" },
      { field: 'email', operator: 'like', value: '%@x.com' },
      { field: 'status', operator: '!=', value: 'Inactive' },
      { field: 'amount', operator: '>=', value: '100.5' },
      { field: 'amount', operator: 'in', value: [1, 2] },
      { field: 'issue_date', operator: '<', value: '2026-12-01' },
      { field: 'source_update_time', operator: '>', value: '2026-12-01T22:00:00Z' },
      { field: 'is_billable', operator: '=', value: true },
      { field: 'customer_id', operator: '=', value: 'source_id:5' },
    ], FIELDS, LA, resolve);
    expect(where.map((c) => c.sql)).toEqual([
      "NVL(v.companyname, v.firstname || ' ' || v.lastname) = 'O''Brien'",
      "v.email LIKE '%@x.com'",
      "v.isinactive != 'T'",
      't.foreigntotal >= 100.5',
      't.foreigntotal IN (1, 2)',
      "t.trandate < TO_DATE('2026-12-01', 'YYYY-MM-DD')",
      "v.lastmodifieddate > TO_DATE('2026-12-01 14:00:00', 'YYYY-MM-DD HH24:MI:SS')",
      "tl.isbillable = 'T'",
      'j.parent = 5',
    ]);
  });

  it('rejects unknown fields (including source_data.*), wrong types and like on non-text', async () => {
    const cases = [
      { field: 'nickname', operator: '=', value: 'x' },
      { field: 'source_data.companyname', operator: '=', value: 'x' },
      { field: '__proto__', operator: '=', value: 'x' },
      { field: 'amount', operator: '=', value: 'lots' },
      { field: 'amount', operator: '=', value: true },
      { field: 'issue_date', operator: '=', value: 'yesterday' },
      { field: 'source_update_time', operator: '>=', value: "2026-12-01') OR ('1'='1" },
      { field: 'is_billable', operator: '=', value: 'maybe' },
      { field: 'status', operator: '=', value: 'Archived' },
      { field: 'amount', operator: 'like', value: '1%' },
    ] as const;
    for (const f of cases) {
      await expect(filtersToWhere([f as never], FIELDS, LA, resolve), JSON.stringify(f)).rejects.toMatchObject({ status: 400 });
    }
  });
});

describe('orderByToSql', () => {
  it('maps fields and rejects unknown or unsortable ones', () => {
    expect(orderByToSql([{ field: 'email', dir: 'DESC' }], FIELDS)).toEqual([{ column: 'v.email', dir: 'DESC' }]);
    expect(() => orderByToSql([{ field: 'nope', dir: 'ASC' }], FIELDS)).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => orderByToSql([{ field: 'internal', dir: 'ASC' }], FIELDS)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe('toLimitOffset', () => {
  it('converts page/per_page', () => {
    expect(toLimitOffset(1, 100)).toEqual({ limit: 100, offset: 0 });
    expect(toLimitOffset(3, 25)).toEqual({ limit: 25, offset: 50 });
  });
});

describe('applyOverlap', () => {
  it('moves source_update_time lower bounds back and turns > into >=', () => {
    expect(applyOverlap([
      { field: 'source_update_time', operator: '>', value: '2026-12-01T08:00:00Z' },
      { field: 'source_update_time', operator: '<', value: '2026-12-02T08:00:00Z' },
      { field: 'name', operator: '>', value: 'M' },
    ], 5)).toEqual([
      { field: 'source_update_time', operator: '>=', value: '2026-12-01T07:55:00Z' },
      { field: 'source_update_time', operator: '<', value: '2026-12-02T08:00:00Z' },
      { field: 'name', operator: '>', value: 'M' },
    ]);
  });
});
