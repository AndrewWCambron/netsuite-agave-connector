import { z } from 'zod';
import { ApInvoice, ApInvoiceCreate, ApInvoiceLineItem } from './schemas/ap-invoice.js';
import { ApPayment, ApPaymentLineItem } from './schemas/ap-payment.js';
import { BulkWriteBody, bulkWriteResultSchema, MAX_BULK_RECORDS } from './schemas/bulk.js';
import { AgaveFilterSchema, DEFAULT_PER_PAGE, MAX_PER_PAGE, OrderBySchema } from './schemas/common.js';
import { CostCode } from './schemas/cost-code.js';
import { CostType } from './schemas/cost-type.js';
import { ErrorBody } from './schemas/errors.js';
import { Item } from './schemas/item.js';
import { BankAccount, LedgerAccount } from './schemas/ledger-account.js';
import { Project } from './schemas/project.js';
import { VendorBulkUpdate, Vendor, VendorCreate, VendorUpdate } from './schemas/vendor.js';

type Json = Record<string, unknown>;

/** Every schema in the document, by component name; `io` picks the input or output side of transforms. */
const SCHEMAS: Record<string, { schema: z.ZodType; io: 'input' | 'output' }> = {
  Vendor: { schema: Vendor, io: 'output' },
  VendorCreate: { schema: VendorCreate, io: 'input' },
  VendorUpdate: { schema: VendorUpdate, io: 'input' },
  VendorBulkWrite: { schema: BulkWriteBody.safeExtend({ creates: z.array(VendorCreate).max(MAX_BULK_RECORDS), updates: z.array(VendorBulkUpdate).max(MAX_BULK_RECORDS) }), io: 'input' },
  VendorBulkWriteResult: { schema: bulkWriteResultSchema(Vendor), io: 'output' },
  Project: { schema: Project, io: 'output' },
  CostCode: { schema: CostCode, io: 'output' },
  CostType: { schema: CostType, io: 'output' },
  LedgerAccount: { schema: LedgerAccount, io: 'output' },
  BankAccount: { schema: BankAccount, io: 'output' },
  Item: { schema: Item, io: 'output' },
  ApInvoice: { schema: ApInvoice, io: 'output' },
  ApInvoiceLineItem: { schema: ApInvoiceLineItem, io: 'output' },
  ApInvoiceCreate: { schema: ApInvoiceCreate, io: 'input' },
  ApPayment: { schema: ApPayment, io: 'output' },
  ApPaymentLineItem: { schema: ApPaymentLineItem, io: 'output' },
  ListBody: { schema: z.object({ filters: z.array(AgaveFilterSchema).optional(), order_by: z.array(OrderBySchema).optional() }), io: 'input' },
  Error: { schema: ErrorBody, io: 'output' },
};

function jsonSchema(name: string): Json {
  const entry = SCHEMAS[name];
  if (!entry) throw new Error(`Unknown schema ${name}`);
  // OpenAPI 3.1 schemas are JSON Schema 2020-12; transforms and preprocessors become their input/output side.
  const { $schema: _ignored, ...schema } = z.toJSONSchema(entry.schema, { io: entry.io, unrepresentable: 'any' }) as Json;
  return schema;
}

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Json): Json => ({ content: { 'application/json': { schema } } });
const errorResponse = (description: string): Json => ({ description, ...json(ref('Error')) });

const ERRORS: Json = {
  400: errorResponse('Invalid request, unknown filter field, or NetSuite rejected the record (`netsuite_rejected`, with `source_error`)'),
  401: errorResponse('Missing or bad caller credentials'),
  404: errorResponse('No such record'),
  503: errorResponse('NetSuite busy or unavailable after retries'),
  504: errorResponse('The request would exceed the time budget'),
};
const WRITE_ERRORS: Json = {
  ...ERRORS,
  409: errorResponse('Same Idempotency-Key still running'),
  422: errorResponse('Missing reference, invalid retainage, totals mismatch, unsupported field, or Idempotency-Key reused with another body'),
};

const HEADER_PARAMS: Json[] = [
  { name: 'API-Version', in: 'header', required: false, schema: { type: 'string', example: '2021-11-21' } },
  { name: 'Include-Source-Data', in: 'header', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: 'Adds the raw NetSuite record as `source_data`.' },
];
const LIST_PARAMS: Json[] = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'per_page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: MAX_PER_PAGE, default: DEFAULT_PER_PAGE } },
  { name: 'include_deleted', in: 'query', schema: { type: 'boolean', default: false }, description: 'Adds records from NetSuite\'s deleted-records table with `status: "Deleted"`.' },
  { name: 'filters', in: 'query', schema: { type: 'string' }, description: 'JSON array of `{field, operator, value}`, or plain `field=value` parameters. Filters may also be sent in a GET body (`ListBody`).' },
  { name: 'order_by', in: 'query', schema: { type: 'string' }, description: 'JSON array of `{field, dir}`.' },
];
const ID_PARAM: Json = { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Agave UUID or `source_id:<NetSuite internal ID>`.' };
const LINE_ID_PARAM: Json = { name: 'lineId', in: 'path', required: true, schema: { type: 'string' }, description: 'Agave UUID or `source_id:<line ID within the parent>`.' };
const IDEMPOTENCY_PARAM: Json = {
  name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,64}$' },
  description: 'Retrying with the same key never creates a second record. Without it, an identical body is deduplicated for 24 h.',
};

interface Resource { path: string; tag: string; schema: string; lines?: string; create?: string; update?: string; bulk?: [string, string] }

/** Everything the connector serves (src/routes). The unit test checks this against the registered routes. */
export const RESOURCES: Resource[] = [
  { path: '/vendors', tag: 'Vendors', schema: 'Vendor', create: 'VendorCreate', update: 'VendorUpdate', bulk: ['VendorBulkWrite', 'VendorBulkWriteResult'] },
  { path: '/projects', tag: 'Projects', schema: 'Project' },
  { path: '/cost-codes', tag: 'Cost codes', schema: 'CostCode' },
  { path: '/cost-types', tag: 'Cost types', schema: 'CostType' },
  { path: '/ledger-accounts', tag: 'Ledger accounts', schema: 'LedgerAccount' },
  { path: '/bank-accounts', tag: 'Bank accounts', schema: 'BankAccount' },
  { path: '/items', tag: 'Items', schema: 'Item' },
  { path: '/ap-invoices', tag: 'AP invoices', schema: 'ApInvoice', lines: 'ApInvoiceLineItem', create: 'ApInvoiceCreate' },
  { path: '/ap-payments', tag: 'AP payments', schema: 'ApPayment', lines: 'ApPaymentLineItem' },
];

function listOp(tag: string, summary: string, schema: string, extraParams: Json[] = []): Json {
  return {
    tags: [tag], summary, parameters: [...extraParams, ...HEADER_PARAMS, ...LIST_PARAMS],
    requestBody: { required: false, description: 'Optional filters and order_by (Agave callers may send them in a GET body).', ...json(ref('ListBody')) },
    responses: { 200: { description: 'One page', ...json({ type: 'array', items: ref(schema) }) }, ...ERRORS },
  };
}

function paths(): Json {
  const out: Record<string, Json> = {};
  for (const r of RESOURCES) {
    const name = r.tag.toLowerCase();
    out[r.path] = {
      get: listOp(r.tag, `List ${name}`, r.schema),
      ...(r.create ? {
        post: {
          tags: [r.tag], summary: `Create one of ${name}`, parameters: [IDEMPOTENCY_PARAM, ...HEADER_PARAMS],
          requestBody: { required: true, ...json(ref(r.create)) },
          responses: { 200: { description: 'Created (read back from NetSuite). `Idempotent-Replayed: true` on a replay.', ...json(ref(r.schema)) }, ...WRITE_ERRORS },
        },
      } : {}),
      ...(r.bulk ? {
        patch: {
          tags: [r.tag], summary: `Bulk create and update ${name}`, parameters: [IDEMPOTENCY_PARAM, ...HEADER_PARAMS],
          requestBody: { required: true, ...json(ref(r.bulk[0])) },
          responses: { 200: { description: 'One result per record, in request order', ...json(ref(r.bulk[1])) }, ...ERRORS },
        },
      } : {}),
    };
    out[`${r.path}/{id}`] = {
      get: { tags: [r.tag], summary: `Show one of ${name}`, parameters: [ID_PARAM, ...HEADER_PARAMS], responses: { 200: { description: 'The record', ...json(ref(r.schema)) }, ...ERRORS } },
      ...(r.update ? {
        put: {
          tags: [r.tag], summary: `Update one of ${name} (only the fields sent)`, parameters: [ID_PARAM, ...HEADER_PARAMS],
          requestBody: { required: true, ...json(ref(r.update)) },
          responses: { 200: { description: 'The record after the update', ...json(ref(r.schema)) }, ...WRITE_ERRORS },
        },
      } : {}),
    };
    if (r.lines) {
      out[`${r.path}/{id}/line-items`] = { get: listOp(r.tag, 'List line items', r.lines, [ID_PARAM]) };
      out[`${r.path}/{id}/line-items/{lineId}`] = {
        get: { tags: [r.tag], summary: 'Show one line item', parameters: [ID_PARAM, LINE_ID_PARAM, ...HEADER_PARAMS], responses: { 200: { description: 'The line', ...json(ref(r.lines)) }, ...ERRORS } },
      };
    }
  }
  out['/health'] = { get: { tags: ['Service'], summary: 'Liveness', security: [], responses: { 200: { description: 'OK', ...json({ type: 'object', properties: { status: { const: 'ok' } } }) } } } };
  return out;
}

/** OpenAPI 3.1 document built from the zod schemas the routes validate with. */
export function buildOpenApiDocument(): Json {
  return {
    openapi: '3.1.0',
    info: {
      title: 'NetSuite connector for Agave',
      version: '0.1.0',
      description: 'Agave-style endpoints backed by Oracle NetSuite. Money is a decimal string ("10.00"); times are UTC ISO strings.',
    },
    security: [{ ClientId: [], ClientSecret: [], AccountToken: [] }],
    paths: paths(),
    components: {
      securitySchemes: {
        ClientId: { type: 'apiKey', in: 'header', name: 'Client-Id' },
        ClientSecret: { type: 'apiKey', in: 'header', name: 'Client-Secret' },
        AccountToken: { type: 'apiKey', in: 'header', name: 'Account-Token' },
      },
      schemas: Object.fromEntries(Object.keys(SCHEMAS).map((name) => [name, jsonSchema(name)])),
    },
  };
}
