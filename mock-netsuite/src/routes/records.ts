import type { Context, Hono } from 'hono';
import type { Database } from '../db.js';
import { nsError } from '../errors.js';

export const RECORD_PATH = '/services/rest/record/v1';

type Row = Record<string, unknown>;

const nsBool = (v: unknown): boolean => v === 'T';
const num = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));
const str = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));

/** Drops undefined values, as NetSuite omits empty fields from REST records. */
function compact(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

function selfLink(c: Context, type: string, id: number | string): Array<{ rel: string; href: string }> {
  return [{ rel: 'self', href: `${new URL(c.req.url).origin}${RECORD_PATH}/${type}/${id}` }];
}

function ref(c: Context, type: string, id: unknown, refName?: unknown): Record<string, unknown> | undefined {
  if (id === null || id === undefined) return undefined;
  return compact({ links: selfLink(c, type, String(id)), id: String(id), refName: str(refName) });
}

function getVendor(c: Context, db: Database, id: number): Record<string, unknown> | null {
  const v = db.prepare('SELECT * FROM ns_vendor WHERE id = ?').get(id) as Row | undefined;
  if (!v) return null;
  return compact({
    links: selfLink(c, 'vendor', id),
    id: String(v.id),
    entityId: str(v.entityid),
    externalId: str(v.externalid),
    isPerson: nsBool(v.isperson),
    companyName: str(v.companyname),
    firstName: str(v.firstname),
    lastName: str(v.lastname),
    email: str(v.email),
    phone: str(v.phone),
    fax: str(v.fax),
    url: str(v.url),
    taxIdNum: str(v.taxidnum),
    isInactive: nsBool(v.isinactive),
    subsidiary: ref(c, 'subsidiary', v.subsidiary),
    dateCreated: str(v.datecreated),
    lastModifiedDate: str(v.lastmodifieddate),
  });
}

function getVendorBill(c: Context, db: Database, id: number, expand: boolean): Record<string, unknown> | null {
  const t = db.prepare(`SELECT * FROM ns_transaction WHERE id = ? AND type = 'VendBill'`).get(id) as Row | undefined;
  if (!t) return null;
  const vendor = db.prepare('SELECT entityid, companyname, firstname, lastname FROM ns_vendor WHERE id = ?').get(t.entity as number) as Row | undefined;
  const vendorName = vendor ? (vendor.companyname ?? `${String(vendor.firstname)} ${String(vendor.lastname)}`) : undefined;
  const lines = db
    .prepare(`SELECT * FROM ns_transactionline WHERE "transaction" = ? AND mainline = 'F' ORDER BY linesequencenumber`)
    .all(id) as Row[];

  const sublist = (type: string, rows: Row[], map: (r: Row) => Record<string, unknown>): Record<string, unknown> => {
    const link = `${new URL(c.req.url).origin}${RECORD_PATH}/vendorBill/${id}/${type}`;
    return expand
      ? { links: [{ rel: 'self', href: link }], items: rows.map(map), totalResults: rows.length }
      : { links: [{ rel: 'self', href: link }] };
  };
  const common = (r: Row): Record<string, unknown> => ({
    line: num(r.id),
    customer: ref(c, 'job', r.entity),
    isBillable: nsBool(r.isbillable),
    cseg_cost_code: ref(c, 'customrecord_cseg_cost_code', r.cseg_cost_code),
    cseg_cost_type: ref(c, 'customrecord_cseg_cost_type', r.cseg_cost_type),
  });

  return compact({
    links: selfLink(c, 'vendorBill', id),
    id: String(t.id),
    tranId: str(t.tranid),
    externalId: str(t.externalid),
    entity: ref(c, 'vendor', t.entity, vendorName),
    tranDate: str(t.trandate),
    dueDate: str(t.duedate),
    memo: str(t.memo),
    total: num(t.foreigntotal),
    status: t.status === null ? undefined : { id: str(t.status), refName: str(t.status) },
    createdDate: str(t.createddate),
    lastModifiedDate: str(t.lastmodifieddate),
    item: sublist('item', lines.filter((l) => l.item !== null), (r) =>
      compact({ ...common(r), item: ref(c, 'item', r.item), description: str(r.memo), quantity: num(r.quantity), rate: num(r.rate), amount: -Number(r.netamount) })),
    expense: sublist('expense', lines.filter((l) => l.item === null), (r) =>
      compact({ ...common(r), account: ref(c, 'account', r.expenseaccount), memo: str(r.memo), amount: -Number(r.netamount) })),
  });
}

const READERS: Record<string, (c: Context, db: Database, id: number, expand: boolean) => Record<string, unknown> | null> = {
  vendor: (c, db, id) => getVendor(c, db, id),
  vendorBill: getVendorBill,
};

export function registerRecordRoutes(app: Hono, db: Database): void {
  app.get(`${RECORD_PATH}/:type/:id`, (c) => {
    const type = c.req.param('type');
    const reader = READERS[type];
    if (!reader) return nsError(c, 400, 'INVALID_PARAMETER', `Record type '${type}' does not exist or is not supported.`);
    const rawId = c.req.param('id');
    const record = /^\d+$/.test(rawId) ? reader(c, db, Number(rawId), c.req.query('expandSubResources') === 'true') : null;
    if (!record) {
      return nsError(c, 404, 'NONEXISTENT_ID', 'The record instance does not exist. Provide a valid record instance ID.');
    }
    return c.json(record);
  });

  // Writes arrive in milestone 7 (record-writers.ts). Until then, answer like NetSuite rejecting the call.
  const notYet = (c: Context): Response =>
    nsError(c, 400, 'INVALID_PARAMETER', 'Record writes are not supported by the mock yet (milestone 7).');
  app.post(`${RECORD_PATH}/:type`, notYet);
  app.patch(`${RECORD_PATH}/:type/:id`, notYet);
}
