import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { Item } from '../../../src/agave/schemas/item.js';
import { itemMapper, ITEM_TYPES } from '../../../src/mappers/item.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import type { NsItemRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const ctx = (): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings: { timeZone: 'UTC' } as AccountSettings, includeSourceData: false });
const row: NsItemRow = {
  id: '401', itemid: 'CONC-4000', displayname: 'Concrete', itemtype: 'NonInvtPart', purchasedescription: 'Ready-mix concrete 4000 psi (cy)',
  cost: '165', expenseaccount: '6', incomeaccount: '10', assetaccount: null, isinactive: 'F',
  datecreated: '2026-01-01 08:00:00', lastmodifieddate: '2026-01-02 08:00:00',
};

describe('itemMapper', () => {
  it('maps an item', () => {
    const i = itemMapper.toAgave(row, ctx());
    expect(i).toMatchObject({
      name: 'CONC-4000', description: 'Ready-mix concrete 4000 psi (cy)', type: 'Non-inventory Item', status: 'Active', unit_cost: '165',
      expense_account_id: toAgaveId('acct1', 'ledger_account', '6'), income_account_id: toAgaveId('acct1', 'ledger_account', '10'), asset_account_id: null,
    });
    expect(Item.parse(i)).toEqual(i);
  });

  it('handles missing cost and description, and fractional costs', () => {
    expect(itemMapper.toAgave({ ...row, cost: null, purchasedescription: null }, ctx())).toMatchObject({ unit_cost: null, description: 'Concrete' });
    expect(itemMapper.toAgave({ ...row, cost: '.75' }, ctx()).unit_cost).toBe('0.75');
    expect(itemMapper.toAgave({ ...row, cost: '7.75000' }, ctx()).unit_cost).toBe('7.75000');
  });

  it('maps item types both ways', () => {
    expect(ITEM_TYPES.toName('OthCharge')).toBe('Other Charge');
    expect(ITEM_TYPES.toCode('Service')).toBe('Service');
    expect(ITEM_TYPES.toCode('Other Charge')).toBe('OthCharge');
  });
});
