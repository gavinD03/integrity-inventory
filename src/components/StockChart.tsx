import { useMemo, useRef, useState } from 'react';
import type { DayPoint } from '../lib/analytics';
import { money } from '../lib/format';

type Key = 'warehouse' | 'total' | 'spentCum';
const SERIES: { key: Key; label: string; color: string; dash?: string }[] = [
  { key: 'warehouse', label: 'Warehouse value', color: 'var(--accent)' },
  { key: 'total', label: 'All inventory (incl. trucks)', color: '#56625c', dash: '5 4' },
  { key: 'spentCum', label: 'Total spent (received)', color: '#d1701f' },
];
const RANGES = [
  { id: '1M', days: 31 }, { id: '3M', days: 92 }, { id: '6M', days: 183 }, { id: '1Y', days: 366 }, { id: 'All', days: Infinity },
] as const;

/** Stock-market style line chart: range buttons, crosshair readout, change over the range. */
export default function StockChart({ points }: { points: DayPoint[] }) {
  const [range, setRange] = useState<(typeof RANGES)[number]['id']>('3M'); // rolling 90 days by default
  const [on, setOn] = useState<Record<Key, boolean>>({ warehouse: true, total: false, spentCum: true });
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const pts = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    if (!Number.isFinite(days) || points.length <= days) return points;
    const cut = points.slice(points.length - days);
    // Spending restarts at 0 at the start of the range so the line shows spend within the range.
    const base = points[points.length - days - 1]?.spentCum ?? 0;
    return cut.map((p) => ({ ...p, spentCum: p.spentCum - base }));
  }, [points, range]);

  const W = 820; const H = 300; const pad = { l: 64, r: 16, t: 14, b: 28 };
  const shown = SERIES.filter((s) => on[s.key]);
  const max = Math.max(1, ...pts.flatMap((p) => shown.map((s) => p[s.key])));
  const min = Math.min(0, ...pts.flatMap((p) => shown.map((s) => p[s.key])));
  const step = niceStep((max - min) || 1);
  const top = Math.ceil(max / step) * step; const bottom = Math.floor(min / step) * step;
  const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (pts.length > 1 ? (i / (pts.length - 1)) * iw : iw / 2);
  const y = (v: number) => pad.t + ih - ((v - bottom) / (top - bottom || 1)) * ih;
  const path = (k: Key) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const ticks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step);
  const xTicks = pts.length ? [...new Set([0, Math.floor((pts.length - 1) / 3), Math.floor(((pts.length - 1) * 2) / 3), pts.length - 1])] : [];

  const at = hover ?? pts.length - 1;
  const cur = pts[at];
  const first = pts[0];

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r || pts.length < 2) return;
    const fx = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((fx - pad.l) / iw) * (pts.length - 1));
    setHover(Math.max(0, Math.min(pts.length - 1, i)));
  }

  if (!pts.length) return <div className="small muted">No history yet.</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 10 }}>
        <div className="stock-readout">
          {shown.map((s) => {
            const v = cur?.[s.key] ?? 0; const v0 = s.key === 'spentCum' ? 0 : first?.[s.key] ?? 0;
            const d = v - v0; const p = v0 ? d / Math.abs(v0) : null;
            return (
              <div key={s.key}>
                <div className="small" style={{ color: s.color, fontWeight: 700 }}>{s.label}</div>
                <div className="stock-big">{money(v)}</div>
                {s.key === 'spentCum'
                  ? <div className="small muted">spent {hover == null ? 'in this range' : `through ${cur.day.toLocaleDateString()}`}</div>
                  : <div className={`small ${d > 0 ? 'up' : d < 0 ? 'down' : 'muted'}`}>{d >= 0 ? '▲' : '▼'} {money(Math.abs(d))}{p != null ? ` (${p >= 0 ? '+' : ''}${(p * 100).toFixed(1)}%)` : ''} <span className="muted">{hover == null ? 'over range' : `since ${first.day.toLocaleDateString()}`}</span></div>}
              </div>
            );
          })}
        </div>
        <div className="chips" role="group" aria-label="Range">
          {RANGES.map((r) => <button key={r.id} className="chip" aria-pressed={range === r.id} onClick={() => { setRange(r.id); setHover(null); }}>{r.id}</button>)}
        </div>
      </div>

      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Inventory value and spending over time"
        style={{ display: 'block', touchAction: 'pan-y' }} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{money(t)}</text>
          </g>
        ))}
        {xTicks.map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'} fontSize={11} fill="var(--muted)">{pts[i].day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text>)}
        {on.warehouse && <path d={`${path('warehouse')}L${x(pts.length - 1)},${y(bottom)}L${x(0)},${y(bottom)}Z`} fill="var(--accent)" opacity={0.08} />}
        {shown.map((s) => <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2.2} strokeDasharray={s.dash} strokeLinejoin="round" />)}
        {hover != null && (
          <g>
            <line x1={x(at)} x2={x(at)} y1={pad.t} y2={pad.t + ih} stroke="var(--ink)" strokeWidth={1} strokeDasharray="3 3" />
            {shown.map((s) => <circle key={s.key} cx={x(at)} cy={y(cur[s.key])} r={4} fill="var(--surface)" stroke={s.color} strokeWidth={2} />)}
            <text x={Math.min(Math.max(x(at), pad.l + 40), W - pad.r - 40)} y={pad.t + 10} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--ink)">{cur.day.toLocaleDateString()}</text>
          </g>
        )}
      </svg>

      <div className="row small" style={{ gap: 14, flexWrap: 'wrap' }}>
        {SERIES.map((s) => (
          <label key={s.key} className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={on[s.key]} onChange={(e) => setOn({ ...on, [s.key]: e.target.checked })} />
            <span style={{ width: 16, height: 3, background: s.color, display: 'inline-block' }} />{s.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function niceStep(span: number) {
  const raw = span / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
