import type { Item } from '../agave/schemas/item.js';
import { condition, escapeLiteral, SuiteQLBuilder, type SuiteQLOrder } from '../netsuite/suiteql.js';
import type { NsItemRow } from '../netsuite/types.js';
import {
  baseFields, codeNames, decimalOrNull, inactiveFromStatus, nullIfEmpty, refId, selectDateTime, statusFromInactive,
} from './shared.js';
import type { Mapper } from './types.js';

/** NetSuite itemtype codes → readable names. `?type=Service` and `?type=OthCharge` both work as filters. */
export const ITEM_TYPES = codeNames({
  InvtPart: 'Inventory Item', NonInvtPart: 'Non-inventory Item', Service: 'Service', OthCharge: 'Other Charge',
  Kit: 'Kit/Package', Assembly: 'Assembly', Discount: 'Discount', Markup: 'Markup', Payment: 'Payment',
  Subtotal: 'Subtotal', Description: 'Description', Group: 'Item Group', GiftCert: 'Gift Certificate', DwnLdItem: 'Download Item',
});

const COLUMNS = [
  'id', 'itemid', 'displayname', 'itemtype', 'purchasedescription', 'cost', 'expenseaccount', 'incomeaccount', 'assetaccount',
  'isinactive', 'datecreated', 'lastmodifieddate',
] as const;

function itemQuery(): SuiteQLBuilder {
  return new SuiteQLBuilder()
    .select(
      'i.id', 'i.itemid', 'i.displayname', 'i.itemtype', 'i.purchasedescription', 'i.cost', 'i.expenseaccount', 'i.incomeaccount',
      'i.assetaccount', 'i.isinactive', selectDateTime('i.createddate', 'datecreated'), selectDateTime('i.lastmodifieddate', 'lastmodifieddate'),
    )
    .from('item', 'i');
}

const DEFAULT_ORDER: SuiteQLOrder[] = [{ column: 'i.id', dir: 'ASC' }];

export const itemMapper: Mapper<NsItemRow, Item> = {
  objectType: 'item',
  // Deleted items are recorded per item record type (serviceitem, ...). (verify; include_deleted finds none for 'item')
  netsuiteRecordType: 'item',
  columns: COLUMNS,
  defaultOrder: DEFAULT_ORDER,
  filterFields: {
    name: { column: 'i.itemid', type: 'string' },
    description: { column: 'i.purchasedescription', type: 'string' },
    type: { column: 'i.itemtype', type: 'string', toNetSuite: ITEM_TYPES.toCode },
    status: { column: 'i.isinactive', type: 'string', toNetSuite: inactiveFromStatus },
    expense_account_id: { column: 'i.expenseaccount', type: 'id', objectType: 'ledger_account' },
    income_account_id: { column: 'i.incomeaccount', type: 'id', objectType: 'ledger_account' },
    asset_account_id: { column: 'i.assetaccount', type: 'id', objectType: 'ledger_account' },
    source_id: { column: 'i.id', type: 'number' },
    source_create_time: { column: 'i.createddate', type: 'datetime' },
    source_update_time: { column: 'i.lastmodifieddate', type: 'datetime' },
  },
  listQuery: (where, order) => itemQuery().where(...where).orderBy(...order),
  byIdQuery: (id) => itemQuery().where(condition('i.id', '=', escapeLiteral(Number(id)))),
  toAgave: (row, ctx) => ({
    ...baseFields(row, 'item', ctx, row),
    name: nullIfEmpty(row.itemid),
    description: nullIfEmpty(row.purchasedescription) ?? nullIfEmpty(row.displayname),
    type: ITEM_TYPES.toName(row.itemtype),
    status: statusFromInactive(row.isinactive),
    unit_cost: decimalOrNull(row.cost),
    expense_account_id: refId(ctx, 'ledger_account', row.expenseaccount),
    income_account_id: refId(ctx, 'ledger_account', row.incomeaccount),
    asset_account_id: refId(ctx, 'ledger_account', row.assetaccount),
  }),
};
