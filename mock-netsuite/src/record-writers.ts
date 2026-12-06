import type { Database } from './db.js';
import { utcToZone } from '../../src/lib/time.js';

/** The mock account's time zone (seed data uses it too). */
export const MOCK_TIME_ZONE = 'America/Los_Angeles';

/** A write NetSuite would reject; records.ts turns it into NetSuite's error format. */
export class MockRecordError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail: string, readonly path?: string) {
    super(detail);
  }
}

type Body = Record<string, unknown>;

const refId = (v: unknown): number | null => {
  const id = (v as { id?: unknown } | null | undefined)?.id;
  if (id === undefined || id === null) return null;
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : NaN;
};
const text = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);
const items = (v: unknown): Body[] => {
  const list = (v as { items?: unknown } | undefined)?.items;
  return Array.isArray(list) ? (list as Body[]) : [];
};

function invalidRef(field: string, id: unknown): MockRecordError {
  return new MockRecordError(400, 'INVALID_KEY_OR_REF', `Invalid ${field} reference key ${String(id)}.`, field);
}

function requireRow(db: Database, table: string, field: string, id: number | null, where = ''): void {
  if (id === null) return;
  if (Number.isNaN(id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?${where}`).get(id)) throw invalidRef(field, id);
}

function localNow(now: number): { stamp: string; date: string } {
  const stamp = utcToZone(new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), MOCK_TIME_ZONE);
  return { stamp, date: stamp.slice(0, 10) };
}

/** POST /record/v1/vendorBill: REST body → ns_transaction + ns_transactionline rows. */
export function writeVendorBill(db: Database, body: Body, now: number): { id: number } {
  const externalId = text(body.externalId);
  if (externalId !== null && db.prepare(`SELECT 1 FROM ns_transaction WHERE type = 'VendBill' AND externalid = ?`).get(externalId)) {
    throw new MockRecordError(400, 'DUP_RCRD', 'A record with this external ID already exists.', 'externalId');
  }
  const entity = refId(body.entity);
  if (entity === null) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Vendor', 'entity');
  requireRow(db, 'ns_vendor', 'entity', entity);

  const itemLines = items(body.item);
  const expenseLines = items(body.expense);
  if (itemLines.length + expenseLines.length === 0) {
    throw new MockRecordError(400, 'USER_ERROR', 'You must enter at least one line item for this transaction.');
  }

  const lineRefs = (l: Body, sublist: string, i: number): Record<string, number | null> => {
    const at = (f: string): string => `${sublist}.items[${i}].${f}`;
    const customer = refId(l.customer);
    const costCode = refId(l.cseg_cost_code);
    const costType = refId(l.cseg_cost_type);
    const task = refId(l.projectTask);
    requireRow(db, 'ns_job', at('customer'), customer);
    requireRow(db, 'ns_customrecord_cseg_cost_code', at('cseg_cost_code'), costCode);
    requireRow(db, 'ns_customrecord_cseg_cost_type', at('cseg_cost_type'), costType);
    requireRow(db, 'ns_projecttask', at('projectTask'), task);
    return { customer, costCode, costType, task };
  };
  const amountOf = (l: Body, at: string): number => {
    const n = typeof l.amount === 'number' ? l.amount : Number(l.amount);
    if (!Number.isFinite(n)) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Amount', at);
    return Math.round(n * 100);
  };

  type LineRow = { cents: number; item: number | null; account: number | null; memo: string | null; qty: number | null; rate: number | null;
    billable: string; refs: Record<string, number | null> };
  const rows: LineRow[] = [];
  itemLines.forEach((l, i) => {
    const item = refId(l.item);
    if (item === null) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Item', `item.items[${i}].item`);
    requireRow(db, 'ns_item', `item.items[${i}].item`, item);
    rows.push({ cents: amountOf(l, `item.items[${i}].amount`), item, account: null, memo: text(l.description),
      qty: l.quantity === undefined ? null : Number(l.quantity), rate: l.rate === undefined ? null : Number(l.rate),
      billable: l.isBillable === true ? 'T' : 'F', refs: lineRefs(l, 'item', i) });
  });
  expenseLines.forEach((l, i) => {
    const account = refId(l.account);
    if (account === null) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Account', `expense.items[${i}].account`);
    requireRow(db, 'ns_account', `expense.items[${i}].account`, account);
    rows.push({ cents: amountOf(l, `expense.items[${i}].amount`), item: null, account, memo: text(l.memo), qty: null, rate: null,
      billable: l.isBillable === true ? 'T' : 'F', refs: lineRefs(l, 'expense', i) });
  });

  const { stamp, date } = localNow(now);
  const totalCents = rows.reduce((s, r) => s + r.cents, 0);
  const id = Math.max(5000, ((db.prepare('SELECT MAX(id) AS m FROM ns_transaction').get() as { m: number | null }).m ?? 0) + 1);
  const subsidiary = refId(body.subsidiary);

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO ns_transaction (id, type, tranid, externalid, entity, trandate, duedate, memo, foreigntotal, status, subsidiary,
         createddate, lastmodifieddate, _written_at)
       VALUES (?, 'VendBill', ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?)`,
    ).run(id, text(body.tranId), externalId, entity, text(body.tranDate) ?? date, text(body.dueDate), text(body.memo), totalCents / 100,
      subsidiary, stamp, stamp, now);
    const insertLine = db.prepare(
      `INSERT INTO ns_transactionline (id, "transaction", linesequencenumber, mainline, item, expenseaccount, account, entity, memo,
         quantity, rate, netamount, isbillable, cseg_cost_code, cseg_cost_type, projecttask, _written_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertLine.run(0, id, 0, 'T', null, null, 3, entity, null, null, null, totalCents / 100, 'F', null, null, null, now);
    rows.forEach((r, i) => {
      insertLine.run(i + 1, id, i + 1, 'F', r.item, r.account, r.account, r.refs.customer ?? null, r.memo, r.qty, r.rate, -r.cents / 100,
        r.billable, r.refs.costCode ?? null, r.refs.costType ?? null, r.refs.task ?? null, now);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { id };
}

/** Internal ID of the record with this externalId, for GET …/{type}/eid:<externalId>. */
export function idByExternalId(db: Database, type: string, externalId: string): number | null {
  const sql = type === 'vendorBill'
    ? `SELECT id FROM ns_transaction WHERE type = 'VendBill' AND externalid = ?`
    : type === 'vendor' ? 'SELECT id FROM ns_vendor WHERE externalid = ?' : null;
  if (sql === null) return null;
  const row = db.prepare(sql).get(externalId) as { id: number } | undefined;
  return row?.id ?? null;
}
