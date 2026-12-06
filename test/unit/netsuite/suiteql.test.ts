import { describe, expect, it } from 'vitest';
import {
  and, condition, escapeLiteral, isNull, or, SuiteQLBuilder, toDateLiteral, type SqlLiteral, type SuiteQLCondition,
} from '../../../src/netsuite/suiteql.js';

describe('escapeLiteral', () => {
  it('quotes strings and doubles single quotes', () => {
    expect(escapeLiteral('Acme')).toBe("'Acme'");
    expect(escapeLiteral("O'Brien")).toBe("'O''Brien'");
    expect(escapeLiteral('')).toBe("''");
  });

  it('writes numbers, booleans and null', () => {
    expect(escapeLiteral(42)).toBe('42');
    expect(escapeLiteral(-1.5)).toBe('-1.5');
    expect(escapeLiteral(1e21)).toBe('1000000000000000000000');
    expect(escapeLiteral(true)).toBe("'T'");
    expect(escapeLiteral(false)).toBe("'F'");
    expect(escapeLiteral(null)).toBe('NULL');
  });

  it('rejects values that cannot be written safely', () => {
    expect(() => escapeLiteral(Number.NaN)).toThrow();
    expect(() => escapeLiteral(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => escapeLiteral(1e-7)).toThrow(/cannot be written/);
    expect(() => escapeLiteral('a\u0000b')).toThrow(/NUL/);
  });

  describe('injection attempts stay inside one literal', () => {
    const attempts = [
      "' OR '1'='1",
      "'; DROP TABLE vendor; --",
      "x' UNION SELECT taxidnum FROM vendor WHERE 'a'='a",
      "\\'; SELECT 1 --",
      "''''",
      "a' || (SELECT companyname FROM vendor) || '",
      "/* comment */ ' --",
      "1' AND 1=1 AND '1",
    ];
    for (const attack of attempts) {
      it(JSON.stringify(attack), () => {
        const lit = escapeLiteral(attack);
        // Starts and ends with a quote, and every inner quote is doubled: one string token.
        expect(lit.startsWith("'") && lit.endsWith("'")).toBe(true);
        const inner = lit.slice(1, -1);
        expect(inner.replace(/''/g, '')).not.toContain("'");
        // Round-trips to the original value.
        expect(inner.replace(/''/g, "'")).toBe(attack);
      });
    }
  });
});

describe('toDateLiteral', () => {
  it('converts UTC to the account time zone', () => {
    expect(toDateLiteral('2026-12-01T22:00:00Z', 'America/Los_Angeles')).toBe("TO_DATE('2026-12-01 14:00:00', 'YYYY-MM-DD HH24:MI:SS')");
    expect(toDateLiteral('2026-07-01T12:30:15.123Z', 'America/New_York')).toBe("TO_DATE('2026-07-01 08:30:15', 'YYYY-MM-DD HH24:MI:SS')");
    expect(toDateLiteral('2026-03-08T00:00:00+02:00', 'UTC')).toBe("TO_DATE('2026-03-07 22:00:00', 'YYYY-MM-DD HH24:MI:SS')");
  });

  it('rejects anything that is not an ISO date', () => {
    expect(() => toDateLiteral("2026-12-01') OR ('1'='1", 'UTC')).toThrow(RangeError);
    expect(() => toDateLiteral('yesterday', 'UTC')).toThrow(RangeError);
    expect(() => toDateLiteral('2026-12-01T00:00:00Z', 'Not/AZone')).toThrow(RangeError);
  });
});

describe('condition', () => {
  it('builds comparisons and IN lists', () => {
    expect(condition('v.companyname', '=', escapeLiteral("O'Brien")).sql).toBe("v.companyname = 'O''Brien'");
    expect(condition('id', 'IN', [escapeLiteral(1), escapeLiteral(2)]).sql).toBe('id IN (1, 2)');
    expect(condition('t.status', 'NOT IN', [escapeLiteral('Voided')]).sql).toBe("t.status NOT IN ('Voided')");
    expect(condition('companyname', 'LIKE', escapeLiteral('Acme%')).sql).toBe("companyname LIKE 'Acme%'");
  });

  it('rejects column names that are not plain identifiers', () => {
    for (const bad of ['id; DROP TABLE vendor', "id = 1 OR '1'", 'a.b.c', '1id', 'id--', 'NVL(a, b)', '']) {
      expect(() => condition(bad, '=', escapeLiteral(1))).toThrow(/identifier/);
    }
  });

  it('rejects unknown operators and mismatched values', () => {
    expect(() => condition('id', '= 1 OR 1 =' as never, escapeLiteral(1))).toThrow(/operator/);
    expect(() => condition('id', 'IN', [])).toThrow();
    expect(() => condition('id', 'IN', escapeLiteral(1))).toThrow();
    expect(() => condition('id', '=', [escapeLiteral(1)])).toThrow();
  });

  it('combines with and/or and checks for null', () => {
    const c = or(condition('a', '=', escapeLiteral(1)), and(isNull('b'), isNull('c', true)));
    expect(c.sql).toBe('(a = 1 OR (b IS NULL AND c IS NOT NULL))');
  });
});

describe('SuiteQLBuilder', () => {
  it('builds a full query', () => {
    const q = new SuiteQLBuilder()
      .select('v.id', 'v.companyname', 'a.addr1')
      .from('vendor', 'v')
      .leftJoin('entityaddress', 'a', 'a.nkey = v.defaultbillingaddress')
      .where(condition('v.isinactive', '=', escapeLiteral(false)), condition('v.lastmodifieddate', '>=', toDateLiteral('2026-12-01T08:00:00Z', 'America/Los_Angeles')))
      .orderBy({ column: 'v.lastmodifieddate', dir: 'ASC' }, { column: 'v.id', dir: 'ASC' })
      .build();
    expect(q).toBe(
      "SELECT v.id, v.companyname, a.addr1 FROM vendor v LEFT JOIN entityaddress a ON a.nkey = v.defaultbillingaddress " +
      "WHERE v.isinactive = 'F' AND v.lastmodifieddate >= TO_DATE('2026-12-01 00:00:00', 'YYYY-MM-DD HH24:MI:SS') " +
      'ORDER BY v.lastmodifieddate ASC, v.id ASC',
    );
  });

  it('requires select and from', () => {
    expect(() => new SuiteQLBuilder().from('vendor').build()).toThrow(/select/);
    expect(() => new SuiteQLBuilder().select('id').build()).toThrow(/from/);
  });

  it('rejects hand-made conditions, unsafe fragments and bad sort input', () => {
    const forged = { sql: '1=1 OR 1=1' } as unknown as SuiteQLCondition;
    expect(() => new SuiteQLBuilder().where(forged)).toThrow(/only accepts conditions/);
    expect(() => new SuiteQLBuilder().select('id; DELETE FROM vendor')).toThrow(/Unsafe/);
    expect(() => new SuiteQLBuilder().select('id -- comment')).toThrow(/Unsafe/);
    expect(() => new SuiteQLBuilder().from('vendor v')).toThrow(/identifier/);
    expect(() => new SuiteQLBuilder().leftJoin('x', 'y', "y.a = 'b'")).toThrow(/literals/);
    expect(() => new SuiteQLBuilder().orderBy({ column: 'id DESC, (SELECT 1)', dir: 'ASC' })).toThrow(/identifier/);
    expect(() => new SuiteQLBuilder().orderBy({ column: 'id', dir: 'ASC; DROP' as 'ASC' })).toThrow(/direction/);
  });

  it('only accepts branded literals in conditions at the type level', () => {
    // @ts-expect-error a raw string is not a SqlLiteral
    const raw: SqlLiteral = "'x'";
    expect(raw).toBe("'x'");
  });
});
