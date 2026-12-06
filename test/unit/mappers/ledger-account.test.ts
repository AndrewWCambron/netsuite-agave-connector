import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { BankAccount, LedgerAccount } from '../../../src/agave/schemas/ledger-account.js';
import { ACCOUNT_TYPES, bankAccountMapper, ledgerAccountMapper } from '../../../src/mappers/ledger-account.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import type { NsAccountRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = { timeZone: 'America/Los_Angeles' } as AccountSettings;
const ctx = (): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings, includeSourceData: false });
const row: NsAccountRow = {
  id: '5', acctnumber: '5000', fullname: 'Job Cost : Labor', accttype: 'COGS', description: null, parent: '13', isinactive: 'F',
  datecreated: '2026-01-01 08:00:00', lastmodifieddate: '2026-01-02 08:00:00',
};

describe('ledgerAccountMapper', () => {
  it('maps an account with a readable type and parent', () => {
    const a = ledgerAccountMapper.toAgave(row, ctx());
    expect(a).toMatchObject({ name: 'Job Cost : Labor', number: '5000', type: 'Cost of Goods Sold', parent_id: toAgaveId('acct1', 'ledger_account', '13') });
    expect(LedgerAccount.parse(a)).toEqual(a);
    expect(ledgerAccountMapper.toAgave({ ...row, accttype: 'NewType', acctnumber: null, parent: null }, ctx())).toMatchObject({ type: 'NewType', number: null, parent_id: null });
  });

  it('type filter accepts readable names and codes', () => {
    expect(ACCOUNT_TYPES.toCode('Cost of Goods Sold')).toBe('COGS');
    expect(ACCOUNT_TYPES.toCode('cost of goods sold')).toBe('COGS');
    expect(ACCOUNT_TYPES.toCode('COGS')).toBe('COGS');
    expect(ACCOUNT_TYPES.toCode('Spaceship')).toBeNull();
    expect(ACCOUNT_TYPES.toCode('toString')).toBeNull();
  });
});

describe('bankAccountMapper', () => {
  it('links to the ledger account and only queries Bank accounts', () => {
    const b = bankAccountMapper.toAgave({ ...row, id: '1', accttype: 'Bank', fullname: 'Operating Checking' }, ctx());
    expect(b.id).toBe(toAgaveId('acct1', 'bank_account', '1'));
    expect(b.ledger_account_id).toBe(toAgaveId('acct1', 'ledger_account', '1'));
    expect(BankAccount.parse(b)).toEqual(b);
    expect(bankAccountMapper.byIdQuery('1', settings).build()).toMatch(/WHERE a\.accttype = 'Bank' AND a\.id = 1$/);
  });
});
