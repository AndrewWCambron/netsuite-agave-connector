import { describe, expect, it } from 'vitest';
import { createIdContext, toAgaveId } from '../../../src/agave/ids.js';
import { Project } from '../../../src/agave/schemas/project.js';
import { projectMapper } from '../../../src/mappers/project.js';
import type { AccountSettings, MapContext } from '../../../src/mappers/types.js';
import type { NsJobRow } from '../../../src/netsuite/types.js';
import { memoryIdMapStore } from '../../../src/store/id-map.js';

const settings = { timeZone: 'America/Los_Angeles', subsidiaryId: null } as AccountSettings;
const ctx = (): MapContext => ({ ids: createIdContext('acct1', memoryIdMapStore()), settings, includeSourceData: false });

const job: NsJobRow = {
  id: '301', entityid: 'P-301', companyname: 'Riverside Elementary Addition', entitystatus: 'In Progress', jobtype: 'Commercial',
  startdate: '2026-01-11', projectedenddate: '2026-10-28', enddate: null, parent: '201', isinactive: 'F',
  datecreated: '2026-01-11 08:00:00', lastmodifieddate: '2026-02-01 12:00:00',
  addr1: '1 School Rd', addr2: null, city: 'Eugene', state: 'OR', zip: '97401', country: 'US',
};

describe('projectMapper.toAgave', () => {
  it('maps a project with its customer', () => {
    const p = projectMapper.toAgave(job, ctx());
    expect(p).toMatchObject({
      id: toAgaveId('acct1', 'project', '301'), source_id: '301', name: 'Riverside Elementary Addition', number: 'P-301',
      status: 'In Progress', type: 'Commercial', start_date: '2026-01-11', completion_date: '2026-10-28', amount: null,
      customer_id: toAgaveId('acct1', 'customer', '201'), source_update_time: '2026-02-01T20:00:00Z',
    });
    expect(Project.parse(p)).toEqual(p);
  });

  it('marks inactive projects Inactive and falls back to the end date', () => {
    const p = projectMapper.toAgave({ ...job, isinactive: 'T', entitystatus: 'Closed', projectedenddate: null, enddate: '2026-04-06' }, ctx());
    expect(p.status).toBe('Inactive');
    expect(p.completion_date).toBe('2026-04-06');
  });

  it('handles projects without customer, dates or address', () => {
    const p = projectMapper.toAgave({ ...job, parent: null, startdate: null, projectedenddate: null, addr1: null, city: null, state: null, zip: null, country: null }, ctx());
    expect(p).toMatchObject({ customer_id: null, start_date: null, completion_date: null, address: null });
  });

  it('filters status and type on display text', () => {
    const q = projectMapper.listQuery([], [], settings).build();
    expect(q).toContain('BUILTIN.DF(j.entitystatus) AS entitystatus');
    expect(projectMapper.filterFields.status?.column).toMatchObject({ text: 'BUILTIN.DF(j.entitystatus)' });
  });
});
