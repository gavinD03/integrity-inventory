import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ticketCode } from '../../lib/format';
import { ErrorMsg, Stepper } from '../../components/ui';
import TechPicker, { ItemThumb } from '../../components/TechPicker';
import type { Item } from '../../lib/types';
import type { TruckJob } from './TechHome';
import { useBuildBook } from '../../lib/build';
import { matchJobLabel, takeJobByLabel } from '../../lib/jobScan';

interface Line { item_id: string; qty: number; serial: string }

export default function CloseJob() {
  const { me, isManager, techOnly, items, kits, trucks, qty, itemById, refresh, locName } = useData();
  const [params] = useSearchParams();
  const truckId = isManager ? params.get('truck') ?? trucks[0]?.id ?? null : me.truck_id;
  const [jobRef, setJobRef] = useState('');
  const [kitId, setKitId] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [jobs, setJobs] = useState<TruckJob[]>([]);
  const [job, setJob] = useState<TruckJob | null>(null);
  const [installed, setInstalled] = useState(false);
  const wantJob = params.get('job');
  const book = useBuildBook();
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [verified, setVerified] = useState<Set<number>>(new Set());

  async function fetchJobs(): Promise<TruckJob[]> {
    if (!truckId) return [];
    const { data } = await supabase.rpc('truck_jobs', { p_truck: truckId });
    const list = ((data ?? []) as TruckJob[]).map((j) => ({ ...j, lines: (j.lines ?? []).map((l) => ({ ...l, planned: Number(l.planned), loaded: Number(l.loaded) })) }));
    setJobs(list);
    return list;
  }

  // Scanning the 4×6 job label opens that job with every part attached to it.
  async function onJobLabel(code: string) {
    const m = await matchJobLabel(code, jobs, book.systems);
    if (m.kind === 'not-on-truck') {
      const r = await takeJobByLabel(m.label, truckId);
      if (!r.ok) { setScanNote(r.note); return true; }
      const list = await fetchJobs();
      const j = list.find((x) => x.job_id === r.jobId);
      if (j) pickJob(j);
      setScanNote(r.note);
      return true;
    }
    if (m.kind !== 'job') return false;
    pickJob(m.job);
    setScanNote(m.also ? `Opened ${m.job.job_ref}, the next install. ${m.also} more ${m.also === 1 ? 'job uses' : 'jobs use'} this system: tap a different job above if it's not this one.` : null);
    return true;
  }

  // Assigned jobs on this truck; opening one fills in every part attached to it.
  useEffect(() => {
    if (!truckId) return;
    fetchJobs().then((list) => {
      const pre = wantJob ? list.find((j) => j.job_id === wantJob) : undefined;
      if (pre) pickJob(pre);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truckId, wantJob]);

  function pickJob(j: TruckJob | null) {
    setJob(j); setKitId(null); setVerified(new Set());
    if (!j) { setLines([]); setJobRef(''); return; }
    setJobRef(`${j.job_ref}${j.customer_name ? ` · ${j.customer_name}` : ''}`);
    // Start from what was loaded for the job, or what the job calls for if nothing was tagged to it.
    setLines(j.lines.map((l) => ({ item_id: l.item_id, qty: l.loaded > 0 ? l.loaded : l.planned, serial: '' })).filter((l) => itemById(l.item_id)));
  }

  const usable = items; // every part, fittings included, in individual pieces

  function applyKit(id: string) {
    setKitId(id);
    const kit = kits.find((k) => k.id === id);
    if (!kit) return;
    setLines(kit.kit_items.map((k) => ({ item_id: k.item_id, qty: Number(k.qty), serial: '' })));
  }

  // The quantity comes from the pop-up (individual pieces, never boxes).
  function addQty(it: Item, n: number) {
    const before = lines.find((l) => l.item_id === it.id)?.qty ?? 0;
    setLines((ls) => (ls.some((l) => l.item_id === it.id)
      ? ls.map((l) => (l.item_id === it.id ? { ...l, qty: l.qty + n } : l))
      : [...ls, { item_id: it.id, qty: n, serial: '' }]));
    return `${it.sku ?? it.name}: ${before + n} used${it.serial_tracked ? ' · enter its serial' : ''}`;
  }

  const active = lines.filter((l) => l.qty > 0);
  const missingSerial = active.some((l) => itemById(l.item_id)?.serial_tracked && !l.serial.trim());
  const total = active.reduce((t, l) => t + l.qty, 0);

  async function submit() {
    if (!truckId) return;
    setBusy(true); setError(null);
    try {
      if (job) {
        const res = must(await supabase.rpc('close_job', {
          p_job: job.job_id, p_lines: active.map((l) => ({ item_id: l.item_id, qty: l.qty, serial: l.serial })), p_note: null,
        })) as { ticket: { number: number } | null; order_installed: boolean };
        setInstalled(res.order_installed);
        setDone(res.ticket ? ticketCode({ type: 'job', number: res.ticket.number }) : `${job.job_ref} closed`);
        await refresh();
        return;
      }
      const res = must(await supabase.rpc('submit_ticket', {
        p_type: 'job', p_from: truckId, p_to: null, p_job_ref: jobRef,
        p_lines: active.map((l) => ({ item_id: l.item_id, qty: l.qty, serial: l.serial })),
      })) as { number: number };
      setDone(ticketCode({ type: 'job', number: res.number }));
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const back = techOnly ? '/' : '/truck';

  if (done) {
    return (
      <div className="tech">
        <div className="tech-head"><div style={{ fontSize: 24, fontWeight: 700 }}>Job closed</div></div>
        <div className="tech-body" style={{ gap: 12 }}>
          <div className="mono" style={{ fontSize: 20, color: 'var(--accent)' }}>{done}</div>
          <div className="ok-msg">{total} {total === 1 ? 'part' : 'parts'} deducted from {locName(truckId)}. Serial numbers are linked to this job.{job ? ` ${job.job_ref} is closed.` : ''}{installed ? ' Every job on the order is closed, so the order is marked installed.' : ''}</div>
          <Link className="btn dark block" to={back}>Back to my truck</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="tech">
      <div className="tech-head">
        <Link to={back} style={{ color: 'var(--on-dark-2)', fontSize: 14 }}>← My truck</Link>
        <div style={{ fontSize: 24, fontWeight: 700 }}>Confirm parts used</div>
        <div className="sub">{locName(truckId)} · parts come off your truck</div>
      </div>
      <div className="tech-body" style={{ gap: 12 }}>
        {jobs.length > 0 && (
          <div className="field">
            <div className="lbl">Close an assigned job</div>
            <div className="chips">
              {jobs.map((j) => (
                <button key={j.job_id} className="chip" aria-pressed={job?.job_id === j.job_id} onClick={() => pickJob(job?.job_id === j.job_id ? null : j)}>
                  {j.customer_name || j.job_ref} <span className="mono small">{j.job_ref}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {job ? (
          <div className="note small">
            <div><b>{job.customer_name || 'Customer'}</b> · {job.job_ref}{job.address ? ` · ${job.address}` : ''}</div>
            <div>Every part attached to this job is filled in below. Lower anything you didn’t use (it stays on your truck) and add anything extra.</div>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="job">Job # or customer</label>
            <input id="job" value={jobRef} onChange={(e) => setJobRef(e.target.value)} placeholder="e.g. 1042 – Smith" />
          </div>
        )}

        {!job && kits.length > 0 && (
          <div className="field">
            <div className="lbl">Start from a kit</div>
            <div className="chips">
              {kits.map((k) => (
                <button key={k.id} className="chip" aria-pressed={kitId === k.id} onClick={() => applyKit(k.id)}>{k.name}</button>
              ))}
            </div>
          </div>
        )}

        <TechPicker
          items={usable}
          onAdd={addQty}
          scanTitle="Scan parts used or the job label"
          browse={usable.filter((i) => qty(i.id, truckId) > 0)}
          browseLabel="On your truck"
          note={(i) => `${qty(i.id, truckId)} on truck`}
          onOtherCode={onJobLabel}
        />
        {scanNote && <div className="note small">{scanNote}</div>}
        {!!job?.verify?.length && (
          <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontWeight: 600 }}>Verify · checklist only, no stock moves</div>
            {job.verify.map((v, i) => {
              const it = v.item_id ? itemById(v.item_id) : undefined;
              const on = verified.has(i);
              return (
                <label key={i} className="check" style={{ opacity: on ? 0.6 : 1 }}>
                  <input type="checkbox" checked={on} onChange={(e) => setVerified((s) => { const n = new Set(s); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
                  <span style={{ textDecoration: on ? 'line-through' : undefined }}>{v.page} · {it ? `${it.name}${v.qty > 1 ? ` ×${v.qty}` : ''}` : v.label}</span>
                </label>
              );
            })}
          </div>
        )}
        <div className="picked-head">Used on this job{lines.length ? ` · ${lines.length}` : ''}</div>
        {lines.length === 0 && <div className="muted small">Tap a part above (or scan it), set how many, and it shows up here.</div>}
        {lines.map((l, idx) => {
          const it = itemById(l.item_id);
          if (!it) return null;
          return (
            <div key={l.item_id} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <ItemThumb item={it} size={40} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{it.name}</div>
                  <div className="small muted">{(job?.lines.find((x) => x.item_id === it.id)?.build ?? 0) > 0 ? 'Build part · ' : ''}On truck: {qty(it.id, truckId)}{it.strategy === 'job' ? ' · bought for this job' : ''}</div>
                </div>
                <Stepper value={l.qty} onChange={(v) => setLines(lines.map((x, i) => (i === idx ? { ...x, qty: v } : x)))} />
              </div>
              {it.serial_tracked && l.qty > 0 && (
                <div className="field">
                  <label htmlFor={`sn-${l.item_id}`}>Serial number{l.qty > 1 ? 's (comma-separated)' : ''} · required</label>
                  <input id={`sn-${l.item_id}`} className="mono" autoComplete="off" value={l.serial} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, serial: e.target.value } : x)))} />
                </div>
              )}
            </div>
          );
        })}

      </div>
      <div className="tech-foot">
        <ErrorMsg error={error} />
        <button className="btn primary block" disabled={busy || (total === 0 && !job) || missingSerial} onClick={submit}>
          {missingSerial ? 'Enter serial numbers to complete' : total === 0 ? (job ? (busy ? 'Closing…' : `Close ${job.job_ref} · no parts used`) : 'Add parts used') : busy ? 'Submitting…' : job ? `Close ${job.job_ref} · deduct ${total} ${total === 1 ? 'part' : 'parts'}` : `Complete job · deduct ${total} ${total === 1 ? 'part' : 'parts'}`}
        </button>
      </div>
    </div>
  );
}
