import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import {
  activeBuild, blankJob, GOALS, JOB_TYPES, jobCode, jobConflicts, jobLabelsDocument, jobTypeLabel, labelsForOrder, loadOrder,
  orderCode, printHtml, STATUS_LABEL, useBuildBook, usePeople, type JobLabelSize, type OrderWithJobs,
} from '../../lib/build';
import { SECTIONS, type BuildComponent, type Job, type JobType, type OrderStatus, type Section } from '../../lib/types';
import { ErrorMsg, Field, NumInput } from '../../components/ui';

const today = () => new Date().toLocaleDateString('en-CA');
type Head = { customer_name: string; address: string; requested_install_date: string; notes: string };

export default function OrderEdit() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me, items, itemById, isManager } = useData();
  const book = useBuildBook();
  const people = usePeople();
  const [order, setOrder] = useState<OrderWithJobs | null>(null);
  const [head, setHead] = useState<Head>({ customer_name: '', address: '', requested_install_date: today(), notes: '' });
  const [jobs, setJobs] = useState<Job[]>([blankJob(1)]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [labelSize, setLabelSize] = useState<JobLabelSize>(() => { try { return (localStorage.getItem('iwt-job-label') as JobLabelSize) || '4x6'; } catch { return '4x6'; } });

  async function reload(oid = id) {
    if (!oid || oid === 'new') return;
    try {
      const o = await loadOrder(oid);
      setOrder(o);
      setHead({ customer_name: o.customer_name, address: o.address, requested_install_date: o.requested_install_date, notes: o.notes ?? '' });
      setJobs(o.jobs.length ? o.jobs : [blankJob(1)]);
    } catch (e) { setError((e as Error).message); }
  }
  useEffect(() => { reload(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);
  const dispatchy = ['dispatch', 'manager', 'owner'].includes(me.role);
  const canEdit = !order || dispatchy || (me.role === 'sales' && order.created_by === me.id && order.status === 'pending');
  const techs = people.filter((p) => p.role === 'tech');
  const techName = people.find((p) => p.id === order?.tech_id)?.full_name ?? '';
  const sortedItems = useMemo(() => [...items].sort((a, b) => a.name.localeCompare(b.name)), [items]);

  const setJob = (idx: number, patch: Partial<Job>) => setJobs((js) => js.map((j, i) => (i === idx ? { ...j, ...patch } : j)));
  const pick = (idx: number, section: Section, componentId: string) => setJobs((js) => js.map((j, i) => i !== idx ? j : {
    ...j, job_components: [...(j.job_components ?? []).filter((c) => c.section !== section), ...(componentId ? [{ component_id: componentId, section }] : [])],
  }));

  async function save() {
    setError(null); setMsg(null);
    if (!head.customer_name.trim() || !head.address.trim() || !head.requested_install_date) { setError('Customer, address and install date are required.'); return; }
    for (const [i, j] of jobs.entries()) {
      if (j.wall_drill && (!j.wall_type || !j.wall_hole_size_in)) { setError(`Job ${i + 1}: wall drilling needs the wall type and hole size.`); return; }
      if (j.job_type === 'treatment') {
        const ids = (j.job_components ?? []).map((c) => c.component_id);
        const bad = jobConflicts(ids, book.conflicts, byId);
        if (bad.length) { setError(`Job ${i + 1}: ${bad.join('; ')}.`); return; }
      }
    }
    setBusy(true);
    try {
      const row = { customer_name: head.customer_name.trim(), address: head.address.trim(), requested_install_date: head.requested_install_date, notes: head.notes.trim() || null };
      const oid = order
        ? (must(await supabase.from('orders').update(row).eq('id', order.id).select('id').single()) as { id: string }).id
        : (must(await supabase.from('orders').insert({ ...row, created_by: me.id }).select('id').single()) as { id: string }).id;

      // Jobs removed from the form (only unbuilt ones can be removed).
      const keep = new Set(jobs.map((j) => j.id).filter(Boolean));
      const gone = (order?.jobs ?? []).filter((j) => !keep.has(j.id) && !activeBuild(j)).map((j) => j.id as string);
      if (gone.length) must(await supabase.from('jobs').delete().in('id', gone).select('id'));
      // Park existing seq numbers out of the way, then write final ones (seq is unique per order).
      const existing = jobs.filter((j) => j.id);
      for (const [k, j] of existing.entries()) must(await supabase.from('jobs').update({ seq: 1000 + k }).eq('id', j.id as string).select('id'));

      for (const [i, j] of jobs.entries()) {
        const { id: jid, number: _n, order_id: _o, job_components, job_items, builds, ...fields } = j;
        const data = { ...fields, seq: i + 1, goals: j.job_type === 'treatment' ? (j.goals ?? []) : null };
        const saved = jid
          ? (must(await supabase.from('jobs').update(data).eq('id', jid).select('id').single()) as { id: string })
          : (must(await supabase.from('jobs').insert({ ...data, order_id: oid }).select('id').single()) as { id: string });
        if (builds?.some((b) => !b.reversed_at)) continue; // a built job's parts are locked
        must(await supabase.from('job_components').delete().eq('job_id', saved.id).select('job_id'));
        const comps = j.job_type === 'treatment' ? (job_components ?? []) : [];
        if (comps.length) must(await supabase.from('job_components').insert(comps.map((c) => ({ job_id: saved.id, component_id: c.component_id, section: c.section }))).select('job_id'));
        must(await supabase.from('job_items').delete().eq('job_id', saved.id).select('id'));
        const extras = (job_items ?? []).filter((x) => x.item_id && x.qty > 0);
        if (extras.length) must(await supabase.from('job_items').insert(extras.map((x) => ({ job_id: saved.id, item_id: x.item_id, qty: x.qty }))).select('id'));
      }
      if (!order) { nav(`/orders/${oid}`, { replace: true }); setMsg('Order saved.'); }
      else { await reload(oid); setMsg('Saved.'); }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: OrderStatus, extra: Record<string, unknown> = {}) {
    if (!order) return;
    setError(null);
    try { must(await supabase.from('orders').update({ status, ...extra }).eq('id', order.id).select('id')); await reload(order.id); } catch (e) { setError((e as Error).message); }
  }
  async function setTech(techId: string) {
    if (!order) return;
    try { must(await supabase.from('orders').update({ tech_id: techId || null }).eq('id', order.id).select('id')); await reload(order.id); } catch (e) { setError((e as Error).message); }
  }
  async function printLabels() {
    if (!order) return;
    let dpi = 203;
    try { dpi = Number(localStorage.getItem('iwt-label-dpi')) || 203; localStorage.setItem('iwt-job-label', labelSize); } catch { /* storage blocked */ }
    await printHtml(jobLabelsDocument(labelsForOrder(order, byId, techName), labelSize, dpi));
    if (order.status === 'pending' || order.status === 'ready') await setStatus('printed');
  }
  async function undoBuild(buildId: string) {
    if (!confirm('Undo this build? The parts go back into warehouse stock and the job can be built again.')) return;
    try { must(await supabase.rpc('reverse_build', { p_build: buildId })); await reload(); setMsg('Build undone.'); } catch (e) { setError((e as Error).message); }
  }

  const compsFor = (s: Section) => book.components.filter((c) => c.section === s && c.active);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <Link to="/orders" className="small">← Orders</Link>
          <h1>{order ? `${orderCode(order.number)} · ${order.customer_name}` : 'New order'}</h1>
          {order && <p className="muted" style={{ margin: '6px 0 0' }}>{STATUS_LABEL[order.status]}{techName ? ` · Tech: ${techName}` : ''}</p>}
        </div>
      </div>
      <ErrorMsg error={error ?? book.error} />
      {msg && <div className="ok-msg">{msg}</div>}
      {!canEdit && <div className="note small">This order is past pending, so only dispatch can change it.</div>}

      <div className="split">
        <section className="main" style={{ gap: 16 }}>
          <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2>Customer</h2>
              <div className="grid2">
                <Field label="Customer name" id="o-name"><input id="o-name" value={head.customer_name} onChange={(e) => setHead({ ...head, customer_name: e.target.value })} /></Field>
                <Field label="Requested install date" id="o-date"><input id="o-date" type="date" value={head.requested_install_date} onChange={(e) => setHead({ ...head, requested_install_date: e.target.value })} /></Field>
              </div>
              <Field label="Address" id="o-addr"><input id="o-addr" value={head.address} onChange={(e) => setHead({ ...head, address: e.target.value })} /></Field>
              <Field label="Notes" id="o-notes"><textarea id="o-notes" value={head.notes} onChange={(e) => setHead({ ...head, notes: e.target.value })} /></Field>
            </div>

            {jobs.map((j, idx) => {
              const built = activeBuild(j);
              const ids = (j.job_components ?? []).map((c) => c.component_id);
              const warn = j.job_type === 'treatment' ? jobConflicts(ids, book.conflicts, byId) : [];
              return (
                <div key={j.id ?? `new-${idx}`} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <h2>Job {idx + 1} of {jobs.length}{j.number ? <span className="small muted mono"> · {jobCode(j.number)}</span> : null}</h2>
                    <div className="row">
                      {built && <span className="pill ok">Built {new Date(built.built_at).toLocaleDateString()}{built.mode === 'already_built' ? ' (already built)' : ''}</span>}
                      {!built && jobs.length > 1 && <button type="button" className="btn sm" onClick={() => setJobs(jobs.filter((_, i) => i !== idx))}>Remove job</button>}
                    </div>
                  </div>
                  <fieldset disabled={!!built} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="chips" role="group" aria-label="Job type">
                      {JOB_TYPES.map((t) => <button type="button" key={t.key} className="chip" aria-pressed={j.job_type === t.key} onClick={() => setJob(idx, { job_type: t.key as JobType })}>{t.label}</button>)}
                    </div>

                    {j.job_type === 'treatment' && (
                      <>
                        <div className="grid2">
                          {SECTIONS.map((s) => (
                            <Field key={s.key} label={s.label} id={`j${idx}-${s.key}`}>
                              <select id={`j${idx}-${s.key}`} value={j.job_components?.find((c) => c.section === s.key)?.component_id ?? ''} onChange={(e) => pick(idx, s.key, e.target.value)}>
                                <option value="">—</option>
                                {compsFor(s.key).map((c: BuildComponent) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                              </select>
                            </Field>
                          ))}
                        </div>
                        {warn.length > 0 && <div className="err">{warn.join(' · ')}</div>}
                        <div className="grid2">
                          <Field label="Water source" id={`j${idx}-src`}>
                            <select id={`j${idx}-src`} value={j.water_source ?? ''} onChange={(e) => setJob(idx, { water_source: (e.target.value || null) as Job['water_source'] })}>
                              <option value="">—</option><option value="city">City</option><option value="well">Well</option>
                            </select>
                          </Field>
                          <Field label="House size" id={`j${idx}-house`}><input id={`j${idx}-house`} value={j.house_size ?? ''} onChange={(e) => setJob(idx, { house_size: e.target.value || null })} placeholder="e.g. 3 bath / 4 people" /></Field>
                        </div>
                        <div className="row" role="group" aria-label="Goals">
                          <span className="small muted">Goals</span>
                          {GOALS.map((g) => (
                            <label key={g} className="check"><input type="checkbox" checked={(j.goals ?? []).includes(g)} onChange={(e) => setJob(idx, { goals: e.target.checked ? [...(j.goals ?? []), g] : (j.goals ?? []).filter((x) => x !== g) })} /> {g}</label>
                          ))}
                        </div>
                      </>
                    )}
                    {j.job_type === 'water_heater' && (
                      <div className="grid2">
                        <Field label="Fuel" id={`j${idx}-fuel`}>
                          <select id={`j${idx}-fuel`} value={j.wh_fuel ?? ''} onChange={(e) => setJob(idx, { wh_fuel: (e.target.value || null) as Job['wh_fuel'] })}>
                            <option value="">—</option><option value="gas">Gas</option><option value="electric">Electric</option>
                          </select>
                        </Field>
                        <Field label="Gallons" id={`j${idx}-gal`}><NumInput id={`j${idx}-gal`} step="1" value={j.wh_gallons} onChange={(v) => setJob(idx, { wh_gallons: v })} /></Field>
                        <label className="check"><input type="checkbox" checked={!!j.wh_drain_pan} onChange={(e) => setJob(idx, { wh_drain_pan: e.target.checked })} /> Drain pan</label>
                        <label className="check"><input type="checkbox" checked={!!j.wh_expansion_tank} onChange={(e) => setJob(idx, { wh_expansion_tank: e.target.checked })} /> Expansion tank</label>
                      </div>
                    )}
                    {j.job_type === 'well_pump' && <Field label="Pump type" id={`j${idx}-pump`}><input id={`j${idx}-pump`} value={j.pump_type ?? ''} onChange={(e) => setJob(idx, { pump_type: e.target.value || null })} /></Field>}
                    {j.job_type === 'bladder_tank' && <Field label="Bladder tank size" id={`j${idx}-bt`}><input id={`j${idx}-bt`} value={j.bladder_tank_size ?? ''} onChange={(e) => setJob(idx, { bladder_tank_size: e.target.value || null })} /></Field>}

                    <details>
                      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Pipe, digging, pad, wall</summary>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
                        {([1, 2] as const).map((n) => (
                          <div key={n} className="grid3">
                            <Field label={`Pipe ${n} type`} id={`j${idx}-p${n}t`}><input id={`j${idx}-p${n}t`} value={(j[`pipe${n}_type`] as string) ?? ''} onChange={(e) => setJob(idx, { [`pipe${n}_type`]: e.target.value || null } as Partial<Job>)} placeholder="PVC, PEX, CPVC" /></Field>
                            <Field label="Size (in)" id={`j${idx}-p${n}s`}><input id={`j${idx}-p${n}s`} value={(j[`pipe${n}_size_in`] as string) ?? ''} onChange={(e) => setJob(idx, { [`pipe${n}_size_in`]: e.target.value || null } as Partial<Job>)} placeholder='3/4, 1, 1-1/4' /></Field>
                            <Field label="Length (ft)" id={`j${idx}-p${n}l`}><NumInput id={`j${idx}-p${n}l`} value={j[`pipe${n}_length_ft`] as number | null} onChange={(v) => setJob(idx, { [`pipe${n}_length_ft`]: v } as Partial<Job>)} /></Field>
                          </div>
                        ))}
                        <div className="row">
                          <label className="check"><input type="checkbox" checked={j.digging} onChange={(e) => setJob(idx, { digging: e.target.checked })} /> Digging</label>
                          <label className="check"><input type="checkbox" checked={j.pad} onChange={(e) => setJob(idx, { pad: e.target.checked })} /> Pad</label>
                          {j.pad && <input aria-label="Pad size" value={j.pad_size_in ?? ''} onChange={(e) => setJob(idx, { pad_size_in: e.target.value || null })} placeholder="Pad size" style={{ maxWidth: 140 }} />}
                          <label className="check"><input type="checkbox" checked={j.wall_drill} onChange={(e) => setJob(idx, { wall_drill: e.target.checked })} /> Wall drill</label>
                        </div>
                        {j.wall_drill && (
                          <div className="grid2">
                            <Field label="Wall type" id={`j${idx}-wt`}>
                              <select id={`j${idx}-wt`} value={j.wall_type ?? ''} onChange={(e) => setJob(idx, { wall_type: e.target.value || null })}>
                                <option value="">—</option>{['block', 'brick', 'stucco', 'frame/siding', 'concrete'].map((w) => <option key={w} value={w}>{w}</option>)}
                              </select>
                            </Field>
                            <Field label="Hole size (in)" id={`j${idx}-wh`}><NumInput id={`j${idx}-wh`} value={j.wall_hole_size_in} onChange={(v) => setJob(idx, { wall_hole_size_in: v })} /></Field>
                          </div>
                        )}
                      </div>
                    </details>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div className="small muted">Other items from stock (pump, tank, heater, fittings kit)</div>
                      {(j.job_items ?? []).map((x, k) => (
                        <div key={k} className="row" style={{ flexWrap: 'nowrap' }}>
                          <select aria-label="Item" value={x.item_id} onChange={(e) => setJob(idx, { job_items: (j.job_items ?? []).map((y, kk) => (kk === k ? { ...y, item_id: e.target.value } : y)) })}>
                            <option value="">Pick an item…</option>
                            {sortedItems.map((i) => <option key={i.id} value={i.id}>{i.name}{i.sku ? ` · ${i.sku}` : ''}</option>)}
                          </select>
                          <input aria-label="Quantity" type="number" min={1} step="any" value={x.qty} onChange={(e) => setJob(idx, { job_items: (j.job_items ?? []).map((y, kk) => (kk === k ? { ...y, qty: Number(e.target.value) } : y)) })} style={{ maxWidth: 80 }} />
                          <button type="button" className="btn sm" aria-label="Remove item" onClick={() => setJob(idx, { job_items: (j.job_items ?? []).filter((_, kk) => kk !== k) })}>✕</button>
                        </div>
                      ))}
                      <div><button type="button" className="btn sm" onClick={() => setJob(idx, { job_items: [...(j.job_items ?? []), { item_id: '', qty: 1 }] })}>+ Item</button></div>
                    </div>
                    <Field label="Job notes (prints SEE NOTE)" id={`j${idx}-notes`}><input id={`j${idx}-notes`} value={j.notes ?? ''} onChange={(e) => setJob(idx, { notes: e.target.value || null })} /></Field>
                  </fieldset>
                  {built && isManager && <div><button type="button" className="btn sm" onClick={() => undoBuild(built.id)}>Undo build</button></div>}
                </div>
              );
            })}
            <div><button type="button" className="btn" onClick={() => setJobs([...jobs, blankJob(jobs.length + 1)])}>+ Add job type</button></div>
          </fieldset>
        </section>

        <aside className="side">
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2>Save</h2>
            <button className="btn primary block" disabled={busy || !canEdit} onClick={save}>{busy ? 'Saving…' : order ? 'Save changes' : 'Create order'}</button>
          </section>
          {order && dispatchy && (
            <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h2>Dispatch</h2>
              <Field label="Tech" id="o-tech">
                <select id="o-tech" value={order.tech_id ?? ''} onChange={(e) => setTech(e.target.value)}>
                  <option value="">Not assigned</option>
                  {techs.map((t) => <option key={t.id} value={t.id}>{t.full_name}</option>)}
                </select>
              </Field>
              {order.status === 'pending' && <button className="btn block" onClick={() => setStatus('ready')}>Mark ready</button>}
              <div className="row" style={{ gap: 6 }}>
                <span className="small muted">Label</span>
                <div className="chips" role="group" aria-label="Label size">
                  {(['4x6', '2x1'] as JobLabelSize[]).map((s) => <button key={s} className="chip" aria-pressed={labelSize === s} onClick={() => setLabelSize(s)}>{s === '4x6' ? '4 × 6 in' : '2 × 1 in'}</button>)}
                </div>
              </div>
              <button className="btn primary block" disabled={order.status === 'cancelled' || !order.jobs.length} onClick={printLabels}>Print {order.jobs.length} job label{order.jobs.length === 1 ? '' : 's'}</button>
              {!order.tech_id && <div className="small muted">Set the tech first so it prints on the label.</div>}
              {order.status === 'built' && <button className="btn block" onClick={() => setStatus('installed')}>Mark installed</button>}
              {order.status !== 'cancelled' && order.status !== 'installed' && <button className="btn block" onClick={() => confirm('Cancel this order?') && setStatus('cancelled')}>Cancel order</button>}
              {order.status === 'cancelled' && <button className="btn block" onClick={() => setStatus('pending')}>Reopen</button>}
            </section>
          )}
          {order && (
            <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h2>Jobs</h2>
              {order.jobs.map((j) => {
                const b = activeBuild(j);
                return <div key={j.id} className="small row" style={{ justifyContent: 'space-between' }}><span><span className="mono">{jobCode(j.number ?? 0)}</span> · {jobTypeLabel(j.job_type)}</span><span className={`pill ${b ? 'ok' : 'grey'}`}>{b ? 'Built' : 'Not built'}</span></div>;
              })}
              <div className="small muted">Items: {order.jobs.reduce((t, j) => t + (j.job_items?.length ?? 0), 0)} · {order.jobs.flatMap((j) => j.job_items ?? []).map((x) => itemById(x.item_id)?.name).filter(Boolean).slice(0, 3).join(', ')}</div>
            </section>
          )}
        </aside>
      </div>
    </main>
  );
}
