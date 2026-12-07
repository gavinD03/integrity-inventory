import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { jobCode, jobTypeLabel, orderCode, usePeople } from '../../lib/build';
import type { JobType } from '../../lib/types';
import { ItemThumb } from '../../components/TechPicker';
import { ErrorMsg } from '../../components/ui';

const iso = (d: Date) => d.toLocaleDateString('en-CA');
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return iso(d); };

type Line = {
  order_id: string; order_number: number; customer_name: string; address: string; install_date: string; tech_id: string | null;
  job_id: string; job_number: number; seq: number; job_type: JobType; item_id: string; qty_out: number; qty_back: number;
};

/** Day-before pull list: what each unbuilt job installing in the date range needs, by order and job, plus totals vs warehouse stock. */
export default function PullList() {
  const { itemById, qty, warehouse } = useData();
  const people = usePeople();
  const [from, setFrom] = useState(tomorrow());
  const [to, setTo] = useState(tomorrow());
  const [view, setView] = useState<'jobs' | 'totals'>('jobs');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    supabase.rpc('pull_list_by_job', { p_from: from, p_to: to < from ? from : to }).then((r) => {
      try { setLines((must(r) as Line[]).map((x) => ({ ...x, qty_out: Number(x.qty_out), qty_back: Number(x.qty_back) }))); setError(null); }
      catch (e) { setError((e as Error).message); }
      finally { setLoaded(true); }
    });
  }, [from, to]);

  // Orders → jobs → lines
  const orders = useMemo(() => {
    const m = new Map<string, { head: Line; jobs: Map<string, { head: Line; lines: Line[] }> }>();
    for (const l of lines) {
      const o = m.get(l.order_id) ?? { head: l, jobs: new Map() };
      const j = o.jobs.get(l.job_id) ?? { head: l, lines: [] };
      j.lines.push(l);
      o.jobs.set(l.job_id, j);
      m.set(l.order_id, o);
    }
    return [...m.values()];
  }, [lines]);

  // Totals across all jobs vs warehouse stock
  const totals = useMemo(() => {
    const m = new Map<string, { item_id: string; out: number; back: number; jobs: Set<string> }>();
    for (const l of lines) {
      const t = m.get(l.item_id) ?? { item_id: l.item_id, out: 0, back: 0, jobs: new Set<string>() };
      t.out += l.qty_out; t.back += l.qty_back; t.jobs.add(l.job_id);
      m.set(l.item_id, t);
    }
    return [...m.values()].map((t) => ({ ...t, item: itemById(t.item_id), have: qty(t.item_id, warehouse?.id) }))
      .sort((a, b) => (a.item?.name ?? '').localeCompare(b.item?.name ?? ''));
  }, [lines, itemById, qty, warehouse]);
  const shortIds = new Set(totals.filter((t) => t.out > 0 && t.have < t.out).map((t) => t.item_id));
  const techName = (id: string | null) => people.find((p) => p.id === id)?.full_name ?? 'No tech';

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Pull list</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>Parts to pull for unbuilt jobs installing in these dates (pending, ready and printed orders).</p>
        </div>
        <div className="row">
          <label className="field"><span className="lbl">From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="lbl">To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <div className="chips" role="tablist" aria-label="Pull list view">
        <button role="tab" className="chip" aria-selected={view === 'jobs'} aria-pressed={view === 'jobs'} onClick={() => setView('jobs')}>By order & job · {orders.length}</button>
        <button role="tab" className="chip" aria-selected={view === 'totals'} aria-pressed={view === 'totals'} onClick={() => setView('totals')}>Totals · {totals.length}</button>
      </div>
      <ErrorMsg error={error} />
      {shortIds.size > 0 && <div className="err">{shortIds.size} part{shortIds.size === 1 ? '' : 's'} short in the warehouse across these jobs.</div>}
      {loaded && lines.length === 0 && <div className="card muted">Nothing to pull for these dates.</div>}

      {view === 'jobs' && orders.map((o) => (
        <div key={o.head.order_id} className="card flush">
          <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', justifyContent: 'space-between' }}>
            <div>
              <h2><Link to={`/orders/${o.head.order_id}`} className="mono">{orderCode(o.head.order_number)}</Link> · {o.head.customer_name}</h2>
              <div className="small muted">{o.head.address}</div>
            </div>
            <div className="small" style={{ textAlign: 'right' }}>
              <div>Install {new Date(`${o.head.install_date}T12:00:00`).toLocaleDateString()}</div>
              <div className="muted">{techName(o.head.tech_id)}</div>
            </div>
          </div>
          {[...o.jobs.values()].map((j) => (
            <div key={j.head.job_id} style={{ padding: '10px 16px', borderBottom: '1px solid var(--line-2)' }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <b>Job {j.head.seq} · {jobTypeLabel(j.head.job_type)}</b>
                <span className="small muted mono">{jobCode(j.head.job_number)}</span>
              </div>
              {j.lines.filter((l) => l.qty_out > 0).map((l) => {
                const it = itemById(l.item_id);
                return (
                  <div key={l.item_id} className="pick-row" style={{ minHeight: 48 }}>
                    {it && <ItemThumb item={it} size={36} />}
                    <div className="grow">
                      <div style={{ fontWeight: 600 }}>{it?.name ?? 'Archived item'}</div>
                      <div className="small muted mono">{it?.sku}</div>
                    </div>
                    {shortIds.has(l.item_id) && <span className="pill warn">Short</span>}
                    <span className="mono" style={{ fontSize: 18, fontWeight: 700, minWidth: 48, textAlign: 'right' }}>{l.qty_out}</span>
                  </div>
                );
              })}
              {j.lines.some((l) => l.qty_back > 0) && (
                <div className="small muted" style={{ marginTop: 4 }}>Back to stock after building: {j.lines.filter((l) => l.qty_back > 0).map((l) => `${itemById(l.item_id)?.name ?? 'item'} × ${l.qty_back}`).join(' · ')}</div>
              )}
            </div>
          ))}
        </div>
      ))}

      {view === 'totals' && totals.length > 0 && (
        <div className="card flush">
          <div className="tbl">
            <table>
              <thead><tr><th>Part</th><th className="num">Pull</th><th className="num">In warehouse</th><th className="num">Jobs</th><th>Status</th></tr></thead>
              <tbody>
                {totals.filter((t) => t.out > 0).map((t) => (
                  <tr key={t.item_id}>
                    <td><div style={{ fontWeight: 600 }}>{t.item?.name ?? 'Archived item'}</div><div className="small muted mono">{t.item?.sku}</div></td>
                    <td className="num" style={{ fontWeight: 700 }}>{t.out}</td>
                    <td className="num">{t.have}</td>
                    <td className="num">{t.jobs.size}</td>
                    <td>{t.have >= t.out ? <span className="pill ok">OK</span> : <span className="pill warn">Short {t.out - t.have}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </main>
  );
}
