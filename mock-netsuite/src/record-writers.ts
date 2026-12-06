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

// ---------------------------------------------------------------------------------------------
// Vendors (M8)

const VENDOR_TEXT_FIELDS: Array<[string, string]> = [
  ['companyName', 'companyname'], ['firstName', 'firstname'], ['lastName', 'lastname'], ['email', 'email'], ['phone', 'phone'],
  ['fax', 'fax'], ['url', 'url'], ['taxIdNum', 'taxidnum'], ['entityId', 'entityid'],
];

/** NetSuite rejects phone numbers with fewer than seven digits, and malformed email addresses. */
function checkVendorValues(body: Body): void {
  for (const field of ['phone', 'fax']) {
    const v = body[field];
    if (v === undefined || v === null || v === '') continue;
    const digits = String(v).replace(/\D/g, '').length;
    if (digits < 7) throw new MockRecordError(400, 'USER_ERROR', 'Phone numbers should have seven digits or more.', field);
  }
  const email = body.email;
  if (typeof email === 'string' && email !== '' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new MockRecordError(400, 'USER_ERROR', 'Please enter a valid email address.', 'email');
  }
}

function addressValues(a: Body): Record<string, string | null> {
  const country = (a.country as { id?: unknown } | null | undefined)?.id ?? a.country;
  const val = (k: string): string | null => (a[k] === undefined || a[k] === null ? null : String(a[k]));
  return { addressee: val('addressee'), addr1: val('addr1'), addr2: val('addr2'), city: val('city'), state: val('state'), zip: val('zip'),
    country: country === undefined || country === null ? null : String(country) };
}

/** addressBook.items: lines with an id update that address (keeping unsent fields); lines without one are added. */
function writeAddressBook(db: Database, vendorId: number, book: unknown, now: number): void {
  for (const line of items(book)) {
    const values = addressValues((line.addressBookAddress ?? {}) as Body);
    const lineId = refIdOrNull(line.id);
    if (lineId !== null) {
      const exists = db.prepare('SELECT 1 FROM ns_entityaddress WHERE nkey = ?').get(lineId);
      const owner = db.prepare('SELECT 1 FROM ns_vendor WHERE id = ? AND defaultbillingaddress = ?').get(vendorId, lineId);
      if (!exists || !owner) throw new MockRecordError(400, 'INVALID_KEY_OR_REF', `Invalid addressBook line ${lineId}.`, 'addressBook');
      const sent = Object.entries((line.addressBookAddress ?? {}) as Body).map(([k]) => (k === 'country' ? 'country' : k))
        .filter((k) => k in values);
      for (const k of sent) db.prepare(`UPDATE ns_entityaddress SET ${k} = ?, _written_at = ? WHERE nkey = ?`).run(values[k] ?? null, now, lineId);
      continue;
    }
    const nkey = ((db.prepare('SELECT MAX(nkey) AS m FROM ns_entityaddress').get() as { m: number | null }).m ?? 9000) + 1;
    db.prepare(`INSERT INTO ns_entityaddress (nkey, addressee, addr1, addr2, city, state, zip, country, _written_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nkey, values.addressee ?? null, values.addr1 ?? null, values.addr2 ?? null, values.city ?? null, values.state ?? null,
        values.zip ?? null, values.country ?? null, now);
    if (line.defaultBilling === true) db.prepare('UPDATE ns_vendor SET defaultbillingaddress = ? WHERE id = ?').run(nkey, vendorId);
  }
}

function refIdOrNull(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

function checkUniqueEntityId(db: Database, entityId: string, exceptId: number | null): void {
  const clash = db.prepare('SELECT id FROM ns_vendor WHERE entityid = ? AND id IS NOT ?').get(entityId, exceptId);
  if (clash) throw new MockRecordError(400, 'DUP_ENTITY', 'This entity already exists.', 'entityId');
}

/** POST /record/v1/vendor (no id) or PATCH /record/v1/vendor/{id}. Unknown fields are ignored. */
export function writeVendor(db: Database, body: Body, now: number, id?: number): { id: number } {
  checkVendorValues(body);
  const { stamp } = localNow(now);
  db.exec('BEGIN');
  try {
    let vendorId: number;
    if (id === undefined) {
      const externalId = text(body.externalId);
      if (externalId !== null && db.prepare('SELECT 1 FROM ns_vendor WHERE externalid = ?').get(externalId)) {
        throw new MockRecordError(400, 'DUP_RCRD', 'A record with this external ID already exists.', 'externalId');
      }
      const isPerson = body.isPerson === true;
      if (!isPerson && !text(body.companyName)) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Company Name', 'companyName');
      if (isPerson && !text(body.lastName)) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Last Name', 'lastName');
      const subsidiary = refId(body.subsidiary);
      if (subsidiary === null) throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Primary Subsidiary', 'subsidiary');
      vendorId = Math.max(500, ((db.prepare('SELECT MAX(id) AS m FROM ns_vendor').get() as { m: number | null }).m ?? 0) + 1);
      const entityId = text(body.entityId) ?? `V${vendorId}`;
      checkUniqueEntityId(db, entityId, null);
      const v = (k: string): string | null => text(body[k]);
      db.prepare(
        `INSERT INTO ns_vendor (id, entityid, externalid, isperson, companyname, firstname, lastname, email, phone, fax, url, taxidnum,
           isinactive, subsidiary, datecreated, lastmodifieddate, _written_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(vendorId, entityId, externalId, isPerson ? 'T' : 'F', v('companyName'), v('firstName'), v('lastName'), v('email'), v('phone'),
        v('fax'), v('url'), v('taxIdNum'), body.isInactive === true ? 'T' : 'F', subsidiary, stamp, stamp, now);
    } else {
      vendorId = id;
      if (!db.prepare('SELECT 1 FROM ns_vendor WHERE id = ?').get(id)) {
        throw new MockRecordError(404, 'NONEXISTENT_ID', 'The record instance does not exist. Provide a valid record instance ID.');
      }
      for (const [field, column] of VENDOR_TEXT_FIELDS) {
        if (!(field in body)) continue;
        const value = text(body[field]);
        if (field === 'entityId') {
          if (value === null || value === '') throw new MockRecordError(400, 'USER_ERROR', 'Please enter value(s) for: Vendor ID', 'entityId');
          checkUniqueEntityId(db, value, id);
        }
        db.prepare(`UPDATE ns_vendor SET ${column} = ? WHERE id = ?`).run(value === '' ? null : value, id);
      }
      if ('isInactive' in body) db.prepare('UPDATE ns_vendor SET isinactive = ? WHERE id = ?').run(body.isInactive === true ? 'T' : 'F', id);
      db.prepare('UPDATE ns_vendor SET lastmodifieddate = ?, _written_at = ? WHERE id = ?').run(stamp, now, id);
    }
    if (body.addressBook !== undefined) writeAddressBook(db, vendorId, body.addressBook, now);
    db.exec('COMMIT');
    return { id: vendorId };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
