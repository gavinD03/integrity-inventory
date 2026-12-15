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

/** Why a scanned job label isn't an open job on this truck, in plain words for the tech. */
export async function whyNotOnTruck(label: string): Promise<string> {
  const n = parseJobCode(label);
  if (n == null) return `${label} isn't an open job on this truck.`;
  const { data } = await supabase.from('jobs')
    .select('seq, closed_at, order:orders(number, status, tech_id, customer_name)')
    .eq('number', n).maybeSingle();
  const j = data as { seq: number; closed_at: string | null; order: { number: number; status: string; tech_id: string | null; customer_name: string | null } | null } | null;
  if (!j || !j.order) return `${label} isn't assigned to this truck. Ask the office to assign the order to this truck's tech.`;
  const ref = `O-${String(j.order.number).padStart(4, '0')} job ${j.seq}${j.order.customer_name ? ` (${j.order.customer_name})` : ''}`;
  if (j.closed_at) return `${label} is ${ref}, and it's already closed.`;
  if (j.order.status === 'installed') return `${label} is ${ref}. That order is already marked installed.`;
  if (j.order.status === 'cancelled') return `${label} is ${ref}. That order was cancelled.`;
  if (!j.order.tech_id) return `${label} is ${ref}, but no tech is assigned to the order. Assign one on the order, then scan again.`;
  return `${label} is ${ref}, assigned to a different tech's truck.`;
}

export type TakeResult = { ok: true; jobId: string; note: string | null } | { ok: false; note: string };

/**
 * Any tech can take a job by scanning its label: the order moves to this truck's tech.
 * The server refuses closed/installed/cancelled jobs and jobs whose parts are already on another truck.
 */
export async function takeJobByLabel(label: string, truckId?: string | null): Promise<TakeResult> {
  const n = parseJobCode(label);
  if (n == null) return { ok: false, note: `${label} isn't a job label.` };
  const { data, error } = await supabase.rpc('take_job', { p_number: n, p_truck: truckId ?? null });
  if (error) return { ok: false, note: error.message };
  const r = data as { taken: boolean; job_id: string; job_ref: string; from: string | null; to: string };
  return { ok: true, jobId: r.job_id, note: r.taken ? `Moved ${r.job_ref} from ${r.from ?? 'unassigned'} to ${r.to}.` : null };
}
