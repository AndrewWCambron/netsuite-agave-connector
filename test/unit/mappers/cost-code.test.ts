import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { CostCode } from '../../../src/agave/schemas/cost-code.js';
import {
  customSegmentStrategy, otherChargeItemStrategy, parseCostCodeItemName, projectTaskStrategy, segmentCostTypeMapper, splitTaskTitle,
  strategyFor,
} from '../../../src/mappers/cost-code.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = {
  timeZone: 'America/Los_Angeles', subsidiaryId: '1', costCodeDesign: 'custom_segment',
  costCodeSegmentId: 'cseg_cost_code', costTypeSegmentId: 'cseg_cost_type',
} as AccountSettings;
const ctx = (): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings, includeSourceData: false });
const times = { datecreated: '2026-01-01 08:00:00', lastmodifieddate: '2026-01-02 08:00:00' };

describe('strategyFor', () => {
  it('picks the cost code source from settings', () => {
    expect(strategyFor(settings).costCodes.netsuiteRecordType).toBe('customrecord_cseg_cost_code');
    expect(strategyFor({ ...settings, costCodeDesign: 'other_charge_item' }).costCodes.netsuiteRecordType).toBe('otherchargeitem');
    expect(strategyFor({ ...settings, costCodeDesign: 'project_task' }).costCodes.netsuiteRecordType).toBe('projecttask');
    for (const design of ['custom_segment', 'other_charge_item', 'project_task'] as const) {
      expect(strategyFor({ ...settings, costCodeDesign: design }).costCodes.objectType).toBe('cost_code');
    }
  });

  it('uses the cost type segment for every design, or none', () => {
    expect(strategyFor(settings).costTypes?.netsuiteRecordType).toBe('customrecord_cseg_cost_type');
    expect(strategyFor({ ...settings, costCodeDesign: 'project_task' }).costTypes?.objectType).toBe('cost_type');
    expect(strategyFor({ ...settings, costTypeSegmentId: null }).costTypes).toBeNull();
  });

  it('needs a segment ID for custom_segment', () => {
    expect(() => customSegmentStrategy({ ...settings, costCodeSegmentId: null })).toThrow(/costCodeSegmentId/);
  });
});

describe('customSegmentStrategy', () => {
  const m = customSegmentStrategy(settings);

  it('maps tiered values', () => {
    const top = m.toAgave({ id: '504', name: '03', description: 'Concrete', parent: null, isinactive: 'F', ...times }, ctx());
    const child = m.toAgave({ id: '505', name: '03-100', description: 'Formwork', parent: '504', isinactive: 'T', ...times }, ctx());
    expect(top).toMatchObject({ code: '03', name: 'Concrete', parent_id: null, project_id: null, status: 'Active' });
    expect(child).toMatchObject({ code: '03-100', parent_id: toAgaveId('acct1', 'cost_code', '504'), status: 'Inactive' });
    expect(CostCode.parse(child)).toEqual(child);
  });

  it('queries the segment record from settings', () => {
    expect(m.byIdQuery('505', settings).build()).toMatch(/FROM customrecord_cseg_cost_code s WHERE s\.id = 505$/);
    expect(m.listQuery([], [...m.defaultOrder], settings).build()).toContain("TO_CHAR(s.lastmodified, 'YYYY-MM-DD HH24:MI:SS') AS lastmodifieddate");
  });
});

describe('otherChargeItemStrategy', () => {
  const m = otherChargeItemStrategy();

  it('parses {project}-{code}.{type} names', () => {
    expect(parseCostCodeItemName('P-301-03-100.L', 'P-301')).toEqual({ code: '03-100', costType: 'L' });
    expect(parseCostCodeItemName('1001-05.500.M', '1001')).toEqual({ code: '05.500', costType: 'M' });
    expect(parseCostCodeItemName('P-301-03-100', 'P-301')).toEqual({ code: '03-100', costType: null });
    expect(parseCostCodeItemName('P-3011-03.L', 'P-301')).toBeNull();
  });

  it('maps an item to a project-scoped cost code', () => {
    const c = m.toAgave({ id: '451', itemid: 'P-301-03-100.L', displayname: 'Formwork labor', project: '301', projectnumber: 'P-301', isinactive: 'F', ...times }, ctx());
    expect(c).toMatchObject({ code: '03-100', name: 'Formwork labor', parent_id: null, project_id: toAgaveId('acct1', 'project', '301') });
    expect(CostCode.parse(c)).toEqual(c);
  });

  it('only selects other charge items prefixed by a project number', () => {
    const sql = m.listQuery([], [], settings).build();
    expect(sql).toContain('LEFT JOIN job j ON SUBSTR(i.itemid, 1, LENGTH(j.entityid)) = j.entityid');
    expect(sql).toContain("i.itemtype = 'OthCharge' AND j.id IS NOT NULL AND SUBSTR(i.itemid, LENGTH(j.entityid) + 1, 1) = '-'");
  });
});

describe('projectTaskStrategy', () => {
  const m = projectTaskStrategy();

  it('splits titles into code and name', () => {
    expect(splitTaskTitle('03-100 Formwork')).toEqual({ code: '03-100', name: 'Formwork' });
    expect(splitTaskTitle('09 Finishes')).toEqual({ code: '09', name: 'Finishes' });
    expect(splitTaskTitle('Site cleanup')).toEqual({ code: null, name: 'Site cleanup' });
    expect(splitTaskTitle('Phase A')).toEqual({ code: null, name: 'Phase A' });
  });

  it('maps tasks with parent and project; completed tasks are inactive', () => {
    const c = m.toAgave({ id: '703', title: '03-300 Cast-in-Place Concrete', project: '301', parent: '701', status: 'Completed', ...times }, ctx());
    expect(c).toMatchObject({
      code: '03-300', name: 'Cast-in-Place Concrete', status: 'Inactive',
      parent_id: toAgaveId('acct1', 'cost_code', '701'), project_id: toAgaveId('acct1', 'project', '301'),
    });
  });
});

describe('segmentCostTypeMapper', () => {
  it('maps flat values', () => {
    const t = segmentCostTypeMapper('cseg_cost_type').toAgave({ id: '601', name: 'L', description: 'Labor', parent: null, isinactive: 'F', ...times }, ctx());
    expect(t).toMatchObject({ id: toAgaveId('acct1', 'cost_type', '601'), code: 'L', name: 'Labor', status: 'Active' });
    expect(t).not.toHaveProperty('parent_id');
  });
});
