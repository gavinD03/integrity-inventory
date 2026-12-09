import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData } from '../../lib/data';
import { supabase } from '../../lib/supabase';
import { useOrders } from '../../lib/orders';
import { minMax } from '../../lib/calc';
import { readiness } from '../../lib/readiness';
import { money } from '../../lib/format';
import { DAY, dailyValues, monthlySpend, movements, pctChange, perItem, periods, series, trends, type LedgerTicket, type Trend } from '../../lib/analytics';
import StockChart from '../../components/StockChart';
import { ErrorMsg } from '../../components/ui';

type Window = 30 | 90;
type Grain = 'month' | 'week';

const num = (n: number) => Math.round(n).toLocaleString();
const pct = (p: number | null) => (p == null ? '—' : `${p > 0 ? '+' : ''}${Math.round(p * 100)}%`);

/**
 * Analytics: how much inventory moves, what's rising and falling, and the main inventory KPIs.
 * On screen only: the page hides itself when printed.
 */
export default function Analytics() {
  const { items, itemById, qty, warehouse, trucks, settings } = useData();
  const { openOrders, onOrder } = useOrders();
  const [tickets, setTickets] = useState<LedgerTicket[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [win, setWin] = useState<Window>(30);
  const [grain, setGrain] = useState<Grain>('month');
  const [metric, setMetric] = useState<'value' | 'units'>('value');

  useEffect(() => {
    (async () => {
      const all: LedgerTicket[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error: e } = await supabase.from('tickets')
          .select('id, type, status, created_at, from_location_id, to_location_id, reverses_ticket_id, ticket_lines(item_id, qty)')
          .order('created_at').range(from, from + 999);
        if (e) { setError(e.message); break; }
        all.push(...((data ?? []) as LedgerTicket[]));
        if (!data || data.length < 1000) break;
      }
      setTickets(all); setLoaded(true);
    })();
  }, []);

  const now = useMemo(() => new Date(), []);
  const cost = (id: string) => Number(itemById(id)?.unit_cost) || 0;
  const moves = useMemo(() => movements(tickets), [tickets]);
  const firstAt = moves.length ? moves.reduce((a, m) => (m.at < a ? m.at : a), moves[0].at) : null;
  const historyDays = firstAt ? Math.max(1, Math.round((now.getTime() - firstAt.getTime()) / DAY)) : 0;

  // ----- KPIs for the chosen window vs the window before it -----
  const k = useMemo(() => {
    const curFrom = new Date(now.getTime() - win * DAY);
    const prevFrom = new Date(now.getTime() - 2 * win * DAY);
    const sum = (bucket: 'out' | 'used' | 'received' | 'adjust', from: Date, to: Date) => {
      let u = 0; let v = 0;
      for (const [id, q] of perItem(moves, bucket, from, to)) { u += q; v += q * cost(id); }
      return { u, v };
    };
    const out = sum('out', curFrom, now); const outPrev = sum('out', prevFrom, curFrom);
    const rec = sum('received', curFrom, now); const recPrev = sum('received', prevFrom, curFrom);
    const used = sum('used', curFrom, now);
    const adj = sum('adjust', curFrom, now);

    let invValue = 0; let invUnits = 0; let whValue = 0;
    const active = items.filter((i) => i.active);
    for (const i of active) {
      const wh = qty(i.id, warehouse?.id);
      const tr = trucks.reduce((t, x) => t + qty(i.id, x.id), 0);
      invUnits += wh + tr; invValue += (wh + tr) * cost(i.id); whValue += wh * cost(i.id);
    }
    // Turnover: dollars moved out per year ÷ dollars on hand. Uses the days of history we actually have.
    const days = Math.min(win, historyDays || win);
    const outPerDay = days ? out.v / days : 0;
    const turnover = invValue > 0 ? (outPerDay * 365) / invValue : null;
    const daysOfSupply = outPerDay > 0 ? invValue / outPerDay : null;

    const lowItems = active.filter((i) => {
      if (i.strategy === 'job') return false;
      const rd = readiness(i);
      return rd.canCalc && qty(i.id, warehouse?.id) + (onOrder.get(i.id) ?? 0) <= minMax(i, settings).min;
    });
    const movedRecently = perItem(moves, 'out', new Date(now.getTime() - 90 * DAY), now);
    const stockouts = active.filter((i) => i.strategy !== 'job' && qty(i.id, warehouse?.id) <= 0 && (movedRecently.get(i.id) ?? 0) > 0);
    const deadWindow = Math.min(90, historyDays || 90);
    const dead = active
      .map((i) => ({ i, wh: qty(i.id, warehouse?.id), out: movedRecently.get(i.id) ?? 0 }))
      .filter((x) => x.wh > 0 && x.out <= 0)
      .map((x) => ({ ...x, value: x.wh * cost(x.i.id) }))
      .sort((a, b) => b.value - a.value);
    const openPoValue = openOrders.reduce((t, o) => t + o.lines.reduce((s, l) => s + Math.max(0, l.qty_ordered - l.qty_received) * (Number(l.unit_cost) || cost(l.item_id)), 0), 0);
    const noCost = active.filter((i) => !(Number(i.unit_cost) > 0)).length;
    return { out, outPrev, rec, recPrev, used, adj, invValue, invUnits, whValue, turnover, daysOfSupply, lowItems, stockouts, dead, deadWindow, openPoValue, noCost, activeCount: active.length };
  }, [moves, items, qty, warehouse, trucks, win, now, historyDays, onOrder, settings, openOrders]);

  // ----- Chart: moved out vs received, per month or week -----
  const chart = useMemo(() => {
    const ps = periods(grain, grain === 'month' ? 12 : 12, now);
    const out = series(moves, ps, 'out', cost);
    const rec = series(moves, ps, 'received', cost);
    // Drop leading periods before any history so the chart starts where the data does.
    const firstIdx = firstAt ? ps.findIndex((p) => p.end > firstAt) : ps.length - 1;
    return ps.slice(Math.max(0, firstIdx)).map((p, i) => ({ label: p.label, out: out[i + Math.max(0, firstIdx)], rec: rec[i + Math.max(0, firstIdx)] }));
  }, [moves, grain, now, firstAt]);

  const tr = useMemo(() => trends(moves, 'out', now, win), [moves, now, win]);

  // ----- Day-by-day value and spending, for the stock-style chart and the monthly table -----
  const daily = useMemo(() => {
    if (!firstAt) return [];
    let wh = 0; let tot = 0;
    for (const i of items) {
      const w = qty(i.id, warehouse?.id); const t = trucks.reduce((s, x) => s + qty(i.id, x.id), 0);
      wh += w * cost(i.id); tot += (w + t) * cost(i.id);
    }
    return dailyValues(tickets, warehouse?.id, new Date(firstAt.getTime() - DAY), now, { warehouse: wh, total: tot }, cost);
  }, [tickets, firstAt, items, qty, warehouse, trucks, now]);
  const months = useMemo(() => monthlySpend(daily).reverse(), [daily]);

  const top = useMemo(() => {
    const m = perItem(moves, 'out', new Date(now.getTime() - win * DAY), now);
    const total = [...m].reduce((t, [id, q]) => t + q * cost(id), 0);
    return { total, list: [...m].filter(([, q]) => q > 0).map(([id, q]) => ({ id, q, v: q * cost(id) })).sort((a, b) => b.v - a.v || b.q - a.q).slice(0, 12) };
  }, [moves, now, win]);

  const byCategory = useMemo(() => {
    const m = perItem(moves, 'out', new Date(now.getTime() - win * DAY), now);
    const c = new Map<string, number>();
    for (const [id, q] of m) { const cat = itemById(id)?.category || 'Uncategorized'; c.set(cat, (c.get(cat) ?? 0) + q * cost(id)); }
    return [...c].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [moves, now, win]);

  const name = (id: string) => itemById(id)?.name ?? 'Archived item';
  const sku = (id: string) => itemById(id)?.sku ?? '';

  return (
    <main className="page analytics">
      <div className="print-blocked">Analytics can’t be printed.</div>
      <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1>Analytics</h1>
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              {loaded ? (firstAt ? `History since ${firstAt.toLocaleDateString()} (${historyDays} days).` : 'No stock movement recorded yet.') : 'Loading the ledger…'} Dollar figures use each item’s current cost.
            </p>
          </div>
          <div className="chips" role="group" aria-label="Window">
            {([30, 90] as Window[]).map((w) => <button key={w} className="chip" aria-pressed={win === w} onClick={() => setWin(w)}>Last {w} days</button>)}
          </div>
        </div>
        <ErrorMsg error={error} />

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2>Spending vs warehouse value</h2>
          <StockChart points={daily} />
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>Spending by month</h2><div className="small muted">What was received, at cost, against the warehouse value at month end</div></div>
          <div className="tbl"><table>
            <thead><tr><th>Month</th><th className="num">Spent</th><th className="num">vs last month</th><th className="num">Warehouse value (month end)</th><th className="num">Spent ÷ warehouse</th></tr></thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.label}>
                  <td>{m.label}{m.start.getMonth() === now.getMonth() && m.start.getFullYear() === now.getFullYear() ? <span className="small muted"> · so far</span> : null}</td>
                  <td className="num mono" style={{ fontWeight: 700 }}>{money(m.spent)}</td>
                  <td className={`num mono ${m.change != null && m.change > 0 ? 'up' : m.change != null && m.change < 0 ? 'down' : ''}`}>{pct(m.change)}</td>
                  <td className="num mono">{money(m.endWarehouse)}</td>
                  <td className="num mono">{m.endWarehouse > 0 ? `${Math.round((m.spent / m.endWarehouse) * 100)}%` : '—'}</td>
                </tr>
              ))}
              {!months.length && <tr><td colSpan={5} className="muted">No deliveries recorded yet.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="kpis">
          <Kpi label="Moved out of the warehouse" value={money(k.out.v)} sub={`${num(k.out.u)} pcs · ${pct(pctChange(k.out.v, k.outPrev.v))} vs prior ${win} days`} tone={tone(pctChange(k.out.v, k.outPrev.v))} />
          <Kpi label="Spent (received at cost)" value={money(k.rec.v)} sub={`${num(k.rec.u)} pcs · ${pct(pctChange(k.rec.v, k.recPrev.v))} vs prior ${win} days`} />
          <Kpi label="Inventory on hand" value={money(k.invValue)} sub={`${num(k.invUnits)} pcs · warehouse ${money(k.whValue)}`} />
          <Kpi label="Turnover (per year)" value={k.turnover == null ? '—' : `${k.turnover.toFixed(1)}×`} sub={k.daysOfSupply == null ? 'Needs movement to calculate' : `≈ ${Math.round(k.daysOfSupply)} days of supply on hand`} />
          <Kpi label="At or below min" value={String(k.lowItems.length)} sub={<Link to="/inventory?tab=reorder">Open Reorder</Link>} tone={k.lowItems.length ? 'warn' : undefined} />
          <Kpi label="Out of stock (moving items)" value={String(k.stockouts.length)} sub={k.stockouts.slice(0, 2).map((i) => i.name).join(', ') || 'None'} tone={k.stockouts.length ? 'warn' : undefined} />
          <Kpi label={`Dead stock (no movement ${k.deadWindow}d)`} value={money(k.dead.reduce((t, d) => t + d.value, 0))} sub={`${k.dead.length} items sitting in the warehouse`} />
          <Kpi label="Count corrections" value={money(k.adj.v)} sub={`${num(k.adj.u)} pcs net · negative = shrink`} tone={k.adj.v < 0 ? 'warn' : undefined} />
          <Kpi label="Installed on jobs" value={money(k.used.v)} sub={`${num(k.used.u)} pcs · from closed jobs and shop builds`} />
          <Kpi label="On order (open POs)" value={money(k.openPoValue)} sub={`${openOrders.length} open order${openOrders.length === 1 ? '' : 's'}`} />
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <h2>Moved out vs spent</h2>
            <div className="row" style={{ gap: 8 }}>
              <div className="chips" role="group" aria-label="Grouping">
                <button className="chip" aria-pressed={grain === 'month'} onClick={() => setGrain('month')}>By month</button>
                <button className="chip" aria-pressed={grain === 'week'} onClick={() => setGrain('week')}>By week</button>
              </div>
              <div className="chips" role="group" aria-label="Measure">
                <button className="chip" aria-pressed={metric === 'value'} onClick={() => setMetric('value')}>$</button>
                <button className="chip" aria-pressed={metric === 'units'} onClick={() => setMetric('units')}>Pieces</button>
              </div>
            </div>
          </div>
          <Bars data={chart.map((c) => ({ label: c.label, a: c.out[metric], b: c.rec[metric] }))} fmt={metric === 'value' ? (v) => money(v) : num} aLabel="Moved out" bLabel="Spent (received)" />
          {chart.length <= 2 && <div className="small muted">Only {chart.length} {grain === 'month' ? 'month' : 'week'}{chart.length === 1 ? '' : 's'} of history so far. Month-over-month gets meaningful after 3–4 months.</div>}
        </section>

        <div className="grid2" style={{ alignItems: 'start' }}>
          <TrendTable title="Rising" hint={`Moved out, last ${win} days vs the ${win} before`} rows={tr.rising.slice(0, 10)} name={name} sku={sku} />
          <TrendTable title="Falling" hint={`Moved out, last ${win} days vs the ${win} before`} rows={tr.falling.slice(0, 10)} name={name} sku={sku} />
        </div>

        <div className="grid2" style={{ alignItems: 'start' }}>
          <section className="card flush">
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>Top movers</h2><div className="small muted">By dollars moved out, last {win} days</div></div>
            <div className="tbl"><table>
              <thead><tr><th>Item</th><th className="num">Pcs</th><th className="num">$</th><th className="num">Share</th></tr></thead>
              <tbody>
                {top.list.map((t) => <tr key={t.id}><td>{name(t.id)}<div className="small muted mono">{sku(t.id)}</div></td><td className="num mono">{num(t.q)}</td><td className="num mono">{money(t.v)}</td><td className="num mono">{top.total ? `${Math.round((t.v / top.total) * 100)}%` : '—'}</td></tr>)}
                {!top.list.length && <tr><td colSpan={4} className="muted">Nothing moved out in this window.</td></tr>}
              </tbody>
            </table></div>
          </section>
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h2>By category</h2>
            <div className="small muted">Dollars moved out, last {win} days</div>
            {byCategory.map(([cat, v]) => (
              <div key={cat} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 9rem) 1fr auto', gap: 8, alignItems: 'center' }}>
                <span className="small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cat}</span>
                <span style={{ height: 12, borderRadius: 3, background: 'var(--accent)', width: `${Math.max(2, (v / byCategory[0][1]) * 100)}%` }} />
                <span className="small mono">{money(v)}</span>
              </div>
            ))}
            {!byCategory.length && <div className="small muted">Nothing moved out in this window.</div>}
          </section>
        </div>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>Dead stock</h2><div className="small muted">In the warehouse with nothing moved out in the last {k.deadWindow} days, biggest dollars first</div></div>
          <div className="tbl"><table>
            <thead><tr><th>Item</th><th className="num">On hand</th><th className="num">$ tied up</th></tr></thead>
            <tbody>
              {k.dead.slice(0, 15).map((d) => <tr key={d.i.id}><td>{d.i.name}<div className="small muted mono">{d.i.sku}</div></td><td className="num mono">{num(d.wh)}</td><td className="num mono">{Number(d.i.unit_cost) > 0 ? money(d.value) : 'no cost'}</td></tr>)}
              {!k.dead.length && <tr><td colSpan={3} className="muted">Everything in the warehouse has moved recently.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card small muted" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <b style={{ color: 'var(--ink)' }}>How these are counted</b>
          <span>Moved out = loads to trucks + shop builds − returns to the warehouse. Installed = closed jobs + shop builds. Reversed tickets cancel out; pending and cancelled tickets don’t count.</span>
          <span>Spending = value of every delivery received, at each item’s current cost. Warehouse value is rebuilt day by day from the ledger, working back from what’s on hand today.</span>
          <span>Turnover = dollars moved out per year ÷ dollars on hand (warehouse + trucks). Days of supply = dollars on hand ÷ dollars moved out per day.</span>
          {k.noCost > 0 && <span>{k.noCost} of {k.activeCount} active items have no cost, so dollar figures run low. <Link to="/inventory-settings">Fill in prices</Link>.</span>}
        </section>
      </div>
    </main>
  );
}

function tone(p: number | null): 'up' | 'down' | undefined {
  if (p == null || Math.abs(p) < 0.005) return undefined;
  return p > 0 ? 'up' : 'down';
}

function Kpi({ label, value, sub, tone: t }: { label: string; value: string; sub?: React.ReactNode; tone?: 'up' | 'down' | 'warn' }) {
  return (
    <div className={`kpi${t ? ` kpi-${t}` : ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

function TrendTable({ title, hint, rows, name, sku }: { title: string; hint: string; rows: Trend[]; name: (id: string) => string; sku: (id: string) => string }) {
  return (
    <section className="card flush">
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>{title}</h2><div className="small muted">{hint}</div></div>
      <div className="tbl"><table>
        <thead><tr><th>Item</th><th className="num">Before</th><th className="num">Now</th><th className="num">Change</th></tr></thead>
        <tbody>
          {rows.map((r) => <tr key={r.item_id}><td>{name(r.item_id)}<div className="small muted mono">{sku(r.item_id)}</div></td><td className="num mono">{num(r.prev)}</td><td className="num mono">{num(r.now)}</td><td className="num mono" style={{ fontWeight: 700 }}>{r.change > 0 ? '+' : ''}{num(r.change)}{r.pct != null ? ` (${pct(r.pct)})` : ' (new)'}</td></tr>)}
          {!rows.length && <tr><td colSpan={4} className="muted">Nothing {title.toLowerCase()} yet. Needs two windows of history.</td></tr>}
        </tbody>
      </table></div>
    </section>
  );
}

/** Grouped bar chart (two series), plain SVG. */
function Bars({ data, fmt, aLabel, bLabel }: { data: { label: string; a: number; b: number }[]; fmt: (v: number) => string; aLabel: string; bLabel: string }) {
  const W = 760; const H = 240; const pad = { l: 56, r: 8, t: 18, b: 26 };
  const max = Math.max(1, ...data.flatMap((d) => [d.a, d.b]));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
  const gw = data.length ? iw / data.length : iw;
  const bw = Math.min(28, (gw - 10) / 2);
  const y = (v: number) => pad.t + ih - (Math.max(0, v) / top) * ih;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  return (
    <div>
      <div className="row small" style={{ gap: 16 }}>
        <span className="row" style={{ gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: 2, background: 'var(--accent)' }} />{aLabel}</span>
        <span className="row" style={{ gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: 2, background: '#e0913a' }} />{bLabel}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${aLabel} and ${bLabel} per period`} style={{ display: 'block', maxHeight: 300 }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{fmt(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = pad.l + gw * i + gw / 2;
          return (
            <g key={d.label}>
              <rect x={cx - bw - 1} y={y(d.a)} width={bw} height={pad.t + ih - y(d.a)} fill="var(--accent)" rx={2}><title>{`${d.label} · ${aLabel}: ${fmt(d.a)}`}</title></rect>
              <rect x={cx + 1} y={y(d.b)} width={bw} height={pad.t + ih - y(d.b)} fill="#e0913a" rx={2}><title>{`${d.label} · ${bLabel}: ${fmt(d.b)}`}</title></rect>
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">{d.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function niceStep(max: number) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
