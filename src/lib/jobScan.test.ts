import { describe, expect, it, vi } from 'vitest';

// Fake jobs table: number 123 → j1 (on the truck), 999 → jx (someone else's), system S1 on j1 and j2.
const rows = [
  { id: 'j1', number: 123, system_id: 's1' },
  { id: 'j2', number: 124, system_id: 's1' },
  { id: 'jx', number: 999, system_id: null },
];
vi.mock('./supabase', () => ({
  supabase: {
    from: () => {
      let r = rows;
      const q = {
        select: () => q,
        eq: (col: 'number' | 'system_id', v: unknown) => { r = r.filter((x) => x[col] === v); return q; },
        in: (_c: string, ids: string[]) => { r = r.filter((x) => ids.includes(x.id)); return Promise.resolve({ data: r }); },
        maybeSingle: () => Promise.resolve({ data: r[0] ?? null }),
      };
      return q;
    },
  },
  must: (x: unknown) => x,
}));

const { matchJobLabel } = await import('./jobScan');
const truck = [{ job_id: 'j1', job_ref: 'O-0001 job 1' }, { job_id: 'j2', job_ref: 'O-0002 job 1' }];
const systems = [{ id: 's1', code: 'S1' }];

describe('matchJobLabel', () => {
  it('finds a job by its JOB code', async () => {
    expect(await matchJobLabel('JOB-000123', truck, systems)).toEqual({ kind: 'job', job: truck[0], also: 0 });
    expect(await matchJobLabel(' job000123 ', truck, systems)).toMatchObject({ kind: 'job', job: truck[0] });
  });
  it('says when the job is not on this truck', async () => {
    expect(await matchJobLabel('JOB-000999', truck, systems)).toEqual({ kind: 'not-on-truck', label: 'JOB-000999' });
  });
  it('maps a system code to the soonest open job on the truck that uses it', async () => {
    expect(await matchJobLabel('s1', truck, systems)).toEqual({ kind: 'job', job: truck[0], also: 1 });
  });
  it('leaves item codes and unknown codes alone', async () => {
    expect(await matchJobLabel('VAL-WS1', truck, systems)).toEqual({ kind: 'none' });
    expect(await matchJobLabel('S1', [], systems)).toEqual({ kind: 'none' });
  });
});
