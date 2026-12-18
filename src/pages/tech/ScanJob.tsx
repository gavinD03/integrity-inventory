// Scan a 4×6 job label. First scan = LOAD: check the parts, submit, they move Warehouse → truck.
// Next scan (or pick it from Close a job's open jobs) = CLOSE: check what was used, submit, they come
// off that truck and the job closes. Unchecked parts stay on the truck. No truck assignment needed.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ErrorMsg, Stepper } from '../../components/ui';
import Scanner from '../../components/Scanner';
import { ItemThumb } from '../../components/TechPicker';
import { parseJobCode, jobCode } from '../../lib/build';
import { num as fmtNum } from '../../lib/format';

interface JobParts {
  job_id: string; job_ref: string; customer_name: string | null; address: string | null; install_date: string | null;
  tech_name: string | null; order_status: string; closed_at: string | null;
  loaded_at: string | null; loaded_truck_id: string | null; loaded_truck: string | null; already_loaded: number;
  lines: { item_id: string; qty: number; build: boolean }[];
}
interface Row { item_id: string; qty: number; build: boolean; on: boolean }

export default function ScanJob() {
  const { me, techOnly, trucks, itemById, refresh } = useData();
  const [params, setParams] = useSearchParams();
  const num = parseJobCode(params.get('job') ?? '');
  const [scan, setScan] = useState(num == null);
  const [job, setJob] = useState<JobParts | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ pcs: number; text: string } | null>(null);
  // Load goes on the scanner's own truck; managers and shop users without one pick it.
  const [pickTruck, setPickTruck] = useState<string>(() => { try { return localStorage.getItem('scanjob.truck') ?? ''; } catch { return ''; } });
  const loadTruck = me.truck_id ?? (pickTruck || null);
  const back = techOnly ? '/' : '/truck';

  useEffect(() => {
    if (num == null) return;
    setJob(null); setRows([]); setError(null); setDone(null);
    supabase.rpc('job_parts', { p_number: num }).then(({ data, error: e }) => {
      if (e) { setError(e.message); return; }
      const j = data as JobParts;
      setJob(j);
      setRows(j.lines.map((l) => ({ item_id: l.item_id, qty: Number(l.qty), build: l.build, on: !!j.loaded_at })).filter((r) => itemById(r.item_id)));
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
  const closed = !!job?.closed_at;
  const loaded = !!job?.loaded_at;
  const cancelled = job?.order_status === 'cancelled';

  async function submit() {
    if (!job) return;
    setBusy(true); setError(null);
    const lines = checked.map((r) => ({ item_id: r.item_id, qty: r.qty }));
    try {
      if (!loaded) {
        if (!loadTruck) throw new Error('Pick the truck these parts are going on');
        const res = must(await supabase.rpc('pull_job', { p_job: job.job_id, p_lines: lines, p_truck: loadTruck })) as { truck: string };
        setDone({ pcs, text: `${pcs} ${pcs === 1 ? 'part' : 'parts'} loaded onto ${res.truck} for ${job.job_ref}. Scan the label again (or pick it in Close a job) when the job is done.` });
      } else {
        const res = must(await supabase.rpc('close_pulled_job', { p_job: job.job_id, p_lines: lines })) as { order_installed: boolean };
        setDone({ pcs, text: `${job.job_ref} closed. ${pcs} ${pcs === 1 ? 'part' : 'parts'} used off ${job.loaded_truck ?? 'the truck'}${rows.some((r) => !r.on) ? '; the rest stay on the truck' : ''}.${res.order_installed ? ' The order is marked installed.' : ''}` });
      }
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
          <div className="ok-msg">{done.text}</div>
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
        <div style={{ fontSize: 24, fontWeight: 700 }}>{job ? `${loaded && !closed ? 'Close' : closed ? '' : 'Load'} ${job.job_ref}`.trim() : 'Scan job label'}</div>
        <div className="sub">{job ? [job.customer_name, job.address, job.tech_name && `Tech: ${job.tech_name}`].filter(Boolean).join(' · ') : 'Scan the 4×6 job label to see its parts'}</div>
      </div>
      <div className="tech-body" style={{ gap: 12 }}>
        <button className="btn block" onClick={() => setScan(true)}>{job ? 'Scan a different job' : 'Scan job label'}</button>
        <ErrorMsg error={error} />
        {job && closed && <div className="note small">{job.job_ref} is already closed. Nothing to submit.</div>}
        {job && !closed && !cancelled && (
          <div className={loaded ? 'note small' : 'muted small'}>
            {loaded ? <>Loaded on <b>{job.loaded_truck}</b>. Check what you <b>used</b> and submit to close the job; anything unchecked stays on the truck.</>
              : <>Step 1 of 2 · <b>Load</b>: check the parts going on the truck.{Number(job.already_loaded) > 0 ? ` ${fmtNum(Number(job.already_loaded))} pieces were already loaded for this job earlier, so they're not listed again.` : ''}</>}
          </div>
        )}
        {job && !closed && !cancelled && !loaded && !me.truck_id && (
          <label className="row" style={{ gap: 8 }}>
            <span className="small muted">Truck</span>
            <select value={pickTruck} onChange={(e) => { setPickTruck(e.target.value); try { localStorage.setItem('scanjob.truck', e.target.value); } catch { /* storage off */ } }}>
              <option value="">Pick a truck…</option>
              {trucks.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        {job && cancelled && <div className="note small">This order was cancelled.</div>}
        {job && !closed && !cancelled && (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="picked-head">{loaded ? 'Parts · check what you used' : 'Parts · check what goes on the truck'}</div>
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
          <button className="btn primary block" disabled={busy || (!loaded && ((pcs === 0 && !(Number(job.already_loaded) > 0)) || !loadTruck))} onClick={submit}>
            {busy ? 'Submitting…'
              : loaded ? (pcs === 0 ? `Close ${job.job_ref} · no parts used` : `Close ${job.job_ref} · ${pcs} used off ${job.loaded_truck}`)
              : pcs === 0 ? (Number(job.already_loaded) > 0 ? `Mark ${job.job_ref} loaded` : 'Check the parts to load') : `Load ${pcs} ${pcs === 1 ? 'part' : 'parts'} onto ${trucks.find((t) => t.id === loadTruck)?.name ?? 'the truck'}`}
          </button>
        </div>
      )}
      {scan && <Scanner title="Scan the 4×6 job label" onCapture={onScan} onClose={() => setScan(false)} />}
    </div>
  );
}
