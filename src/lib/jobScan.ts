// Match a scanned 4×6 job label to one of the open jobs on a truck.
// The label's big barcode is either the job's own code (JOB-000123) or, for a job built from
// a standard system, the system's code (S1), which is the same on every order that uses it.
import { supabase } from './supabase';
import { parseJobCode } from './build';

export type JobMatch<J> =
  | { kind: 'job'; job: J; also: number } // also = other open jobs on this truck that share the same system code
  | { kind: 'not-on-truck'; label: string }
  | { kind: 'none' };

export async function matchJobLabel<J extends { job_id: string }>(
  raw: string,
  truckJobs: J[],
  systems: { id: string; code: string }[],
): Promise<JobMatch<J>> {
  const code = raw.trim().toUpperCase();
  const n = parseJobCode(code);
  if (n != null) {
    const { data } = await supabase.from('jobs').select('id').eq('number', n).maybeSingle();
    const job = data ? truckJobs.find((j) => j.job_id === (data as { id: string }).id) : undefined;
    return job ? { kind: 'job', job, also: 0 } : { kind: 'not-on-truck', label: code };
  }
  const sys = systems.find((s) => s.code.toUpperCase() === code);
  if (!sys || truckJobs.length === 0) return { kind: 'none' };
  const { data } = await supabase.from('jobs').select('id').eq('system_id', sys.id).in('id', truckJobs.map((j) => j.job_id));
  const ids = new Set(((data ?? []) as { id: string }[]).map((r) => r.id));
  // truckJobs is already sorted soonest install first, so the first match is the next one to go out.
  const matches = truckJobs.filter((j) => ids.has(j.job_id));
  return matches.length ? { kind: 'job', job: matches[0], also: matches.length - 1 } : { kind: 'none' };
}
