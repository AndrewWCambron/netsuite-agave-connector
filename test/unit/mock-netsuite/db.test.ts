import { describe, expect, it } from 'vitest';
import { toChar, toDate, toSqlite } from '../../../mock-netsuite/src/db.js';

describe('toDate', () => {
  it('parses the formats the connector sends', () => {
    expect(toDate('2026-12-01 14:05:09', 'YYYY-MM-DD HH24:MI:SS')).toBe('2026-12-01 14:05:09');
    expect(toDate('2026-12-01', 'YYYY-MM-DD')).toBe('2026-12-01');
    expect(() => toDate('12/01/2026', 'YYYY-MM-DD')).toThrow(/does not match/);
  });
});

describe('toSqlite', () => {
  it('rewrites BUILTIN.DF', () => {
    expect(toSqlite('SELECT builtin.df(status) FROM vendor')).toBe('SELECT BUILTIN_DF(status) FROM vendor');
  });
});

describe('toSqlite reserved words', () => {
  it('quotes transaction outside string literals only', () => {
    expect(toSqlite(`SELECT tl.transaction FROM transaction t JOIN transactionline tl ON tl.transaction = t.id WHERE t.memo LIKE '%transaction%' AND t.memo <> 'it''s transaction' AND "transaction" IS NOT NULL`))
      .toBe(`SELECT tl."transaction" FROM "transaction" t JOIN transactionline tl ON tl."transaction" = t.id WHERE t.memo LIKE '%transaction%' AND t.memo <> 'it''s transaction' AND "transaction" IS NOT NULL`);
  });
});

describe('toChar', () => {
  it('formats stored dates', () => {
    expect(toChar('2026-12-01 14:05:09', 'YYYY-MM-DD HH24:MI:SS')).toBe('2026-12-01 14:05:09');
    expect(toChar('2026-12-01', 'YYYY-MM-DD')).toBe('2026-12-01');
    expect(toChar('2026-12-01', 'YYYY-MM-DD HH24:MI:SS')).toBe('2026-12-01 00:00:00');
  });
});
