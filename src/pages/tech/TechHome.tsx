import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ticketCode, when, TYPE_LABEL } from '../../lib/format';
import type { Audit, Item, Ticket } from '../../lib/types';
import { ErrorMsg, Sheet, Stepper } from '../../components/ui';
import ChangePassword from '../../components/ChangePassword';
import Scanner from '../../components/Scanner';
import TechPicker, { ItemThumb } from '../../components/TechPicker';
import { ICONS, TRAINING_LIVE } from '../../lib/apps';
import { jobTypeLabel, systemPullParts, useBuildBook } from '../../lib/build';
import type { JobType } from '../../lib/types';
import { matchJobLabel, takeJobByLabel } from '../../lib/jobScan';

export type TruckJob = {
  job_id: string; job_ref: string; order_id: string; order_number: number; customer_name: string | null; address: string | null;
  install_date: string | null; order_status: string; seq: number; job_type: string | null; tech_name: string | null; built: boolean;
  /** planned = install parts + build parts still to move with the tech; build = how much of planned is build material. */
  lines: { item_id: string; planned: number; loaded: number; build?: number }[];
  /** Verify lines on the job's build pages: a checklist only, never moves stock. */
  verify?: { item_id: string | null; qty: number; label: string; page: string }[];
};

type SheetKind = null | 'load' | 'transfer' | 'return' | 'count' | 'done' | 'search';

export default function TechHome() {
  const d = useData();
  const { me, isManager, techOnly, items, trucks, warehouse, qty, refresh, itemById, locName } = d;
  const [pickedTruck, setPickedTruck] = useState<string | null>(me.truck_id ?? trucks[0]?.id ?? null);
  const truckId = isManager ? pickedTruck : me.truck_id;
  const truck = trucks.find((t) => t.id === truckId);

  const [sheet, setSheet] = useState<SheetKind>(null);
  const [pick, setPick] = useState<Record<string, number>>({});
  const [dest, setDest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ code: string; note: string } | null>(null);
  const [incoming, setIncoming] = useState<Ticket[]>([]);
  const [recent, setRecent] = useState<Ticket[]>([]);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [lookFor, setLookFor] = useState('');
  const [lookScan, setLookScan] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [scan, setScan] = useState(false);
  const [order, setOrder] = useState<string[]>([]); // picked items, in the order they were added
  // Load truck by system: scan a system barcode, tick parts off as you grab them. Nothing moves until the load is submitted.
  const book = useBuildBook();
  const compById = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);
  type Checklist = {
    title: string; sub: string; notes?: string | null; empty: string;
    lines: { item_id: string; qty: number; build?: boolean }[]; ticked: Set<string>;
    verify?: { key: string; text: string }[]; verified?: Set<string>;
  };
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  // Loading parts for one assigned job: the load ticket carries the job's reference.
  const [loadJob, setLoadJob] = useState<TruckJob | null>(null);
  const [jobs, setJobs] = useState<TruckJob[]>([]);
  const openSystem = (code: string) => {
    const sys = book.systems.find((x) => x.active && x.code.toUpperCase() === code.trim().toUpperCase());
    if (!sys) return false;
    setChecklist({ title: `${sys.code} checklist`, sub: `${sys.name} · ${jobTypeLabel(sys.job_type ?? 'treatment')}`, notes: sys.notes, empty: 'This system has no stock parts yet. Add them in Settings → Build book.', lines: systemPullParts(sys, compById).filter((l) => itemById(l.item_id)), ticked: new Set() });
    return true;
  };
  const nav = useNavigate();
  const [jobScan, setJobScan] = useState(false);
  const [jobScanNote, setJobScanNote] = useState<string | null>(null);
  const jobLink = (j: TruckJob) => `/job?job=${j.job_id}${isManager && truckId ? `&truck=${truckId}` : ''}`;
  const jobNeedsLoad = (j: TruckJob) => j.lines.some((l) => l.planned > Math.max(0, l.loaded));
  const alsoNote = (j: TruckJob, also: number) => (also ? `Opened ${j.job_ref}, the next install. ${also} more ${also === 1 ? 'job uses' : 'jobs use'} this system: pick it from My jobs if it's not this one.` : null);
  // Scan in the Load sheet: a job label loads that job's parts; a system barcode (not on any of this truck's jobs) opens the system checklist.
  const onLoadScan = async (code: string) => {
    const m = await matchJobLabel(code, jobs, book.systems);
    if (m.kind === 'job') { openJobLoad(m.job); setJobScanNote(alsoNote(m.job, m.also)); return true; }
    if (m.kind === 'not-on-truck') {
      const t = await takeJob(m.label);
      if (t.job) openJobLoad(t.job);
      setJobScanNote(t.note);
      return true;
    }
    return openSystem(code);
  };
  // Scan from My jobs: load what's still missing, or go straight to closing the job once everything's on the truck.
  async function onJobCard(code: string) {
    setJobScan(false); setJobScanNote(null);
    const m = await matchJobLabel(code, jobs, book.systems);
    if (m.kind === 'not-on-truck') {
      const t = await takeJob(m.label);
      if (!t.job) { setJobScanNote(t.note); return; }
      if (jobNeedsLoad(t.job)) openJobLoad(t.job); else nav(jobLink(t.job));
      setJobScanNote(t.note);
      return;
    }
    if (m.kind !== 'job') { setJobScanNote(`${code} isn't a job label.`); return; }
    if (jobNeedsLoad(m.job)) { openJobLoad(m.job); setJobScanNote(alsoNote(m.job, m.also)); }
    else nav(jobLink(m.job));
  }
  const tick = (itemId: string, n: number, on: boolean) => {
    setChecklist((c) => { if (!c) return c; const t = new Set(c.ticked); if (on) t.add(itemId); else t.delete(itemId); return { ...c, ticked: t }; });
    setPick((p) => ({ ...p, [itemId]: Math.max(0, (p[itemId] ?? 0) + (on ? n : -n)) }));
    if (on) setOrder((o) => (o.includes(itemId) ? o : [...o, itemId]));
  };

  // Everything is counted in individual pieces on the truck, fittings included.
  const tracked = useMemo(() => items.filter((i) => i.strategy !== 'job'), [items]);
  const onTruck = useMemo(
    () => tracked.filter((i) => i.truck_par > 0 || qty(i.id, truckId) !== 0),
    [tracked, qty, truckId],
  );

  const reloadJobs = async (): Promise<TruckJob[]> => {
    if (!truckId) return [];
    const tj = await supabase.rpc('truck_jobs', { p_truck: truckId });
    const list = ((tj.data ?? []) as TruckJob[]).map((j) => ({ ...j, lines: (j.lines ?? []).map((l) => ({ ...l, planned: Number(l.planned), loaded: Number(l.loaded) })) }));
    setJobs(list);
    return list;
  };
  // A job label for a job that isn't on this truck: take it (any tech can), then hand back the job.
  const takeJob = async (label: string): Promise<{ job: TruckJob | null; note: string | null }> => {
    const r = await takeJobByLabel(label, truckId);
    if (!r.ok) return { job: null, note: r.note };
    const job = (await reloadJobs()).find((j) => j.job_id === r.jobId) ?? null;
    return { job, note: job ? r.note : `${r.note ?? ''} It didn't show up on this truck yet: reopen this screen.`.trim() };
  };

  const loadExtras = useCallback(async () => {
    if (!truckId) return;
    const [inc, rec, aud] = await Promise.all([
      supabase.from('tickets').select('*, ticket_lines(*)').eq('to_location_id', truckId).eq('status', 'pending').order('created_at', { ascending: false }),
      supabase.from('tickets').select('*, ticket_lines(*)').or(`from_location_id.eq.${truckId},to_location_id.eq.${truckId}`).order('created_at', { ascending: false }).limit(8),
      supabase.from('audits').select('*').eq('status', 'open').order('started_at', { ascending: false }).limit(1),
    ]);
    setIncoming((inc.data as Ticket[]) ?? []);
    setRecent((rec.data as Ticket[]) ?? []);
    setAudit(((aud.data as Audit[]) ?? [])[0] ?? null);
    return reloadJobs();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truckId]);

  useEffect(() => { loadExtras(); }, [loadExtras]);

  const open = (k: SheetKind) => {
    setPick({}); setOrder([]); setError(null); setSheet(k);
    if (k === 'transfer') setDest(trucks.find((t) => t.id !== truckId)?.id ?? null);
  };
  const close = () => { setSheet(null); setPick({}); setOrder([]); setError(null); setChecklist(null); setLoadJob(null); setJobScanNote(null); };
  const verifyRows = (j: TruckJob) => (j.verify ?? []).map((v, i) => {
    const it = v.item_id ? itemById(v.item_id) : undefined;
    return { key: `${v.page}-${i}`, text: `${v.page} · ${it ? `${it.name}${v.qty > 1 ? ` ×${v.qty}` : ''}` : v.label}` };
  });
  const openJobLoad = (j: TruckJob) => {
    open('load');
    setLoadJob(j);
    const lines = j.lines.map((l) => ({ item_id: l.item_id, qty: Math.max(0, l.planned - l.loaded), build: (l.build ?? 0) > 0 })).filter((l) => l.qty > 0 && itemById(l.item_id));
    setChecklist({ title: `Load ${j.job_ref}`, sub: `${j.customer_name ?? 'Customer'}${j.install_date ? ` · ${new Date(j.install_date + 'T12:00').toLocaleDateString()}` : ''}`,
      notes: j.address, empty: 'Everything for this job is already loaded on your truck.', lines, ticked: new Set(),
      verify: verifyRows(j), verified: new Set() });
  };

  const fromTruck = sheet === 'transfer' || sheet === 'return';
  // Return can send back anything on the truck, including fittings loaded by the box.
  const onTruckAny = items.filter((i) => qty(i.id, truckId) > 0);
  const sourceAll: Item[] = sheet === 'transfer' ? onTruck.filter((i) => qty(i.id, truckId) > 0) : sheet === 'return' ? onTruckAny : items;
  // The quantity comes from the pop-up (individual pieces, never boxes).
  const addQty = (item: Item, n: number) => {
    if (!sourceAll.some((x) => x.id === item.id)) return `${item.name} isn't on ${fromTruck ? 'this truck' : 'the list'}`;
    const cap = fromTruck ? qty(item.id, truckId) : Infinity;
    const next = Math.min(cap, (pick[item.id] ?? 0) + n);
    setPick((p) => ({ ...p, [item.id]: Math.min(cap, (p[item.id] ?? 0) + n) }));
    setOrder((o) => (o.includes(item.id) ? o : [...o, item.id]));
    return `${item.sku ?? item.name}: ${next} added${next === cap && fromTruck ? ' (all on truck)' : ''}`;
  };
  const chosen = Object.entries(pick).filter(([, q]) => q > 0);
  const total = chosen.reduce((t, [, q]) => t + q, 0);

  async function submit() {
    if (!truckId || !warehouse) return;
    setBusy(true); setError(null);
    try {
      const isT = sheet === 'transfer';
      const isR = sheet === 'return';
      const type = isT ? 'transfer' : isR ? 'return' : 'load';
      const res = must(await supabase.rpc('submit_ticket', {
        p_type: type,
        p_from: isT || isR ? truckId : warehouse.id,
        p_to: isT ? dest : isR ? warehouse.id : truckId,
        p_lines: chosen.map(([item_id, q]) => ({ item_id, qty: q })),
        ...(type === 'load' && loadJob ? { p_job_ref: loadJob.job_ref } : {}),
      })) as { number: number };
      // Swapped/removed parts from the job's build pages go back to warehouse stock (once per job; no-op otherwise).
      if (type === 'load' && loadJob) must(await supabase.rpc('post_job_load_returns', { p_job: loadJob.job_id }));
      const code = ticketCode({ type, number: res.number });
      setDone({
        code,
        note: isT
          ? `Removed from ${truck?.name}. Waiting for ${locName(dest)} to confirm receipt.`
          : isR
            ? `Returned from ${truck?.name} to the warehouse.`
            : `Moved from the warehouse to ${truck?.name}${loadJob ? ` for ${loadJob.job_ref}` : ''}. The office can see this ticket now.`,
      });
      setSheet('done');
      setPick({});
      await Promise.all([refresh(), loadExtras()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmIncoming(t: Ticket) {
    setError(null);
    const { error } = await supabase.rpc('confirm_transfer', { p_ticket: t.id });
    if (error) setError(error.message);
    await Promise.all([refresh(), loadExtras()]);
  }

  async function saveCounts() {
    if (!audit || !truckId) return;
    setBusy(true); setError(null);
    try {
      for (const [item_id, c] of Object.entries(counts)) {
        if (c == null) continue;
        must(await supabase.rpc('save_count', { p_audit: audit.id, p_item: item_id, p_location: truckId, p_counted: c }));
      }
      setDone({ code: `Audit #${audit.number}`, note: `Truck count submitted. The warehouse manager reviews any differences.` });
      setSheet('done');
      setCounts({});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!truckId || !truck) {
    return (
      <div className="tech">
        <div className="tech-head"><div style={{ fontSize: 24, fontWeight: 700 }}>No truck assigned</div></div>
        <div className="tech-body">
          <p>Ask the warehouse manager to assign you to a truck. Then refresh this page.</p>
          <button className="btn" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </div>
    );
  }

  return (
    <div className="tech">
      <div className="tech-head">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="sub">Hi, {me.full_name}</div>
          {!techOnly
            ? <Link to="/" style={{ color: 'var(--on-dark-2)', fontSize: 14 }}>← Home</Link>
            : (
              <span className="row" style={{ gap: 14 }}>
                <button className="linkbtn" style={{ fontSize: 13 }} onClick={() => setPwOpen(true)}>Change password</button>
                <button className="linkbtn" style={{ fontSize: 13 }} onClick={() => supabase.auth.signOut()}>Sign out</button>
              </span>
            )}
        </div>
        <div style={{ fontSize: 26, fontWeight: 700 }}>{truck.name}</div>
        {isManager && (
          <div className="chips" role="group" aria-label="Truck">
            {trucks.map((t) => (
              <button key={t.id} className="chip" aria-pressed={t.id === truckId} onClick={() => setPickedTruck(t.id)} style={{ minHeight: 36 }}>{t.name}</button>
            ))}
          </div>
        )}
        <div className="sub">{onTruck.length} items tracked on this truck</div>
      </div>

      <div className="tech-body">
        <ErrorMsg error={sheet ? null : error} />

        {incoming.map((t) => (
          <div key={t.id} className="card" style={{ borderColor: '#e8c98a', background: 'var(--amber-soft)' }}>
            <div style={{ fontWeight: 600 }}>Incoming transfer from {locName(t.from_location_id)}</div>
            <div className="small" style={{ margin: '4px 0 10px' }}>
              {t.ticket_lines.map((l) => `${itemById(l.item_id)?.name ?? 'Item'} × ${Number(l.qty)}`).join(' · ')}
            </div>
            <button className="btn primary" onClick={() => confirmIncoming(t)}>Confirm received</button>
          </div>
        ))}

        {jobs.length > 0 && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 17 }}>My jobs</div>
              <button className="btn" onClick={() => { setJobScanNote(null); setJobScan(true); }}>Scan job label</button>
            </div>
            {jobScanNote && !sheet && <div className="note small">{jobScanNote}</div>}
            {jobs.map((j) => {
              const need = j.lines.reduce((t, l) => t + l.planned, 0);
              const have = j.lines.reduce((t, l) => t + Math.min(l.planned, Math.max(0, l.loaded)), 0);
              const allLoaded = need > 0 && have >= need;
              return (
                <div key={j.job_id} style={{ borderTop: '1px solid var(--line-2)', paddingTop: 10 }}>
                  <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{j.customer_name || 'Customer'} <span className="small muted mono">{j.job_ref}</span></div>
                      <div className="small muted">{[j.install_date ? new Date(j.install_date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : null, jobTypeLabel((j.job_type ?? 'treatment') as JobType), j.address].filter(Boolean).join(' · ')}</div>
                      <div className="small" style={{ marginTop: 2 }}>{need === 0 ? 'No parts to load for this job' : allLoaded ? `All ${need} parts loaded` : `${have} of ${need} parts loaded`}{j.built ? ' · system built' : ''}</div>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, marginTop: 8 }}>
                    {need > 0 && !allLoaded && <button className="btn primary" onClick={() => openJobLoad(j)}>Load parts</button>}
                    <Link className={`btn ${allLoaded || need === 0 ? 'primary' : ''}`} to={jobLink(j)}>Close job</Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {audit && (
          <div className="card">
            <div style={{ fontWeight: 600 }}>Audit #{audit.number} is open</div>
            <div className="small muted" style={{ margin: '4px 0 10px' }}>Count what's physically on your truck.</div>
            <button className="btn dark" onClick={() => { setCounts({}); open('count'); }}>Count my truck</button>
          </div>
        )}

        <div className="tech-apps">
          {([
            ['Load truck', 'truck', () => open('load')],
            ['Return to warehouse', 'upload', () => open('return')],
            ['Truck to truck', 'swap', () => open('transfer')],
            ['Close a job', 'done', null],
            ['Search inventory', 'search', () => { setLookFor(''); open('search'); }],
          ] as [string, keyof typeof ICONS, (() => void) | null][]).map(([label, icon, act]) => act
            ? <button key={label} type="button" className="hs-app" onClick={act}><span className="hs-tile tech-tile"><span className="hs-glyph">{ICONS[icon]}</span></span><span className="hs-label">{label}</span></button>
            : <Link key={label} className="hs-app" to={isManager ? `/job?truck=${truckId}` : '/job'}><span className="hs-tile tech-tile"><span className="hs-glyph">{ICONS[icon]}</span></span><span className="hs-label">{label}</span></Link>)}
          {TRAINING_LIVE && <Link className="hs-app" to="/training"><span className="hs-tile tech-tile"><span className="hs-glyph">{ICONS.play}</span></span><span className="hs-label">Field guides</span></Link>}
        </div>

        <h2 style={{ margin: '8px 2px 0', fontSize: 16 }}>On my truck</h2>
        {onTruck.length === 0 && <div className="muted" style={{ padding: 8 }}>Nothing on this truck yet. Tap Load truck.</div>}
        {onTruck.map((i) => {
          const q = qty(i.id, truckId);
          return (
            <div key={i.id} className="line-card">
              <div className="grow">
                <div className="name">{i.name}</div>
                <div className="small muted">Par {i.truck_par}</div>
              </div>
              <div className="mono" style={{ fontSize: 20 }}>{q}</div>
              {q < i.truck_par && <span className="pill warn">Low</span>}
            </div>
          );
        })}

        {recent.length > 0 && (
          <div className="card" style={{ marginTop: 8 }}>
            <h2>Recent tickets</h2>
            <div className="kv" style={{ marginTop: 10 }}>
              {recent.map((t) => (
                <div key={t.id}>
                  <span>{ticketCode(t)} · {TYPE_LABEL[t.type]}<br /><span className="small muted" style={{ fontFamily: 'inherit' }}>{when(t.created_at)}</span></span>
                  <span>{t.status === 'pending' ? 'Pending' : t.status === 'cancelled' ? 'Cancelled' : 'Done'}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>


      {jobScan && <Scanner title="Scan the 4×6 job label" onCapture={onJobCard} onClose={() => setJobScan(false)} />}

      {(sheet === 'load' || sheet === 'transfer' || sheet === 'return') && (
        <Sheet
          title={sheet === 'load' ? (loadJob ? `Load ${loadJob.job_ref}` : 'Load truck') : sheet === 'return' ? 'Return to warehouse' : 'Transfer to another truck'}
          sub={sheet === 'load' ? `Warehouse → ${truck.name}` : sheet === 'return' ? `${truck.name} → Warehouse` : `${truck.name} → ${locName(dest)}`}
          onClose={close}
          foot={
            <>
              <ErrorMsg error={error} />
              <button className="btn primary block" disabled={total === 0 || busy || (sheet === 'transfer' && !dest)} onClick={submit}>
                {total === 0 ? 'Add at least one item' : busy ? 'Submitting…' : `${sheet === 'load' ? 'Submit load ticket' : sheet === 'return' ? 'Submit return' : 'Submit transfer'} · ${total} ${total === 1 ? 'pc' : 'pcs'}`}
              </button>
            </>
          }
        >
          {sheet === 'transfer' && (
            <div className="chips" role="group" aria-label="Destination truck" style={{ padding: '6px 0 8px' }}>
              {trucks.filter((t) => t.id !== truckId).map((t) => (
                <button key={t.id} className="chip" aria-pressed={dest === t.id} onClick={() => setDest(t.id)}>To {t.name}</button>
              ))}
            </div>
          )}
          <TechPicker
            items={sourceAll}
            onAdd={addQty}
            max={fromTruck ? (i) => qty(i.id, truckId) - (pick[i.id] ?? 0) : undefined}
            scanTitle={sheet === 'load' ? 'Scan to load' : sheet === 'return' ? 'Scan to return' : 'Scan to transfer'}
            browse={fromTruck ? sourceAll : items.filter((i) => i.strategy !== 'job' && qty(i.id, warehouse?.id) > 0)}
            browseLabel={fromTruck ? 'On your truck' : 'In the warehouse'}
            note={(i) => fromTruck ? `${qty(i.id, truckId)} on truck` : `warehouse ${qty(i.id, warehouse?.id)} · truck ${qty(i.id, truckId)}`}
            onOtherCode={sheet === 'load' ? onLoadScan : undefined}
          />
          {sheet === 'load' && jobScanNote && <div className="note small">{jobScanNote}</div>}
          {sheet === 'load' && book.systems.some((x) => x.active) && (
            <div className="row" style={{ flexWrap: 'nowrap', gap: 8, padding: '4px 0 8px' }}>
              <select className="inp" aria-label="Load a whole system" value="" onChange={(e) => e.target.value && openSystem(e.target.value)}>
                <option value="">Load a system (or scan its barcode)…</option>
                {book.systems.filter((x) => x.active).map((x) => <option key={x.id} value={x.code}>{x.code} · {x.name}</option>)}
              </select>
            </div>
          )}
          <div className="picked-head">Added to this ticket{order.length ? ` · ${order.length}` : ''}</div>
          {order.length === 0 && <div className="muted small" style={{ padding: '4px 0 8px' }}>Tap an item above (or scan it), set how many, and it shows up here.</div>}
          {order.map((id) => {
            const i = itemById(id);
            if (!i) return null;
            const cap = fromTruck ? qty(i.id, truckId) : Infinity;
            return (
              <div key={i.id} className="pick-row">
                <ItemThumb item={i} size={40} />
                <div className="grow">
                  <div style={{ fontWeight: 600 }}>{i.name}</div>
                  <div className="small muted">{fromTruck ? `On your truck: ${qty(i.id, truckId)}` : `Warehouse ${qty(i.id, warehouse?.id)} · on truck ${qty(i.id, truckId)}${i.truck_par ? ` / par ${i.truck_par}` : ''}`}</div>
                </div>
                <Stepper value={pick[i.id] ?? 0} max={cap} step={1} onChange={(v) => setPick({ ...pick, [i.id]: v })} />
              </div>
            );
          })}
        </Sheet>
      )}

      {sheet === 'load' && checklist && (() => {
        const all = checklist.lines.length > 0 && checklist.lines.every((l) => checklist.ticked.has(l.item_id));
        return (
          <Sheet
            title={checklist.title}
            sub={checklist.sub}
            onClose={() => setChecklist(null)}
            foot={<button className="btn primary block" onClick={() => setChecklist(null)}>Done · {checklist.ticked.size} of {checklist.lines.length} grabbed</button>}
          >
            <p className="small muted" style={{ margin: '4px 0 8px' }}>Tick each part as you grab it. Ticked parts go on this load ticket. Nothing leaves stock until you submit the load.</p>
            {checklist.notes && <div className="note small" style={{ marginBottom: 8 }}><b>Note:</b> {checklist.notes}</div>}
            <label className="check" style={{ padding: '4px 0 8px' }}>
              <input type="checkbox" checked={all} onChange={(e) => checklist.lines.forEach((l) => { if (checklist.ticked.has(l.item_id) !== e.target.checked) tick(l.item_id, l.qty, e.target.checked); })} /> Grabbed everything
            </label>
            {checklist.lines.map((l) => {
              const i = itemById(l.item_id)!;
              const on = checklist.ticked.has(l.item_id);
              const wh = qty(l.item_id, warehouse?.id);
              return (
                <label key={l.item_id} className="pick-row" style={{ cursor: 'pointer', opacity: on ? 0.6 : 1 }}>
                  <input type="checkbox" checked={on} onChange={(e) => tick(l.item_id, l.qty, e.target.checked)} style={{ width: 26, height: 26, flex: 'none' }} aria-label={`Grabbed ${i.name}`} />
                  <ItemThumb item={i} size={40} />
                  <div className="grow">
                    <div style={{ fontWeight: 600, textDecoration: on ? 'line-through' : undefined }}>{i.name}</div>
                    <div className="small muted">{[l.build ? 'Build part' : null, i.sku, `warehouse ${wh}`].filter(Boolean).join(' · ')}{wh < l.qty ? ' · not enough in warehouse' : ''}</div>
                  </div>
                  <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>×{Number(l.qty.toFixed(2))}</div>
                </label>
              );
            })}
            {!checklist.lines.length && <div className="small muted">{checklist.empty}</div>}
            {!!checklist.verify?.length && (
              <>
                <div className="picked-head" style={{ marginTop: 10 }}>Verify · checklist only, no stock moves</div>
                {checklist.verify.map((v) => {
                  const on = !!checklist.verified?.has(v.key);
                  return (
                    <label key={v.key} className="pick-row" style={{ cursor: 'pointer', opacity: on ? 0.6 : 1 }}>
                      <input type="checkbox" checked={on} style={{ width: 26, height: 26, flex: 'none' }} aria-label={`Verified ${v.text}`}
                        onChange={(e) => setChecklist((c) => { if (!c) return c; const s = new Set(c.verified); if (e.target.checked) s.add(v.key); else s.delete(v.key); return { ...c, verified: s }; })} />
                      <div className="grow" style={{ textDecoration: on ? 'line-through' : undefined }}>{v.text}</div>
                    </label>
                  );
                })}
              </>
            )}
          </Sheet>
        );
      })()}

      {sheet === 'search' && (
        <Sheet title="Search inventory" sub={`Warehouse and ${truck.name}`} onClose={close}>
          <div className="row" style={{ flexWrap: 'nowrap', padding: '6px 0' }}>
            <input className="inp" type="search" autoFocus placeholder="Search SKU or name" aria-label="Search inventory" value={lookFor} onChange={(e) => setLookFor(e.target.value)} />
            <button type="button" className="btn primary" onClick={() => setLookScan(true)}>Scan</button>
          </div>
          {(() => {
            const q = lookFor.trim().toLowerCase();
            const list = items
              .filter((i) => !q || `${i.sku ?? ''} ${i.name} ${i.category ?? ''}`.toLowerCase().includes(q))
              .slice(0, q ? 60 : 40);
            if (!list.length) return <div className="small muted" style={{ padding: 8 }}>No items match “{lookFor}”.</div>;
            return list.map((i) => {
              const wh = qty(i.id, warehouse?.id);
              const mine = qty(i.id, truckId);
              return (
                <div key={i.id} className="pick-row">
                  <ItemThumb item={i} size={44} />
                  <div className="grow">
                    <div style={{ fontWeight: 600 }}>{i.name}</div>
                    <div className="small muted">{[i.sku, i.category].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div style={{ textAlign: 'right', minWidth: 92 }}>
                    <div className="small"><span className="muted">Warehouse </span><b className="mono">{wh}</b></div>
                    <div className="small"><span className="muted">My truck </span><b className="mono">{mine}</b></div>
                  </div>
                </div>
              );
            });
          })()}
          {lookScan && <Scanner title="Scan to look up" onItem={(r) => { setLookFor(r.item.sku ?? r.item.name); setLookScan(false); return r.item.name; }} onClose={() => setLookScan(false)} />}
        </Sheet>
      )}

      {sheet === 'count' && audit && (
        <Sheet
          title={`Count ${truck.name}`}
          sub={`Audit #${audit.number} · enter what you physically see`}
          onClose={close}
          foot={
            <>
              <ErrorMsg error={error} />
              <button className="btn primary block" disabled={busy || Object.values(counts).every((v) => v == null)} onClick={saveCounts}>
                {busy ? 'Saving…' : 'Submit count'}
              </button>
            </>
          }
        >
          <div style={{ padding: '6px 0' }}><button type="button" className="btn primary" onClick={() => setScan(true)}>Scan to count</button> <span className="small muted">Each scan adds 1 piece.</span></div>
          {scan && <Scanner title="Scan to count" onItem={(r) => {
            if (!tracked.some((t) => t.id === r.item.id)) return `${r.item.name} isn't counted on trucks`;
            setCounts((c) => ({ ...c, [r.item.id]: (c[r.item.id] ?? 0) + 1 }));
            return `+1 ${r.item.sku ?? r.item.name} → ${(counts[r.item.id] ?? 0) + 1}`;
          }} onClose={() => setScan(false)} />}
          {[...onTruck, ...tracked.filter((i) => counts[i.id] != null && !onTruck.includes(i))].map((i) => (
            <div key={i.id} className="pick-row">
              <div className="grow"><div style={{ fontWeight: 600 }}>{i.name}</div></div>
              <input
                className="inp"
                type="number"
                inputMode="numeric"
                min={0}
                aria-label={`Count of ${i.name}`}
                style={{ width: 90 }}
                value={counts[i.id] ?? ''}
                onChange={(e) => setCounts({ ...counts, [i.id]: e.target.value === '' ? null : Number(e.target.value) })}
              />
            </div>
          ))}
        </Sheet>
      )}

      {pwOpen && <ChangePassword onClose={() => setPwOpen(false)} />}

      {sheet === 'done' && done && (
        <Sheet title="Submitted" onClose={close} foot={<button className="btn dark block" onClick={close}>Done</button>}>
          <div style={{ padding: '8px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="mono" style={{ fontSize: 20, color: 'var(--accent)' }}>{done.code}</div>
            <div className="ok-msg">{done.note}</div>
          </div>
        </Sheet>
      )}
    </div>
  );
}
