// Scan a 4×6 job label → check off the parts → submit. Checked parts come out of warehouse stock
// in one job ticket and the job closes. No truck assignment: whoever scans the label pulls the job.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ErrorMsg, Stepper } from '../../components/ui';
import Scanner from '../../components/Scanner';
import { ItemThumb } from '../../components/TechPicker';
import { parseJobCode, jobCode } from '../../lib/build';

interface JobParts {
  job_id: string; job_ref: string; customer_name: string | null; address: string | null; install_date: string | null;
  tech_name: string | null; order_status: string; closed_at: string | null;
  lines: { item_id: string; qty: number; build: boolean }[];
}
interface Row { item_id: string; qty: number; build: boolean; on: boolean }

export default function ScanJob() {
  const { techOnly, itemById, refresh, locName, warehouse } = useData();
  const [params, setParams] = useSearchParams();
  const num = parseJobCode(params.get('job') ?? '');
  const [scan, setScan] = useState(num == null);
  const [job, setJob] = useState<JobParts | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ pcs: number; installed: boolean } | null>(null);
  const back = techOnly ? '/' : '/truck';

  useEffect(() => {
    if (num == null) return;
    setJob(null); setRows([]); setError(null); setDone(null);
    supabase.rpc('job_parts', { p_number: num }).then(({ data, error: e }) => {
      if (e) { setError(e.message); return; }
      const j = data as JobParts;
      setJob(j);
      setRows(j.lines.map((l) => ({ item_id: l.item_id, qty: Number(l.qty), build: l.build, on: false })).filter((r) => itemById(r.item_id)));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [num]);

  const onScan = (code: string) => {
    const n = parseJobCode(code);
    setScan(false);
    if (n == null) { setError(`${code} isn't a job label. Scan the big barcode on the 4×6 job label.`); return; }
    setParams({ job: jobCode(n) });
  };

  const checked = rows.filter((r) => r.on && r.qty > 0);
  const pcs = checked.reduce((t, r) => t + r.qty, 0);
  const closed = !!job?.closed_at || job?.order_status === 'installed';
  const cancelled = job?.order_status === 'cancelled';

  async function submit() {
    if (!job) return;
    setBusy(true); setError(null);
    try {
      const res = must(await supabase.rpc('pull_job', { p_job: job.job_id, p_lines: checked.map((r) => ({ item_id: r.item_id, qty: r.qty })) })) as { order_installed: boolean };
      setDone({ pcs, installed: res.order_installed });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (done && job) {
    return (
      <div className="tech">
        <div className="tech-head"><div style={{ fontSize: 24, fontWeight: 700 }}>Submitted</div></div>
        <div className="tech-body" style={{ gap: 12 }}>
          <div className="ok-msg">{done.pcs} {done.pcs === 1 ? 'part' : 'parts'} removed from {locName(warehouse?.id ?? null)} for {job.job_ref}.{done.installed ? ' The order is marked installed.' : ''}</div>
          <button className="btn primary block" onClick={() => { setDone(null); setJob(null); setParams({}); setScan(true); }}>Scan another job</button>
          <Link className="btn dark block" to={back}>Done</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="tech">
      <div className="tech-head">
        <Link to={back} style={{ color: 'var(--on-dark-2)', fontSize: 14 }}>← Back</Link>
        <div style={{ fontSize: 24, fontWeight: 700 }}>{job ? job.job_ref : 'Scan job label'}</div>
        <div className="sub">{job ? [job.customer_name, job.address, job.tech_name && `Tech: ${job.tech_name}`].filter(Boolean).join(' · ') : 'Scan the 4×6 job label to see its parts'}</div>
      </div>
      <div className="tech-body" style={{ gap: 12 }}>
        <button className="btn block" onClick={() => setScan(true)}>{job ? 'Scan a different job' : 'Scan job label'}</button>
        <ErrorMsg error={error} />
        {job && closed && <div className="note small">{job.job_ref} was already pulled. Nothing to submit.</div>}
        {job && cancelled && <div className="note small">This order was cancelled.</div>}
        {job && !closed && !cancelled && (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="picked-head">Parts · check what you take</div>
              <button className="btn" onClick={() => setRows(rows.map((r) => ({ ...r, on: !rows.every((x) => x.on) })))}>
                {rows.every((r) => r.on) ? 'Uncheck all' : 'Check all'}
              </button>
            </div>
            {rows.length === 0 && <div className="muted small">This job has no parts listed.</div>}
            {rows.map((r, idx) => {
              const it = itemById(r.item_id)!;
              return (
                <div key={r.item_id} className="card" style={{ padding: 12, opacity: r.on ? 1 : 0.75 }}>
                  <div className="row" style={{ flexWrap: 'nowrap', gap: 10 }}>
                    <input type="checkbox" aria-label={`Take ${it.name}`} style={{ width: 26, height: 26 }} checked={r.on}
                      onChange={(e) => setRows(rows.map((x, i) => (i === idx ? { ...x, on: e.target.checked } : x)))} />
                    <ItemThumb item={it} size={40} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{it.name}</div>
                      <div className="small muted">{r.build ? 'Build part · ' : ''}{it.sku}</div>
                    </div>
                    <Stepper value={r.qty} onChange={(v) => setRows(rows.map((x, i) => (i === idx ? { ...x, qty: v, on: v > 0 ? x.on : false } : x)))} />
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
      {job && !closed && !cancelled && (
        <div className="tech-foot">
          <button className="btn primary block" disabled={busy || pcs === 0} onClick={submit}>
            {pcs === 0 ? 'Check the parts you take' : busy ? 'Submitting…' : `Submit ticket · remove ${pcs} ${pcs === 1 ? 'part' : 'parts'}`}
          </button>
        </div>
      )}
      {scan && <Scanner title="Scan the 4×6 job label" onCapture={onScan} onClose={() => setScan(false)} />}
    </div>
  );
}
