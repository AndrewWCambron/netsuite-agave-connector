import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CostCode } from '../../src/agave/schemas/cost-code.js';
import { CostType } from '../../src/agave/schemas/cost-type.js';
import { Item } from '../../src/agave/schemas/item.js';
import { BankAccount, LedgerAccount } from '../../src/agave/schemas/ledger-account.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

const ids = (rows: Array<{ source_id: string }>) => rows.map((r) => r.source_id);

describe('cost codes (custom_segment)', () => {
  it('lists two tiers with parent_id on the second tier', async () => {
    const { status, body } = await stack.json<CostCode[]>('/cost-codes?per_page=1000');
    expect(status).toBe(200);
    expect(body).toHaveLength(16);
    for (const c of body) expect(CostCode.safeParse(c).success).toBe(true);
    const concrete = body.find((c) => c.code === '03');
    expect(concrete).toMatchObject({ name: 'Concrete', parent_id: null, project_id: null, status: 'Active' });
    const formwork = body.find((c) => c.code === '03-100');
    expect(formwork).toMatchObject({ name: 'Formwork', parent_id: concrete?.id });
  });

  it('filters children by parent_id and shows by both ID forms', async () => {
    const parent = (await stack.json<CostCode>('/cost-codes/source_id:504')).body;
    expect(parent.code).toBe('03');
    const kids = await stack.json<CostCode[]>('/cost-codes', { body: { filters: [{ field: 'parent_id', operator: '=', value: parent.id }] } });
    expect(kids.body.map((c) => c.code)).toEqual(['03-100', '03-200', '03-300']);
    const byAgave = await stack.json<CostCode>(`/cost-codes/${kids.body[0]?.id}`);
    expect(byAgave.body).toEqual(kids.body[0]);
  });
});

describe('cost types', () => {
  it('lists the cost type segment', async () => {
    const { body } = await stack.json<CostType[]>('/cost-types');
    expect(body.map((t) => [t.code, t.name])).toEqual([['L', 'Labor'], ['M', 'Material'], ['S', 'Subcontract'], ['E', 'Equipment'], ['O', 'Other']]);
    for (const t of body) expect(CostType.safeParse(t).success).toBe(true);
    expect((await stack.json<CostType>('/cost-types/source_id:603')).body.code).toBe('S');
  });
});

describe('ledger and bank accounts', () => {
  it('lists ledger accounts with readable types', async () => {
    const { body } = await stack.json<LedgerAccount[]>('/ledger-accounts');
    expect(body).toHaveLength(12);
    for (const a of body) expect(LedgerAccount.safeParse(a).success).toBe(true);
    expect(body.find((a) => a.source_id === '4')).toMatchObject({ name: 'Retainage Payable', number: '2050', type: 'Other Current Liability' });
    expect(body.find((a) => a.source_id === '12')?.status).toBe('Inactive');
    const cogs = await stack.json<LedgerAccount[]>('/ledger-accounts?type=Cost of Goods Sold');
    expect(ids(cogs.body)).toEqual(['5', '6', '7', '8', '9']);
    expect(ids((await stack.json<LedgerAccount[]>('/ledger-accounts?type=COGS')).body)).toEqual(['5', '6', '7', '8', '9']);
    expect((await stack.call('/ledger-accounts?type=Spaceship')).status).toBe(400);
  });

  it('lists bank accounts only, linked to their ledger account', async () => {
    const { body } = await stack.json<BankAccount[]>('/bank-accounts');
    expect(ids(body)).toEqual(['1', '2']);
    for (const a of body) expect(BankAccount.safeParse(a).success).toBe(true);
    expect(body[0]?.ledger_account_id).toBe(stack.agaveId('ledger_account', '1'));
    expect(body[0]?.id).not.toBe(body[0]?.ledger_account_id);
    expect((await stack.json<LedgerAccount>(`/ledger-accounts/${body[0]?.ledger_account_id}`)).body.name).toBe('Operating Checking');
    expect((await stack.call('/bank-accounts/source_id:3')).status).toBe(404);
  });
});

describe('items', () => {
  it('lists items with readable types, costs and account IDs', async () => {
    const { body } = await stack.json<Item[]>('/items?per_page=1000');
    expect(body).toHaveLength(11);
    for (const i of body) expect(Item.safeParse(i).success).toBe(true);
    expect(body.find((i) => i.source_id === '402')).toMatchObject({
      name: 'REBAR-5', type: 'Non-inventory Item', unit_cost: '18.5', status: 'Active',
      expense_account_id: stack.agaveId('ledger_account', '6'), income_account_id: stack.agaveId('ledger_account', '10'), asset_account_id: null,
    });
    expect(body.find((i) => i.source_id === '406')?.status).toBe('Inactive');
  });

  it('filters by type like the collection (?type=Service)', async () => {
    expect(ids((await stack.json<Item[]>('/items?type=Service')).body)).toEqual(['403', '404']);
    expect(ids((await stack.json<Item[]>('/items?type=Other Charge&per_page=2')).body)).toEqual(['405', '451']);
    const byAccount = await stack.json<Item[]>('/items?expense_account_id=source_id:8');
    expect(ids(byAccount.body)).toEqual(['403']);
  });
});

describe('cost code design comes from settings', () => {
  let items: Stack;
  let tasks: Stack;
  let noTypes: Stack;
  beforeAll(async () => {
    [items, tasks, noTypes] = await Promise.all([
      startStack({ settings: { costCodeDesign: 'other_charge_item' } }),
      startStack({ settings: { costCodeDesign: 'project_task' } }),
      startStack({ settings: { costTypeSegmentId: null } }),
    ]);
  });
  afterAll(async () => { await Promise.all([items.close(), tasks.close(), noTypes.close()]); });

  it('other_charge_item: one code per project item, scoped to the project', async () => {
    const { body } = await items.json<CostCode[]>('/cost-codes');
    expect(ids(body)).toEqual(['451', '452', '453', '454', '455']);
    for (const c of body) expect(CostCode.safeParse(c).success).toBe(true);
    expect(body[0]).toMatchObject({ code: '03-100', name: 'Formwork labor', parent_id: null, project_id: items.agaveId('project', '301') });
    const p303 = await items.json<CostCode[]>('/cost-codes?project_id=source_id:303');
    expect(p303.body.map((c) => c.code)).toEqual(['09-200']);
    // Plain items (405 PERMIT-FEE is an other charge without a project prefix) are not cost codes.
    expect((await items.call('/cost-codes/source_id:405')).status).toBe(404);
  });

  it('project_task: tasks with parent tasks and projects', async () => {
    const { body } = await tasks.json<CostCode[]>('/cost-codes');
    expect(body.map((c) => [c.source_id, c.code, c.name, c.status])).toEqual([
      ['701', '03', 'Concrete', 'Active'],
      ['702', '03-100', 'Formwork', 'Active'],
      ['703', '03-300', 'Cast-in-Place Concrete', 'Inactive'],
      ['704', '09', 'Finishes', 'Active'],
      ['705', '09-200', 'Drywall', 'Active'],
    ]);
    expect(body[1]?.parent_id).toBe(body[0]?.id);
    expect(body[4]).toMatchObject({ parent_id: body[3]?.id, project_id: tasks.agaveId('project', '303') });
    // Cost types still come from the segment.
    expect((await tasks.json<CostType[]>('/cost-types')).body).toHaveLength(5);
  });

  it('no cost type segment: empty list, 404 on show', async () => {
    expect((await noTypes.json<CostType[]>('/cost-types')).body).toEqual([]);
    const res = await noTypes.json<ErrorResponse>('/cost-types/source_id:601');
    expect(res.status).toBe(404);
  });
});
