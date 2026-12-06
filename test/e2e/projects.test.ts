import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Project } from '../../src/agave/schemas/project.js';
import { startStack, type ErrorResponse, type Stack } from './setup.js';

let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

describe('GET /projects', () => {
  it('lists the six seeded projects', async () => {
    const { status, body } = await stack.json<Project[]>('/projects');
    expect(status).toBe(200);
    expect(body.map((p) => p.source_id)).toEqual(['301', '302', '303', '304', '305', '306']);
    for (const p of body) expect(Project.safeParse(p).success).toBe(true);
  });

  it('maps status, dates and the customer', async () => {
    const { body } = await stack.json<Project[]>('/projects');
    const byId = new Map(body.map((p) => [p.source_id, p]));
    expect(byId.get('301')).toMatchObject({
      name: 'Riverside Elementary Addition', number: 'P-301', status: 'In Progress', type: 'Commercial',
      start_date: '2026-01-11', completion_date: '2026-10-28', amount: null, customer_id: stack.agaveId('customer', '201'),
    });
    expect(byId.get('302')?.status).toBe('Inactive');
    expect(byId.get('305')?.completion_date).toBeNull();
  });

  it('filters by status, by date and by customer Agave ID', async () => {
    const byStatus = await stack.json<Project[]>('/projects', { body: { filters: [{ field: 'status', operator: '=', value: 'In Progress' }] } });
    expect(byStatus.body.map((p) => p.source_id)).toEqual(['301', '303', '304', '306']);

    const byDate = await stack.json<Project[]>('/projects', { body: { filters: [{ field: 'start_date', operator: '>=', value: '2026-02-20' }] } });
    expect(byDate.body.map((p) => p.source_id)).toEqual(['305', '306']);

    const byCustomer = await stack.json<Project[]>('/projects', { body: { filters: [{ field: 'customer_id', operator: '=', value: stack.agaveId('customer', '203') }] } });
    expect(byCustomer.body.map((p) => p.source_id)).toEqual(['304', '305']);

    const bySourceCustomer = await stack.json<Project[]>('/projects?customer_id=source_id:201');
    expect(bySourceCustomer.body.map((p) => p.source_id)).toEqual(['301', '302']);
  });

  it('rejects unknown filter fields', async () => {
    const res = await stack.json<ErrorResponse>('/projects', { body: { filters: [{ field: 'budget', operator: '>', value: 1 }] } });
    expect(res.status).toBe(400);
  });
});

describe('GET /projects/:id', () => {
  it('shows a project by Agave ID and by source_id', async () => {
    await stack.call('/projects');
    const id = stack.agaveId('project', '303');
    const byAgave = await stack.json<Project>(`/projects/${id}`);
    const bySource = await stack.json<Project>('/projects/source_id:303');
    expect(byAgave.status).toBe(200);
    expect(byAgave.body).toEqual(bySource.body);
    expect(byAgave.body.name).toBe('Northwind Clinic Tenant Improvement');
  });

  it('returns 404 for a vendor ID used as a project ID', async () => {
    expect((await stack.call('/projects/source_id:99999')).status).toBe(404);
  });
});
