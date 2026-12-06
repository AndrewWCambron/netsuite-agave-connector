import { describe, expect, it } from 'vitest';
import { openDb, toSqlite } from '../../../mock-netsuite/src/db.js';
import { SEED_IDS, seed } from '../../../mock-netsuite/src/seed.js';

type Row = Record<string, unknown>;

function seeded(rngSeed?: number) {
  const db = openDb();
  const summary = seed(db, rngSeed);
  // Queries are written as SuiteQL and translated the same way the SuiteQL endpoint does.
  const all = (sql: string, ...params: Array<string | number>): Row[] => db.prepare(toSqlite(sql)).all(...params) as Row[];
  return { db, summary, all };
}

describe('seed', () => {
  it('is deterministic', () => {
    const dump = (rngSeed?: number): string => {
      const { all } = seeded(rngSeed);
      return JSON.stringify([all('SELECT * FROM vendor ORDER BY id'), all('SELECT * FROM transactionline ORDER BY "transaction", id')]);
    };
    expect(dump()).toBe(dump());
    expect(dump(1)).not.toBe(dump(2));
  });

  it('has the documented vendors', () => {
    const { all, summary } = seeded();
    expect(summary.vendors).toBe(25);
    expect(all("SELECT id FROM vendor WHERE isperson = 'T' AND companyname IS NULL ORDER BY id").map((r) => r.id)).toEqual([...SEED_IDS.vendors.persons]);
    expect(all("SELECT id FROM vendor WHERE isinactive = 'T' ORDER BY id").map((r) => r.id)).toEqual([...SEED_IDS.vendors.inactive]);
    expect(all('SELECT id FROM vendor WHERE defaultbillingaddress IS NULL ORDER BY id').map((r) => r.id)).toEqual([...SEED_IDS.vendors.withoutAddress]);
  });

  it('has six jobs under customers and two-tier cost codes', () => {
    const { all } = seeded();
    expect(all('SELECT j.id FROM job j JOIN customer c ON c.id = j.parent')).toHaveLength(6);
    const tiers = all('SELECT COUNT(*) AS n, parent IS NULL AS top FROM customrecord_cseg_cost_code GROUP BY parent IS NULL ORDER BY top');
    expect(tiers).toEqual([{ n: 11, top: 0 }, { n: 5, top: 1 }]);
    expect(all('SELECT name FROM customrecord_cseg_cost_type ORDER BY id').map((r) => r.name)).toEqual(['L', 'M', 'S', 'E', 'O']);
    expect(all("SELECT id FROM account WHERE acctnumber = '2050' AND fullname = 'Retainage Payable'")).toEqual([{ id: SEED_IDS.accounts.retainagePayable }]);
  });

  it('bills total their lines, and retainage lines are negative on Retainage Payable', () => {
    const { all } = seeded();
    const bills = all("SELECT id, foreigntotal FROM transaction WHERE type = 'VendBill' ORDER BY id");
    expect(bills).toHaveLength(15);
    for (const b of bills) {
      const [sum] = all(`SELECT ROUND(-SUM(netamount) * 100) AS cents FROM transactionline WHERE "transaction" = ? AND mainline = 'F'`, b.id as number);
      expect(sum?.cents).toBe(Math.round((b.foreigntotal as number) * 100));
    }
    const retainage = all(`SELECT "transaction", netamount FROM transactionline WHERE expenseaccount = ? AND mainline = 'F' ORDER BY "transaction"`, SEED_IDS.accounts.retainagePayable);
    // Stored with NetSuite's bill sign: a negative Agave amount is a positive netamount.
    expect(retainage.filter((r) => (r.netamount as number) > 0).map((r) => r.transaction)).toEqual([...SEED_IDS.bills.withRetainage]);
    expect(retainage.filter((r) => (r.netamount as number) < 0).map((r) => r.transaction)).toEqual([SEED_IDS.bills.retainageRelease]);
  });

  it('has eight payments, one applied to two bills and one voided without links', () => {
    const { all } = seeded();
    expect(all("SELECT id FROM transaction WHERE type = 'VendPymt'")).toHaveLength(8);
    expect(all('SELECT previousdoc FROM previoustransactionlinelink WHERE nextdoc = ? ORDER BY previousdoc', SEED_IDS.payments.appliedToTwoBills)
      .map((r) => r.previousdoc)).toEqual([1001, 1009]);
    expect(all('SELECT * FROM previoustransactionlinelink WHERE nextdoc = ?', SEED_IDS.payments.voided)).toEqual([]);
    expect(all("SELECT status FROM transaction WHERE id = 1001")).toEqual([{ status: 'Paid In Full' }]);
    expect(all("SELECT status FROM transaction WHERE id = 1004")).toEqual([{ status: 'Open' }]);
  });

  it('has cost codes for the other_charge_item and project_task designs', () => {
    const { all } = seeded();
    expect(all("SELECT itemid FROM item WHERE itemtype = 'OthCharge' AND itemid LIKE 'P-%' ORDER BY id").map((r) => r.itemid))
      .toEqual(['P-301-03-100.L', 'P-301-03-100.M', 'P-301-03-300.S', 'P-303-09-200.L', 'P-304-26-100.S']);
    const tasks = all('SELECT id, parent, status FROM projecttask ORDER BY id');
    expect(tasks.filter((t) => t.parent === null).map((t) => t.id)).toEqual([...SEED_IDS.projectTasks.parents]);
    expect(tasks.filter((t) => t.status === 'Completed').map((t) => t.id)).toEqual([SEED_IDS.projectTasks.completed]);
  });
});
