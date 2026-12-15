import { useMemo, useState } from 'react';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ACTION_LABEL, activeBuild, jobCode, jobTypeLabel, loadOrder, orderCode, parseJobCode, useBuildBook, type OrderWithJobs } from '../../lib/build';
import { SECTIONS, type BuildComponent, type BuildSystem, type Job } from '../../lib/types';
import Scanner from '../../components/Scanner';
import { ItemThumb } from '../../components/TechPicker';
import { ErrorMsg } from '../../components/ui';

const SLOT_NAME: Record<string, string> = { water_heater: 'Water heater', expansion_tank: 'Expansion tank', drain_pan: 'Drain pan', pump: 'Well pump', bladder_tank: 'Bladder tank', pipe1: 'Pipe 1', pipe2: 'Pipe 2', pad: 'Pad', other: '' };

type WaitingJob = { id: string; number: number; seq: number; orders: { number: number; customer_name: string; requested_install_date: string; status: string } | null; builds: { reversed_at: string | null }[] };

/** One build-book page with its base unit and parts chart. */
function PageCard({ label, c }: { label: string; c: BuildComponent }) {
  const { itemById } = useData();
  return (
            <div className="card flush">
              <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', justifyContent: 'space-between' }}>
                <h2>{label}: <span className="mono">{c.code}</span>{c.name ? ` · ${c.name}` : ''}</h2>
                <span className="small muted">rev {c.revision}</span>
              </div>
              {c.base_item_id && (() => { const b = itemById(c.base_item_id); return (
                <div className="pick-row" style={{ padding: '10px 16px' }}>
                  <span className="pill dark-pill" style={{ minWidth: 64, textAlign: 'center' }}>Base</span>
                  {b && <ItemThumb item={b} size={40} />}
                  <div className="grow"><div style={{ fontWeight: 700 }}>{b?.name ?? 'Archived item'}{Number(c.base_qty) !== 1 ? ` × ${c.base_qty}` : ''}</div><div className="small muted">{[b?.sku, 'pull from stock · prebuilt'].filter(Boolean).join(' · ')}</div></div>
                </div>
              ); })()}
              {(c.component_parts ?? []).length === 0 && !c.base_item_id && <div className="small muted" style={{ padding: 16 }}>{c.is_none ? 'None.' : 'No parts chart yet.'}</div>}
              {(c.component_parts ?? []).map((p) => {
                const it = p.item_id ? itemById(p.item_id) : undefined;
                const back = p.returns_item_id ? itemById(p.returns_item_id) : undefined;
                return (
                  <div key={p.line_no} className="pick-row" style={{ padding: '10px 16px' }}>
                    <span className={`pill ${p.action === 'verify' ? 'grey' : p.action === 'remove' ? 'amber' : 'ok'}`} style={{ minWidth: 64, textAlign: 'center' }}>{ACTION_LABEL[p.action]}</span>
                    {it && <ItemThumb item={it} size={40} />}
                    <div className="grow">
                      <div style={{ fontWeight: 600 }}>{it?.name ?? p.label ?? p.spec ?? '—'}{p.qty !== 1 ? ` × ${p.qty}` : ''}</div>
                      <div className="small muted">{[it?.sku, p.action === 'verify' ? [p.spec, 'check only'].filter(Boolean).join(' · ') : p.spec, back ? `${back.name} back to stock` : null].filter(Boolean).join(' · ')}</div>
                    </div>
                  </div>
                );
              })}
              {c.notes && <div className="note small" style={{ margin: 12 }}><b>SEE NOTE:</b> {c.notes}</div>}
            </div>
            );
}

/**
 * Shop: scan a job label or a system from the scan book, see its build sheet, then mark it built.
 * Every build goes through Build mode (the old /shop route renders it too): the parts are committed, not taken from stock.
 * buildMode: the Build mode app. Building commits the parts to the job without taking them from stock; they move
 * warehouse → truck when the tech loads the job, and come off the truck when the job is closed.
 */
export default function Shop({ buildMode = false }: { buildMode?: boolean }) {
  const { itemById, settings, refresh } = useData();
  const book = useBuildBook();
  const byId = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);
  const [scan, setScan] = useState(false);
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ order: OrderWithJobs; job: Job } | null>(null);
  const [sysFound, setSysFound] = useState<{ sys: BuildSystem; waiting: WaitingJob[] } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function lookup(raw: string) {
    setError(null); setMsg(null); setFound(null); setSysFound(null); setNote('');
    const n = parseJobCode(raw);
    if (n == null) {
      const sys = book.systems.find((x) => x.code.toUpperCase() === raw.trim().toUpperCase());
      if (!sys) { setError(`“${raw}” isn’t a job label or a system code (JOB-000123 or a code from the scan book).`); return; }
      const { data, error: e } = await supabase.from('jobs').select('id, number, seq, orders(number, customer_name, requested_install_date, status), builds(reversed_at)').eq('system_id', sys.id);
      if (e) { setError(e.message); return; }
      const waiting = ((data ?? []) as unknown as WaitingJob[])
        .filter((j) => !j.builds.some((b) => !b.reversed_at) && j.orders && ['pending', 'ready', 'printed'].includes(j.orders.status))
        .sort((a, b) => (a.orders!.requested_install_date).localeCompare(b.orders!.requested_install_date));
      setSysFound({ sys, waiting });
      return;
    }
    const { data } = await supabase.from('jobs').select('id, order_id').eq('number', n).maybeSingle();
    if (!data) { setError(`No job ${jobCode(n)} found.`); return; }
    const order = await loadOrder((data as { order_id: string }).order_id);
    const job = order.jobs.find((j) => j.id === (data as { id: string }).id)!;
    setFound({ order, job });
  }

  async function post(mode: 'build_now' | 'already_built' | 'committed') {
    if (!found?.job.id) return;
    setBusy(true); setError(null);
    try {
      const r = must(await supabase.rpc('post_build', { p_job: found.job.id, p_mode: mode, p_note: note || null })) as { moved_stock: boolean };
      await refresh();
      setMsg(mode === 'committed'
        ? `${jobCode(found.job.number ?? 0)} built. Its parts are committed to the job and stay in warehouse stock until the tech loads it.`
        : `${jobCode(found.job.number ?? 0)} marked ${mode === 'build_now' ? 'built' : 'already built'}. ${r.moved_stock ? 'Parts were taken from warehouse stock.' : 'No stock moved.'}`);
      setFound(null); setTyped('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const job = found?.job;
  const built = job ? activeBuild(job) : null;
  const comps = job ? SECTIONS.map((s) => ({ s, c: byId.get(job.job_components?.find((x) => x.section === s.key)?.component_id ?? '') })).filter((x) => x.c) : [];

  return (
    <main className="page" style={{ maxWidth: 900 }}>
      <div className="page-head">
        <div><h1>{buildMode ? 'Build mode' : 'Shop builds'}</h1>{buildMode && <div className="muted">Build systems without taking parts out of inventory. Parts are committed to the job until the tech loads it.</div>}</div>
      </div>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <button className="btn primary block" style={{ minHeight: 56, fontSize: 18 }} onClick={() => setScan(true)}>Scan job label or system</button>
        <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={(e) => { e.preventDefault(); if (typed.trim()) lookup(typed); }}>
          <input className="inp mono" placeholder="or type JOB-000123 or a system code" aria-label="Job or system code" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button className="btn" type="submit">Find</button>
        </form>
      </div>
      <ErrorMsg error={error ?? book.error} />
      {msg && <div className="ok-msg">{msg}</div>}

      {sysFound && (() => {
        const sc = SECTIONS.map((x) => ({ s: x, c: byId.get(sysFound.sys.system_components.find((k) => k.section === x.key)?.component_id ?? '') })).filter((x) => x.c);
        return (
          <>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2><span className="mono">{sysFound.sys.code}</span> · {sysFound.sys.name}</h2>
                <span className="pill grey">{jobTypeLabel(sysFound.sys.job_type ?? 'treatment')} system</span>
              </div>
              {sysFound.sys.notes && <div className="note small"><b>System note:</b> {sysFound.sys.notes}</div>}
            </div>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h2>Jobs waiting on this system ({sysFound.waiting.length})</h2>
              <p className="small muted" style={{ margin: 0 }}>Stock comes out per job, so pick which one you’re building.</p>
              {sysFound.waiting.map((w) => (
                <button key={w.id} type="button" className="pick-row tap-row" style={{ padding: '10px 12px', minHeight: 48, border: '1px solid var(--line)', borderRadius: 10 }} onClick={() => lookup(jobCode(w.number))}>
                  <span className="grow" style={{ textAlign: 'left' }}><b>{orderCode(w.orders!.number)}</b> · Job {w.seq} · {w.orders!.customer_name}</span>
                  <span className="small muted">Install {new Date(`${w.orders!.requested_install_date}T12:00:00`).toLocaleDateString()}</span>
                </button>
              ))}
              {!sysFound.waiting.length && <div className="small muted">No unbuilt jobs use this system right now.</div>}
            </div>
            {sc.map(({ s: x, c }) => c && <PageCard key={x.key} label={x.label} c={c} />)}
            {sysFound.sys.system_items.length > 0 && (
              <div className="card flush">
                <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>System items</h2></div>
                {sysFound.sys.system_items.map((x, k) => { const it = itemById(x.item_id); return it ? (
                  <div key={k} className="pick-row" style={{ padding: '10px 16px' }}><ItemThumb item={it} size={40} /><div className="grow"><div style={{ fontWeight: 600 }}>{it.name}{x.qty !== 1 ? ` × ${x.qty}` : ''}</div><div className="small muted">{[SLOT_NAME[x.slot ?? 'other'], it.sku].filter(Boolean).join(' · ')}</div></div></div>
                ) : null; })}
              </div>
            )}
          </>
        );
      })()}

      {found && job && (
        <>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2>{orderCode(found.order.number)} · Job {job.seq} of {found.order.jobs.length} · {jobTypeLabel(job.job_type)}</h2>
              <span className="mono small">{jobCode(job.number ?? 0)}</span>
            </div>
            <div>{found.order.customer_name} · {found.order.address}</div>
            <div className="small muted">Install {new Date(`${found.order.requested_install_date}T12:00:00`).toLocaleDateString()}</div>
            {job.notes && <div className="note small"><b>Job note:</b> {job.notes}</div>}
            {(() => { const js = job.system_id ? book.systems.find((x) => x.id === job.system_id) : undefined; return js ? <div className="small"><b>System</b> <span className="mono">{js.code}</span> · {js.name}{js.notes ? <div className="note small" style={{ marginTop: 6 }}><b>System note:</b> {js.notes}</div> : null}</div> : null; })()}
            {built && <div className="err">Already posted on {new Date(built.built_at).toLocaleString()} ({built.mode === 'build_now' ? 'built' : built.mode === 'committed' ? 'Build mode, parts committed' : 'already built'}). Ask the warehouse manager to undo it if that was wrong.</div>}
          </div>

          {comps.map(({ s, c }) => c && <PageCard key={s.key} label={s.label} c={c} />)}

          {(job.job_items ?? []).length > 0 && (
            <div className="card flush">
              <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>Items for this job</h2></div>
              {(job.job_items ?? []).map((x) => { const it = itemById(x.item_id); return it ? (
                <div key={`${x.slot}-${x.item_id}`} className="pick-row" style={{ padding: '10px 16px' }}><ItemThumb item={it} size={40} /><div className="grow"><div style={{ fontWeight: 600 }}>{it.name}{x.qty !== 1 ? ` × ${x.qty}` : ''}</div><div className="small muted">{[SLOT_NAME[x.slot ?? 'other'], it.sku].filter(Boolean).join(' · ')}</div></div></div>
              ) : null; })}
            </div>
          )}

          {!built && (
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field"><label htmlFor="b-note">Note (substitutions etc.)</label><input id="b-note" value={note} onChange={(e) => setNote(e.target.value)} /></div>
              {buildMode ? (
                <>
                  <button className="btn primary block" style={{ minHeight: 56, fontSize: 18 }} disabled={busy} onClick={() => post('committed')}>Built · commit parts</button>
                  <div className="small muted">Nothing leaves inventory now. Add, Swap and Remove lines move stock when the tech loads this job; Verify lines are a checklist only.</div>
                </>
              ) : (
                <>
                  <div className="grid2">
                    <button className="btn primary block" style={{ minHeight: 56 }} disabled={busy} onClick={() => post('build_now')}>Build now</button>
                    <button className="btn block" style={{ minHeight: 56 }} disabled={busy} onClick={() => post('already_built')}>Already built</button>
                  </div>
                  <div className="small muted">Build now takes the parts from warehouse stock. Already built {settings.already_built_deducts ? 'also takes them (Inventory settings).' : 'only marks the job done; no stock moves (change this in Inventory settings).'}</div>
                </>
              )}
            </div>
          )}
        </>
      )}

      {scan && <Scanner title="Scan job label or system" onCapture={(code) => { setScan(false); lookup(code); }} onClose={() => setScan(false)} />}
    </main>
  );
}
