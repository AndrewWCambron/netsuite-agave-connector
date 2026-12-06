import type { Database } from './db.js';

/**
 * Deterministic seed. IDs are fixed so tests can reference them; amounts and dates
 * come from a seeded PRNG, so the same rngSeed always yields the same data.
 * Dates are in the account time zone (America/Los_Angeles).
 */

export const SEED_IDS = {
  accounts: {
    operatingChecking: 1,
    payrollChecking: 2,
    accountsPayable: 3,
    retainagePayable: 4,
    jobCostLabor: 5,
    jobCostMaterials: 6,
    jobCostSubcontract: 7,
    jobCostEquipment: 8,
    jobCostOther: 9,
    contractRevenue: 10,
    officeExpense: 11,
    inactiveExpense: 12,
  },
  vendors: { first: 101, last: 125, persons: [119, 120, 121], inactive: [122, 123], withoutAddress: [117, 118, 121, 125] },
  customers: { first: 201, last: 204 },
  jobs: { first: 301, last: 306 },
  costTypes: { L: 601, M: 602, S: 603, E: 604, O: 605 },
  bills: { first: 1001, last: 1015, withRetainage: [1001, 1004, 1009, 1012], retainageRelease: 1015 },
  payments: { first: 2001, last: 2008, appliedToTwoBills: 2001, voided: 2008 },
  deletedVendor: 126,
  /** "Other charge" items named {project number}-{code}.{type} (costCodeDesign = other_charge_item). */
  costCodeItems: { first: 451, last: 455 },
  /** Project tasks (costCodeDesign = project_task); 701 and 704 are parents, 703 is Completed. */
  projectTasks: { first: 701, last: 705, parents: [701, 704], completed: 703 },
  /** Vendor credit with one expense line (netamount keeps its sign on credits). */
  vendorCredit: 1101,
} as const;

export interface SeedSummary {
  vendors: number;
  customers: number;
  jobs: number;
  accounts: number;
  items: number;
  costCodes: number;
  costCodeItems: number;
  projectTasks: number;
  costTypes: number;
  bills: number;
  vendorCredits: number;
  payments: number;
}

/** mulberry32 */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

function dayOf2026(day: number): string {
  const d = new Date(Date.UTC(2026, 0, 1 + day));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

const VENDOR_COMPANIES = [
  'Acme Concrete Supply', 'Bayview Rebar Co', 'Cascade Electric', 'Delta Plumbing & Heating', 'Evergreen Framing',
  'Foothill Excavation', 'Granite State Masonry', 'Harbor Steel Erectors', 'Ironwood Drywall', 'Juniper Glass & Glazing',
  'Keystone Roofing', 'Lakeside Equipment Rental', 'Meridian HVAC', 'Northgate Paving', 'Orchard Landscaping',
  'Pacific Fire Protection', 'Quarry Rock Aggregates', 'Redwood Millwork',
];
const VENDOR_PERSONS: Array<[string, string]> = [['Maria', 'Lopez'], ['James', 'Okafor'], ['Priya', 'Natarajan']];
const VENDOR_INACTIVE = ['Summit Scaffolding (closed)', 'Titan Demolition (closed)'];
const VENDOR_LATE = ['Union Surveying', 'Valley Waste Hauling'];

const CITIES: Array<[string, string, string]> = [
  ['Portland', 'OR', '97201'], ['Seattle', 'WA', '98101'], ['Sacramento', 'CA', '95814'], ['Boise', 'ID', '83702'],
  ['Spokane', 'WA', '99201'], ['Eugene', 'OR', '97401'],
];

const COST_CODES: Array<{ code: string; name: string; children: Array<[string, string]> }> = [
  { code: '01', name: 'General Requirements', children: [['01-100', 'Supervision'], ['01-500', 'Temporary Facilities']] },
  { code: '03', name: 'Concrete', children: [['03-100', 'Formwork'], ['03-200', 'Reinforcing'], ['03-300', 'Cast-in-Place Concrete']] },
  { code: '05', name: 'Metals', children: [['05-100', 'Structural Steel'], ['05-500', 'Metal Fabrications']] },
  { code: '09', name: 'Finishes', children: [['09-200', 'Drywall'], ['09-900', 'Painting']] },
  { code: '26', name: 'Electrical', children: [['26-100', 'Power Distribution'], ['26-500', 'Lighting']] },
];

const COST_TYPES: Array<[keyof typeof SEED_IDS.costTypes, string]> = [
  ['L', 'Labor'], ['M', 'Material'], ['S', 'Subcontract'], ['E', 'Equipment'], ['O', 'Other'],
];

const COST_TYPE_ACCOUNT: Record<keyof typeof SEED_IDS.costTypes, number> = {
  L: SEED_IDS.accounts.jobCostLabor,
  M: SEED_IDS.accounts.jobCostMaterials,
  S: SEED_IDS.accounts.jobCostSubcontract,
  E: SEED_IDS.accounts.jobCostEquipment,
  O: SEED_IDS.accounts.jobCostOther,
};

export function seed(db: Database, rngSeed = 20261206): SeedSummary {
  const rng = createRng(rngSeed);
  const int = (min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));
  const pick = <T>(xs: readonly T[]): T => {
    const x = xs[Math.floor(rng() * xs.length)];
    if (x === undefined) throw new Error('pick from empty list');
    return x;
  };
  const stamp = (day: number): string => `${dayOf2026(day)} ${pad(int(7, 17))}:${pad(int(0, 59))}:${pad(int(0, 59))}`;

  let summary: SeedSummary;
  db.exec('BEGIN');
  try {
    // Accounts
    const insertAccount = db.prepare(
      `INSERT INTO ns_account (id, acctnumber, fullname, accttype, isinactive, datecreated, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const accounts: Array<[number, string, string, string, string]> = [
      [1, '1000', 'Operating Checking', 'Bank', 'F'],
      [2, '1010', 'Payroll Checking', 'Bank', 'F'],
      [3, '2000', 'Accounts Payable', 'AcctPay', 'F'],
      [4, '2050', 'Retainage Payable', 'OthCurrLiab', 'F'],
      [5, '5000', 'Job Cost : Labor', 'COGS', 'F'],
      [6, '5100', 'Job Cost : Materials', 'COGS', 'F'],
      [7, '5200', 'Job Cost : Subcontractors', 'COGS', 'F'],
      [8, '5300', 'Job Cost : Equipment', 'COGS', 'F'],
      [9, '5400', 'Job Cost : Other', 'COGS', 'F'],
      [10, '4000', 'Contract Revenue', 'Income', 'F'],
      [11, '6000', 'Office Expense', 'Expense', 'F'],
      [12, '6900', 'Old Expense (do not use)', 'Expense', 'T'],
    ];
    for (const [id, num, name, type, inactive] of accounts) insertAccount.run(id, num, name, type, inactive, stamp(0), stamp(1));

    // Addresses + vendors
    const insertAddress = db.prepare(
      `INSERT INTO ns_entityaddress (nkey, addressee, addr1, addr2, city, state, zip, country) VALUES (?, ?, ?, ?, ?, ?, ?, 'US')`,
    );
    let nextAddress = 9001;
    const address = (addressee: string): number => {
      const [city, state, zip] = pick(CITIES);
      const nkey = nextAddress++;
      insertAddress.run(nkey, addressee, `${int(100, 9999)} ${pick(['Main', 'Oak', 'Industrial', 'Harbor', 'Mill'])} St`,
        rng() < 0.3 ? `Suite ${int(100, 400)}` : null, city, state, zip);
      return nkey;
    };

    const insertVendor = db.prepare(
      `INSERT INTO ns_vendor (id, entityid, isperson, companyname, firstname, lastname, email, phone, fax, url, taxidnum,
         isinactive, subsidiary, defaultbillingaddress, datecreated, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    const vendorRows: Array<{ id: number; company: string | null; person: [string, string] | null; inactive: boolean }> = [
      ...VENDOR_COMPANIES.map((company) => ({ company, person: null, inactive: false })),
      ...VENDOR_PERSONS.map((person) => ({ company: null, person, inactive: false })),
      ...VENDOR_INACTIVE.map((company) => ({ company, person: null, inactive: true })),
      ...VENDOR_LATE.map((company) => ({ company, person: null, inactive: false })),
    ].map((v, i) => ({ ...v, id: SEED_IDS.vendors.first + i }));
    if (vendorRows.length !== 25) throw new Error('seed expects 25 vendors');

    for (const v of vendorRows) {
      const display = v.company ?? `${v.person?.[0]} ${v.person?.[1]}`;
      const slug = display.toLowerCase().replace(/[^a-z]+/g, '');
      const created = int(0, 120);
      const hasAddress = !(SEED_IDS.vendors.withoutAddress as readonly number[]).includes(v.id);
      insertVendor.run(
        v.id, `V${v.id}`, v.person ? 'T' : 'F', v.company, v.person?.[0] ?? null, v.person?.[1] ?? null,
        `ap@${slug.slice(0, 16)}.example.com`, `503-555-${pad(int(0, 9999), 4)}`, rng() < 0.3 ? `503-555-${pad(int(0, 9999), 4)}` : null,
        v.company ? `https://${slug.slice(0, 16)}.example.com` : null, `${int(10, 99)}-${pad(int(0, 9999999), 7)}`,
        v.inactive ? 'T' : 'F', hasAddress ? address(display) : null, stamp(created), stamp(created + int(0, 200)),
      );
    }

    // Customers and jobs
    const insertCustomer = db.prepare(
      `INSERT INTO ns_customer (id, entityid, companyname, email, phone, terms, subsidiary, defaultbillingaddress, datecreated, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, 'Net 30', 1, ?, ?, ?)`,
    );
    const customers = ['Riverside School District', 'Northwind Medical Center', 'Cedar Ridge Developers', 'City of Lake Oswego'];
    customers.forEach((name, i) => {
      const id = SEED_IDS.customers.first + i;
      insertCustomer.run(id, `C${id}`, name, `projects@customer${i + 1}.example.com`, `503-555-${pad(int(0, 9999), 4)}`,
        address(name), stamp(i), stamp(i + 10));
    });

    const insertJob = db.prepare(
      `INSERT INTO ns_job (id, entityid, companyname, parent, entitystatus, jobtype, startdate, projectedenddate, enddate,
         isinactive, subsidiary, defaultbillingaddress, datecreated, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    const jobs: Array<[string, number, string, string, number, number | null, number | null, string]> = [
      // name, customer, status, type, start day, projected end day, end day, inactive
      ['Riverside Elementary Addition', 201, 'In Progress', 'Commercial', 10, 300, null, 'F'],
      ['Riverside Gym Reroof', 201, 'Closed', 'Commercial', 0, 90, 95, 'T'],
      ['Northwind Clinic Tenant Improvement', 202, 'In Progress', 'Tenant Improvement', 40, 250, null, 'F'],
      ['Cedar Ridge Townhomes Phase 1', 203, 'In Progress', 'Residential', 20, 400, null, 'F'],
      ['Cedar Ridge Townhomes Phase 2', 203, 'Awarded', 'Residential', 200, null, null, 'F'],
      ['Lake Oswego Library Renovation', 204, 'In Progress', 'Public Works', 60, 330, null, 'F'],
    ];
    jobs.forEach(([name, customer, status, type, start, projEnd, end, inactive], i) => {
      const id = SEED_IDS.jobs.first + i;
      insertJob.run(id, `P-${id}`, name, customer, status, type, dayOf2026(start),
        projEnd === null ? null : dayOf2026(projEnd), end === null ? null : dayOf2026(end), inactive,
        address(name), stamp(start), stamp(start + int(5, 100)));
    });

    // Cost codes (two tiers) and cost types
    const insertCostCode = db.prepare(
      `INSERT INTO ns_customrecord_cseg_cost_code (id, name, description, parent, created, lastmodified) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    let costCodeId = 501;
    const leafCostCodes: number[] = [];
    for (const division of COST_CODES) {
      const parentId = costCodeId++;
      insertCostCode.run(parentId, division.code, division.name, null, stamp(0), stamp(0));
      for (const [code, name] of division.children) {
        const id = costCodeId++;
        insertCostCode.run(id, code, name, parentId, stamp(0), stamp(1));
        leafCostCodes.push(id);
      }
    }
    const insertCostType = db.prepare(
      `INSERT INTO ns_customrecord_cseg_cost_type (id, name, description, created, lastmodified) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const [code, name] of COST_TYPES) insertCostType.run(SEED_IDS.costTypes[code], code, name, stamp(0), stamp(0));

    // Items
    const insertItem = db.prepare(
      `INSERT INTO ns_item (id, itemid, displayname, itemtype, purchasedescription, cost, expenseaccount, incomeaccount, isinactive, createddate, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, ?, ?, 10, ?, ?, ?)`,
    );
    const items: Array<[number, string, string, string, number, number, string, keyof typeof SEED_IDS.costTypes]> = [
      [401, 'CONC-4000', 'Ready-mix concrete 4000 psi (cy)', 'NonInvtPart', 165, 6, 'F', 'M'],
      [402, 'REBAR-5', '#5 rebar, 20 ft', 'NonInvtPart', 18.5, 6, 'F', 'M'],
      [403, 'PUMP-RENT', 'Concrete pump rental (day)', 'Service', 1450, 8, 'F', 'E'],
      [404, 'LABOR-GEN', 'General labor (hour)', 'Service', 62, 5, 'F', 'L'],
      [405, 'PERMIT-FEE', 'Permit and inspection fee', 'OthCharge', 350, 9, 'F', 'O'],
      [406, 'DRYWALL-58', '5/8 in. type X drywall sheet', 'NonInvtPart', 14.25, 6, 'T', 'M'],
    ];
    for (const [id, itemid, desc, type, cost, acct, inactive] of items) {
      insertItem.run(id, itemid, desc, type, desc, cost, acct, inactive, stamp(0), stamp(int(1, 100)));
    }
    const activeItems = items.filter((i) => i[6] === 'F');

    // Vendor bills
    const insertTxn = db.prepare(
      `INSERT INTO ns_transaction (id, type, tranid, entity, trandate, duedate, memo, foreigntotal, status, tobeprinted, voided,
         subsidiary, createddate, lastmodifieddate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const insertLine = db.prepare(
      `INSERT INTO ns_transactionline (id, "transaction", linesequencenumber, mainline, item, expenseaccount, account, entity, memo,
         quantity, rate, netamount, isbillable, cseg_cost_code, cseg_cost_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const activeCompanyVendors = vendorRows.filter((v) => !v.inactive).map((v) => v.id);
    const activeJobs = [301, 303, 304, 306];
    const billTotals = new Map<number, number>(); // cents
    const billVendor = new Map<number, number>();
    const billDay = new Map<number, number>();

    for (let id: number = SEED_IDS.bills.first; id <= SEED_IDS.bills.last; id++) {
      const vendor = activeCompanyVendors[(id - SEED_IDS.bills.first) % 8] ?? SEED_IDS.vendors.first;
      const job = pick(activeJobs);
      const day = 30 + (id - SEED_IDS.bills.first) * 15 + int(0, 7);
      const lines: Array<{ cents: number; item: number | null; account: number | null; qty: number | null; rateCents: number | null;
        memo: string; costCode: number | null; costType: number | null; billable: string }> = [];

      if (id === SEED_IDS.bills.retainageRelease) {
        lines.push({ cents: 482500, item: null, account: SEED_IDS.accounts.retainagePayable, qty: null, rateCents: null,
          memo: 'Retainage release', costCode: null, costType: null, billable: 'F' });
      } else {
        const lineCount = int(1, 4);
        for (let n = 0; n < lineCount; n++) {
          const costCode = pick(leafCostCodes);
          if (rng() < 0.5) {
            const it = pick(activeItems);
            const qty = int(1, 40);
            const rateCents = Math.round(it[4] * 100);
            lines.push({ cents: qty * rateCents, item: it[0], account: null, qty, rateCents, memo: it[2], costCode,
              costType: SEED_IDS.costTypes[it[7]], billable: rng() < 0.5 ? 'T' : 'F' });
          } else {
            const [ct] = pick(COST_TYPES);
            lines.push({ cents: int(5000, 2500000), item: null, account: COST_TYPE_ACCOUNT[ct], qty: null, rateCents: null,
              memo: `${pick(['Progress billing', 'Materials delivered', 'Crew time', 'Equipment hours'])} #${int(1, 30)}`,
              costCode, costType: SEED_IDS.costTypes[ct], billable: rng() < 0.5 ? 'T' : 'F' });
          }
        }
        if ((SEED_IDS.bills.withRetainage as readonly number[]).includes(id)) {
          const gross = lines.reduce((s, l) => s + l.cents, 0);
          lines.push({ cents: -Math.round(gross / 10), item: null, account: SEED_IDS.accounts.retainagePayable, qty: null,
            rateCents: null, memo: 'Retainage 10%', costCode: null, costType: null, billable: 'F' });
        }
      }

      const totalCents = lines.reduce((s, l) => s + l.cents, 0);
      billTotals.set(id, totalCents);
      billVendor.set(id, vendor);
      billDay.set(id, day);
      const created = stamp(day);
      insertTxn.run(id, 'VendBill', `INV-${id}`, vendor, dayOf2026(day), dayOf2026(day + 30), `Bill ${id} for P-${job}`,
        totalCents / 100, 'Open', 'F', 'F', created, created);
      insertLine.run(0, id, 0, 'T', null, null, SEED_IDS.accounts.accountsPayable, vendor, null, null, null, totalCents / 100,
        'F', null, null);
      lines.forEach((l, i) => {
        // NetSuite stores bill expense/item lines with the opposite sign.
        insertLine.run(i + 1, id, i + 1, 'F', l.item, l.item === null ? l.account : null, l.account, job, l.memo, l.qty,
          l.rateCents === null ? null : l.rateCents / 100, -l.cents / 100, l.billable, l.costCode, l.costType);
      });
    }

    // Vendor payments, each applied to one or two bills of its vendor
    const insertLink = db.prepare(
      `INSERT INTO ns_previoustransactionlinelink (previousdoc, previousline, nextdoc, nextline, linktype, foreignamount)
       VALUES (?, 0, ?, ?, 'Payment', ?)`,
    );
    // Bills 1001 and 1009 share a vendor (8-vendor rotation), so payment 2001 pays both.
    const applications: Array<[number, Array<[number, 'full' | 'half']>]> = [
      [2001, [[1001, 'full'], [1009, 'full']]],
      [2002, [[1002, 'full']]],
      [2003, [[1003, 'full']]],
      [2004, [[1004, 'half']]],
      [2005, [[1005, 'full']]],
      [2006, [[1006, 'full']]],
      [2007, [[1010, 'full']]],
      [2008, [[1007, 'full']]],
    ];
    const paidCents = new Map<number, number>();
    for (const [paymentId, applied] of applications) {
      const first = applied[0];
      if (!first) continue;
      const vendor = billVendor.get(first[0]);
      if (vendor === undefined) throw new Error(`payment ${paymentId}: unknown bill ${first[0]}`);
      for (const [bill] of applied) {
        if (billVendor.get(bill) !== vendor) throw new Error(`payment ${paymentId}: bill ${bill} has another vendor`);
      }
      const voided = paymentId === SEED_IDS.payments.voided;
      const amounts = applied.map(([bill, how]) => {
        const total = billTotals.get(bill) ?? 0;
        return how === 'full' ? total : Math.round(total / 2);
      });
      const total = amounts.reduce((s, a) => s + a, 0);
      const day = Math.max(...applied.map(([bill]) => billDay.get(bill) ?? 0)) + int(10, 25);
      const isCheck = paymentId % 2 === 1;
      const created = stamp(day);
      insertTxn.run(paymentId, 'VendPymt', isCheck ? String(5000 + paymentId - SEED_IDS.payments.first) : null, vendor,
        dayOf2026(day), null, voided ? 'Voided payment' : `Payment ${paymentId}`, voided ? 0 : total / 100,
        voided ? 'Voided' : 'Paid', isCheck ? 'T' : 'F', voided ? 'T' : 'F', created, created);
      insertLine.run(0, paymentId, 0, 'T', null, null, SEED_IDS.accounts.operatingChecking, vendor, null, null, null,
        voided ? 0 : -total / 100, 'F', null, null);
      applied.forEach(([bill], i) => {
        const cents = amounts[i] ?? 0;
        insertLine.run(i + 1, paymentId, i + 1, 'F', null, null, SEED_IDS.accounts.accountsPayable, vendor, `Applied to INV-${bill}`,
          null, null, cents / 100, 'F', null, null);
        if (!voided) {
          insertLink.run(bill, paymentId, i + 1, cents / 100);
          paidCents.set(bill, (paidCents.get(bill) ?? 0) + cents);
        }
      });
    }
    const updateStatus = db.prepare(`UPDATE ns_transaction SET status = ? WHERE id = ?`);
    for (const [bill, paid] of paidCents) {
      if (paid >= (billTotals.get(bill) ?? 0)) updateStatus.run('Paid In Full', bill);
    }
    updateStatus.run('Pending Approval', SEED_IDS.bills.last - 1);

    // Cost codes for the other two designs. Added last and without rng() so earlier rows don't change.
    const costCodeItems: Array<[number, string, string]> = [
      [451, 'P-301-03-100.L', 'Formwork labor'],
      [452, 'P-301-03-100.M', 'Formwork material'],
      [453, 'P-301-03-300.S', 'Cast-in-place concrete subcontract'],
      [454, 'P-303-09-200.L', 'Drywall labor'],
      [455, 'P-304-26-100.S', 'Power distribution subcontract'],
    ];
    for (const [id, itemid, name] of costCodeItems) {
      insertItem.run(id, itemid, name, 'OthCharge', name, null, SEED_IDS.accounts.jobCostOther, 'F',
        '2026-02-01 09:00:00', '2026-02-02 09:00:00');
    }
    const insertTask = db.prepare(
      `INSERT INTO ns_projecttask (id, title, project, parent, status, createddate, lastmodifieddate) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const tasks: Array<[number, string, number, number | null, string]> = [
      [701, '03 Concrete', 301, null, 'In Progress'],
      [702, '03-100 Formwork', 301, 701, 'In Progress'],
      [703, '03-300 Cast-in-Place Concrete', 301, 701, 'Completed'],
      [704, '09 Finishes', 303, null, 'Not Started'],
      [705, '09-200 Drywall', 303, 704, 'Not Started'],
    ];
    for (const [id, title, project, parent, status] of tasks) {
      insertTask.run(id, title, project, parent, status, '2026-02-01 09:00:00', '2026-02-03 09:00:00');
    }

    // A vendor credit (fixed values, no rng)
    insertTxn.run(SEED_IDS.vendorCredit, 'VendCred', 'CR-1101', SEED_IDS.vendors.first, '2026-06-01', null, 'Credit for returned rebar',
      250, 'Open', 'F', 'F', '2026-06-01 10:00:00', '2026-06-01 10:00:00');
    insertLine.run(0, SEED_IDS.vendorCredit, 0, 'T', null, null, SEED_IDS.accounts.accountsPayable, SEED_IDS.vendors.first, null, null,
      null, -250, 'F', null, null);
    insertLine.run(1, SEED_IDS.vendorCredit, 1, 'F', null, SEED_IDS.accounts.jobCostMaterials, SEED_IDS.accounts.jobCostMaterials, 301,
      'Returned rebar', null, null, 250, 'F', 507, SEED_IDS.costTypes.M);

    // A vendor that was deleted
    db.prepare(`INSERT INTO ns_deletedrecord (id, recordtype, name, deleteddate) VALUES (?, 'vendor', ?, ?)`)
      .run(SEED_IDS.deletedVendor, 'Westside Trucking', stamp(320));

    summary = {
      vendors: 25,
      customers: customers.length,
      jobs: jobs.length,
      accounts: accounts.length,
      items: items.length + costCodeItems.length,
      costCodes: costCodeId - 501,
      costCodeItems: costCodeItems.length,
      projectTasks: tasks.length,
      costTypes: COST_TYPES.length,
      bills: SEED_IDS.bills.last - SEED_IDS.bills.first + 1,
      vendorCredits: 1,
      payments: applications.length,
    };
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return summary;
}
