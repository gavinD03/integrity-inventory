import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData } from '../../lib/data';
import { supabase } from '../../lib/supabase';
import { openQty, useOrders } from '../../lib/orders';
import { minMax } from '../../lib/calc';
import { readiness } from '../../lib/readiness';
import { money, ticketCode, TYPE_LABEL, when } from '../../lib/format';
import type { TicketType } from '../../lib/types';
import { DAY, dailyValues, forecast, usageRecommendations, yearOverYear, type Decision, type UsageRec, monthlySpend, movements, pctChange, perItem, periods, series, slowMovers, slowestMovers, spareAllowance, DEAD_STOCK_TARGET, totals, trends, valuePerItem, type LedgerTicket, type Trend } from '../../lib/analytics';
import { systemCost, useBuildBook } from '../../lib/build';
import StockChart from '../../components/StockChart';
import { ErrorMsg, Sheet } from '../../components/ui';

type Window = 90;
type Grain = 'month' | 'week';

const num = (n: number) => Math.round(n).toLocaleString();
const pct = (p: number | null) => (p == null ? '—' : `${p > 0 ? '+' : ''}${Math.round(p * 100)}%`);

/**
 * Analytics: how much inventory moves, what's rising and falling, and the main inventory KPIs.
 * On screen only: the page hides itself when printed.
 */
export default function Analytics() {
  const dataRef = useData();
  const { items, itemById, qty, warehouse, trucks, settings, refresh, locName } = dataRef;
  const { openOrders, onOrder } = useOrders();
  const [tickets, setTickets] = useState<LedgerTicket[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const win: Window = 90; // everything rolls on the last 90 days
  const [grain, setGrain] = useState<Grain>('week');
  const [metric, setMetric] = useState<'value' | 'units'>('value');
  const [show, setShow] = useState({ purchased: true, loaded: true, sold: true });
  const book = useBuildBook();
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [busyRec, setBusyRec] = useState<string | null>(null);
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const loadDecisions = async () => {
    const { data } = await supabase.from('forecast_decisions').select('item_id, decision, new_usage, decided_at').order('decided_at');
    setDecisions((data ?? []) as Decision[]);
  };
  useEffect(() => { loadDecisions(); }, []);

  // Count accuracy per completed audit (WERC "inventory count accuracy by location"): share of counted
  // item/location lines within tolerance. Tolerance by unit cost: $1.00 and under ±5%, $1.01–$5.00 ±1%, over $5 exact.
  type AuditAcc = { id: string; number: number; at: string; lines: number; exact: number; ok: number };
  type RawAudit = { id: string; number: number; completed_at: string; audit_counts: { item_id: string; expected: number; counted: number }[] };
  const [rawAudits, setRawAudits] = useState<RawAudit[]>([]);
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('audits').select('id, number, completed_at, audit_counts(item_id, expected, counted)').eq('status', 'completed').order('completed_at');
      setRawAudits((data ?? []) as RawAudit[]);
    })();
  }, []);
  const audits = useMemo<AuditAcc[]>(() => rawAudits.map((a) => {
    let exact = 0; let ok = 0;
    for (const c of a.audit_counts) {
      const exp = Number(c.expected); const got = Number(c.counted);
      if (got === exp) { exact++; ok++; continue; }
      const pctTol = countTolerancePct(Number(itemById(c.item_id)?.unit_cost) || 0);
      if (pctTol > 0 && Math.abs(got - exp) <= (pctTol / 100) * Math.abs(exp)) ok++;
    }
    return { id: a.id, number: a.number, at: a.completed_at, lines: a.audit_counts.length, exact, ok };
  }).filter((a) => a.lines > 0), [rawAudits, itemById]);

  useEffect(() => {
    (async () => {
      const all: LedgerTicket[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error: e } = await supabase.from('tickets')
          .select('id, number, type, status, created_at, job_ref, from_location_id, to_location_id, reverses_ticket_id, ticket_lines(item_id, qty, unit_cost)')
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
  const moves = useMemo(() => movements(tickets, new Set(trucks.map((t) => t.id))), [tickets, trucks]);
  const firstAt = moves.length ? moves.reduce((a, m) => (m.at < a ? m.at : a), moves[0].at) : null;
  const historyDays = firstAt ? Math.max(1, Math.round((now.getTime() - firstAt.getTime()) / DAY)) : 0;

  // ----- KPIs for the chosen window vs the window before it -----
  const k = useMemo(() => {
    const curFrom = new Date(now.getTime() - win * DAY);
    const prevFrom = new Date(now.getTime() - 2 * win * DAY);
    const T = (bucket: 'purchased' | 'loaded' | 'sold' | 'out' | 'adjust', from: Date, to: Date) => totals(moves, bucket, from, to, cost);
    const out = T('out', curFrom, now);
    const loaded = T('loaded', curFrom, now); const loadedPrev = T('loaded', prevFrom, curFrom);
    const rec = T('purchased', curFrom, now); const recPrev = T('purchased', prevFrom, curFrom);
    const used = T('sold', curFrom, now); const usedPrev = T('sold', prevFrom, curFrom);
    const adj = T('adjust', curFrom, now);
    const unpricedMoved = out.unpriced + rec.unpriced + used.unpriced + loaded.unpriced;

    let invValue = 0; let invUnits = 0; let whValue = 0;
    const active = items.filter((i) => i.active);
    for (const i of active) {
      const wh = qty(i.id, warehouse?.id);
      const tr = trucks.reduce((t, x) => t + qty(i.id, x.id), 0);
      invUnits += wh + tr; invValue += (wh + tr) * cost(i.id); whValue += wh * cost(i.id);
    }
    // Turnover: dollars moved out per year ÷ dollars on hand. Uses the days of history we actually have.
    const days = Math.min(win, historyDays || win);
    const outPerDay = days ? out.v / days : 0; // at what the stock cost when it moved
    const turnover = invValue > 0 ? (outPerDay * 365) / invValue : null;
    const daysOfSupply = outPerDay > 0 ? invValue / outPerDay : null;

    const lowItems = active.filter((i) => {
      if (i.strategy === 'job') return false;
      const rd = readiness(i);
      return rd.canCalc && qty(i.id, warehouse?.id) + (onOrder.get(i.id) ?? 0) <= minMax(i, settings).min;
    });
    const movedRecently = perItem(moves, 'out', new Date(now.getTime() - 90 * DAY), now);
    const stockouts = active.filter((i) => i.strategy !== 'job' && qty(i.id, warehouse?.id) <= 0 && (movedRecently.get(i.id) ?? 0) > 0);
    // Dead stock: in the warehouse, at least 90 days of history, nothing moved out in those 90 days.
    const slow = slowMovers(moves, now, 90, (id) => qty(id, warehouse?.id), active.map((i) => i.id))
      .map((x) => ({ ...x, i: itemById(x.item_id)!, value: x.onHand * cost(x.item_id) }))
      .sort((a, b) => a.moved - b.moved || b.value - a.value);
    const dead = slow.filter((x) => x.moved <= 0);
    const openPoValue = openOrders.reduce((t, o) => t + o.lines.reduce((s, l) => s + openQty(l) * (Number(l.unit_cost) || cost(l.item_id)), 0), 0);
    const noCost = active.filter((i) => !(Number(i.unit_cost) > 0)).length;
    // Missing prices that matter: unpriced items that are on hand or moved in the last 90 days.
    const moved90 = new Map<string, number>();
    for (const m of moves) if (m.at >= new Date(now.getTime() - 90 * DAY) && m.bucket !== 'out') moved90.set(m.item_id, (moved90.get(m.item_id) ?? 0) + Math.abs(m.qty));
    const priceGaps = active
      .filter((i) => !(Number(i.unit_cost) > 0))
      .map((i) => ({ i, onHand: qty(i.id, warehouse?.id) + trucks.reduce((t, x) => t + qty(i.id, x.id), 0), moved: moved90.get(i.id) ?? 0 }))
      .filter((x) => x.onHand > 0 || x.moved > 0)
      .sort((a, b) => b.moved + b.onHand - (a.moved + a.onHand));
    return { out, loaded, loadedPrev, rec, recPrev, used, usedPrev, adj, unpricedMoved, priceGaps, invValue, invUnits, whValue, turnover, daysOfSupply, lowItems, stockouts, dead, slow, openPoValue, noCost, activeCount: active.length };
  }, [moves, items, qty, warehouse, trucks, win, now, historyDays, onOrder, settings, openOrders]);

  // ----- Chart: purchased vs moved out vs sold, per month or week -----
  const chart = useMemo(() => {
    const ps = periods(grain, grain === 'week' ? 13 : 4, now).filter((p) => p.end > new Date(now.getTime() - 90 * DAY));
    const firstIdx = Math.max(0, firstAt ? ps.findIndex((p) => p.end > firstAt) : ps.length - 1);
    const pick = (b: 'purchased' | 'loaded' | 'sold') => series(moves, ps, b, cost).slice(firstIdx);
    return { labels: ps.slice(firstIdx).map((p) => p.label), purchased: pick('purchased'), loaded: pick('loaded'), sold: pick('sold') };
  }, [moves, grain, now, firstAt]);

  // Rising/falling compare two equal windows: 90 days each once there's 180 days of history, half the history until then.
  const trendDays = Math.min(win, Math.max(7, Math.floor(historyDays / 2)));
  const tr = useMemo(() => trends(moves, 'out', now, trendDays), [moves, now, trendDays]);

  // Slowest movers over the history there is (up to 90 days), with the dollars sitting and when each last went out.
  const slowDays = Math.min(90, Math.max(1, historyDays));
  const slowest = useMemo(() => slowestMovers(moves, now, slowDays, (id) => qty(id, warehouse?.id), items.filter((i) => i.active && i.strategy !== 'job').map((i) => i.id))
    .map((x) => ({ ...x, i: itemById(x.item_id)!, value: x.onHand * cost(x.item_id) }))
    .sort((a, b) => a.perDay - b.perDay || b.value - a.value),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [moves, now, slowDays, items, qty, warehouse]);
  const stillCash = slowest.filter((x) => x.moved <= 0).reduce((t, x) => t + x.value, 0);

  // Dead stock: items with nothing out in the window. The first few pieces of each count as spares
  // (fewer the pricier it is); only the pieces past that allowance count as dead.
  const deadStock = useMemo(() => {
    const rows = slowest.filter((x) => x.moved <= 0).map((x) => {
      const c = cost(x.item_id); const allow = spareAllowance(c);
      const over = Math.max(0, x.onHand - allow);
      return { ...x, c, allow, over, spare$: Math.min(x.onHand, allow) * c, dead$: over * c };
    }).sort((a, b) => b.dead$ - a.dead$ || b.spare$ - a.spare$);
    const dead$ = rows.reduce((t, r) => t + r.dead$, 0);
    const spare$ = rows.reduce((t, r) => t + r.spare$, 0);
    const unpriced = rows.filter((r) => !(r.c > 0)).length;
    return { rows, dead$, spare$, unpriced };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slowest]);
  const deadPct = k.whValue > 0 ? deadStock.dead$ / k.whValue : null;
  const provisional = historyDays < 90;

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
    const from = new Date(now.getTime() - win * DAY);
    const m = perItem(moves, 'out', from, now);
    const val = valuePerItem(moves, 'out', from, now, cost);
    const total = [...val.values()].reduce((t, v) => t + v, 0);
    return { total, list: [...m].filter(([, q]) => q > 0).map(([id, q]) => ({ id, q, v: val.get(id) ?? 0 })).sort((a, b) => b.v - a.v || b.q - a.q).slice(0, 12) };
  }, [moves, now, win]);

  const byCategory = useMemo(() => {
    const m = valuePerItem(moves, 'out', new Date(now.getTime() - win * DAY), now, cost);
    const c = new Map<string, number>();
    for (const [id, v] of m) { const cat = itemById(id)?.category || 'Uncategorized'; c.set(cat, (c.get(cat) ?? 0) + v); }
    return [...c].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [moves, now, win]);

  const sysCosts = useMemo(() => {
    const byId = new Map(book.components.map((c) => [c.id, c]));
    return book.systems.filter((x) => x.active).map((x) => ({ x, ...systemCost(x, byId, itemById) })).sort((a, b) => b.total - a.total);
  }, [book.systems, book.components, itemById]);
  // ----- Forecast: straight-line usage from the last 90 days (or the history there is) -----
  const fc = useMemo(() => {
    const rows = forecast(moves, now, 90, (id) => {
      const it = itemById(id);
      return { warehouse: qty(id, warehouse?.id), onOrder: onOrder.get(id) ?? 0, leadDays: Number(it?.lead_days) || 0 };
    }).filter((r) => itemById(r.item_id)?.active === true && itemById(r.item_id)?.strategy !== 'job');
    const next30Value = rows.reduce((t, r) => t + r.next30 * cost(r.item_id), 0);
    const toBuy = rows.reduce((t, r) => t + Math.max(0, r.next30 - r.available) * cost(r.item_id), 0);
    const soon = new Date(now.getTime() + 7 * DAY);
    const orderSoon = rows.filter((r) => r.orderBy && r.orderBy <= soon);
    return { rows: [...rows].sort((a, b) => (a.orderBy?.getTime() ?? Infinity) - (b.orderBy?.getTime() ?? Infinity)), next30Value, toBuy, orderSoon };
  }, [moves, now, qty, warehouse, onOrder, itemById]);
  const target = Number(settings.turnover_target) || 6;
  const accTarget = Number(settings.accuracy_target) || 98;
  // Audits with too few lines to mean anything are shown but don't count as the latest score.
  const scored = audits.filter((a) => a.lines >= 10);
  const lastAcc = scored.length ? scored[scored.length - 1] : null;
  const accPct = (a: AuditAcc) => (100 * a.ok) / a.lines;
  const accBand = (p: number) => (p >= 99.9 ? 'Best-in-class' : p >= 98 ? 'Good' : p >= 95 ? 'Acceptable' : 'At risk');
  async function editAccTarget() {
    const v = window.prompt('Count accuracy to aim for, in % of counted lines that match exactly (industry: 95% acceptable, 98–99% good, 99.9% best-in-class):', String(accTarget));
    if (v == null) return;
    const n = Number(v);
    if (!(n > 0 && n <= 100)) { setError('Target must be between 0 and 100%.'); return; }
    const { error: e } = await supabase.from('app_settings').update({ accuracy_target: n }).eq('id', 1);
    if (e) setError(e.message); else await refresh();
  }
  async function editTarget() {
    const v = window.prompt('Inventory turns per year to aim for (HVAC/plumbing contractors benchmark around 6; your min/max settings plan for about 10):', String(target));
    if (v == null) return;
    const n = Number(v);
    if (!(n > 0 && n <= 52)) { setError('Target must be between 0 and 52 turns a year.'); return; }
    const { error: e } = await supabase.from('app_settings').update({ turnover_target: n }).eq('id', 1);
    if (e) setError(e.message); else await refresh();
  }
  const yoy = useMemo(() => ({
    purchased: yearOverYear(moves, 'purchased', now, cost, firstAt),
    loaded: yearOverYear(moves, 'loaded', now, cost, firstAt),
    sold: yearOverYear(moves, 'sold', now, cost, firstAt),
  }), [moves, now, firstAt]);
  const recs = useMemo(() => usageRecommendations(moves, now, items, decisions), [moves, now, items, decisions]);
  async function decide(list: UsageRec[], decision: 'approved' | 'declined') {
    setBusyRec(list.length === 1 ? list[0].item_id : 'all'); setError(null); setRecMsg(null);
    try {
      for (const r of list) {
        const { error: e } = await supabase.rpc('decide_forecast', { p_item: r.item_id, p_decision: decision, p_usage: r.recommended, p_sd: r.sd });
        if (e) throw new Error(e.message);
      }
      await Promise.all([loadDecisions(), refresh()]);
      setRecMsg(decision === 'approved'
        ? `${list.length === 1 ? itemById(list[0].item_id)?.name ?? 'Item' : `${list.length} items`} updated. Min/max now follow the new usage, so Reorder picks up anything that's low.`
        : `${list.length === 1 ? itemById(list[0].item_id)?.name ?? 'Item' : `${list.length} recommendations`} declined. ${list.length === 1 ? 'It' : 'They'} won't come back unless usage moves another 25%.`);
    } catch (e) { setError((e as Error).message); }
    setBusyRec(null);
  }
  const name = (id: string) => itemById(id)?.name ?? 'Archived item';

  // ----- Carrying value: which items tie up the most money on hand -----
  const [carryIn, setCarryIn] = useState({ wh: true, tk: true });
  const carrying = useMemo(() => {
    const rows = items.filter((i) => i.active).map((i) => {
      const wh = qty(i.id, warehouse?.id);
      const tk = trucks.reduce((t, x) => t + qty(i.id, x.id), 0);
      const c = cost(i.id);
      return { i, wh, tk, c, v: ((carryIn.wh ? wh : 0) + (carryIn.tk ? tk : 0)) * c };
    }).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
    const total = rows.reduce((t, x) => t + x.v, 0);
    let run = 0;
    const withShare = rows.map((x) => { run += x.v; return { ...x, share: total ? x.v / total : 0, cum: total ? run / total : 0 }; });
    const top = withShare.slice(0, 15);
    const for80 = withShare.findIndex((x) => x.cum >= 0.8) + 1;
    // Fixed totals, whatever is ticked: warehouse, each truck, all trucks, both.
    let whV = 0; const perTruck = trucks.map((t) => ({ t, v: 0 }));
    for (const i of items) {
      if (!i.active) continue;
      const c = cost(i.id); if (!c) continue;
      whV += qty(i.id, warehouse?.id) * c;
      perTruck.forEach((p) => { p.v += qty(i.id, p.t.id) * c; });
    }
    const tkV = perTruck.reduce((t, p) => t + p.v, 0);
    return { top, total, count: rows.length, for80, whV, tkV, perTruck };
  }, [items, qty, warehouse, trucks, carryIn]);

  // ----- Ticket value: what each kind of stock move was worth, last 90 days -----
  const ticketValue = useMemo(() => {
    const from = new Date(now.getTime() - win * DAY);
    const byType = new Map<string, { n: number; v: number; est: boolean }>();
    const list: { t: LedgerTicket; v: number; est: boolean }[] = [];
    for (const t of tickets) {
      if (t.status !== 'applied' || new Date(t.created_at) < from) continue;
      let v = 0; let est = false;
      for (const l of t.ticket_lines ?? []) {
        const c = Number(l.unit_cost) > 0 ? Number(l.unit_cost) : cost(l.item_id);
        if (!(Number(l.unit_cost) > 0)) est = true;
        v += Math.abs(Number(l.qty)) * c;
      }
      const row = byType.get(t.type) ?? { n: 0, v: 0, est: false };
      row.n += 1; row.v += v; row.est ||= est; byType.set(t.type, row);
      list.push({ t, v, est });
    }
    const rows = [...byType].map(([type, r]) => ({ type, ...r })).sort((a, b) => b.v - a.v);
    return { rows, total: rows.reduce((s, r) => s + r.v, 0), count: rows.reduce((s, r) => s + r.n, 0), top: list.sort((a, b) => b.v - a.v).slice(0, 10) };
  }, [tickets, now, win]);

  const [typeSel, setTypeSel] = useState<string | null>(null);
  const [openTicket, setOpenTicket] = useState<LedgerTicket | null>(null);
  const [ticketMeta, setTicketMeta] = useState<{ note: string | null; by: string | null; confirmedAt: string | null } | null>(null);
  async function showTicket(t: LedgerTicket) {
    setOpenTicket(t); setTicketMeta(null);
    const { data } = await supabase.from('tickets').select('note, created_by, confirmed_at').eq('id', t.id).maybeSingle();
    let by: string | null = null;
    if (data?.created_by) {
      const { data: p } = await supabase.from('profiles').select('full_name, email').eq('id', data.created_by).maybeSingle();
      by = p?.full_name || p?.email || null;
    }
    setTicketMeta({ note: data?.note ?? null, by, confirmedAt: data?.confirmed_at ?? null });
  }
  const ticketList = useMemo(() => {
    if (!typeSel) return ticketValue.top;
    const from = new Date(now.getTime() - win * DAY);
    return tickets.filter((t) => t.status === 'applied' && t.type === typeSel && new Date(t.created_at) >= from)
      .map((t) => {
        let v = 0; let est = false;
        for (const l of t.ticket_lines ?? []) { const c = Number(l.unit_cost) > 0 ? Number(l.unit_cost) : cost(l.item_id); if (!(Number(l.unit_cost) > 0)) est = true; v += Math.abs(Number(l.qty)) * c; }
        return { t, v, est };
      }).sort((a, b) => b.t.created_at.localeCompare(a.t.created_at));
  }, [typeSel, ticketValue, tickets, now, win]);

  // ----- Run analysis: one prioritized list of what to do, built from everything on this page -----
  type Action = { level: 'act' | 'fix' | 'watch'; title: string; detail?: string; items?: string[]; link?: { to: string; label: string } };
  const [report, setReport] = useState<{ at: Date; actions: Action[] } | null>(null);
  const [running, setRunning] = useState(false);
  async function runAnalysis() {
    setRunning(true); setError(null);
    try {
      const since = new Date(now.getTime() - win * DAY).toISOString();
      const { data: shortData, error: se } = await supabase.from('purchase_order_lines')
        .select('item_id, qty_short, unit_cost, short_at, po:purchase_orders(number, supplier_id)')
        .gt('qty_short', 0).gte('short_at', since);
      if (se) throw new Error(se.message);
      const { supplierName } = dataRef;
      const A: Action[] = [];
      if (fc.orderSoon.length) A.push({ level: 'act', title: `Order ${fc.orderSoon.length} item${fc.orderSoon.length === 1 ? '' : 's'} within 7 days`,
        detail: 'At the current usage these run out before a new order would arrive.',
        items: fc.orderSoon.slice(0, 8).map((r) => `${name(r.item_id)} · order by ${r.orderBy?.toLocaleDateString()}`), link: { to: '/inventory?tab=reorder', label: 'Open Reorder' } });
      if (k.stockouts.length) A.push({ level: 'act', title: `${k.stockouts.length} moving item${k.stockouts.length === 1 ? ' is' : 's are'} out of stock in the warehouse`,
        items: k.stockouts.slice(0, 8).map((i) => i.name), link: { to: '/inventory?tab=reorder', label: 'Open Reorder' } });
      const stale = openOrders.filter((o) => now.getTime() - new Date(o.created_at).getTime() > 14 * DAY && o.lines.some((l) => openQty(l) > 0));
      if (stale.length) A.push({ level: 'act', title: `${stale.length} open order${stale.length === 1 ? ' is' : 's are'} more than 14 days old`,
        detail: 'Chase the supplier, or close short what isn\'t coming so Reorder sees the real picture.',
        items: stale.slice(0, 8).map((o) => `PO-${String(o.number).padStart(4, '0')} · ${o.lines.reduce((t, l) => t + openQty(l), 0)} pcs still expected · ${Math.round((now.getTime() - new Date(o.created_at).getTime()) / DAY)} days`),
        link: { to: '/inventory?tab=receive', label: 'Open Receive' } });
      const bySup = new Map<string, { lines: number; pcs: number; v: number }>();
      for (const l of (shortData ?? []) as unknown as { item_id: string; qty_short: number; unit_cost: number | null; po: { number: number; supplier_id: string | null } | null }[]) {
        const key = l.po?.supplier_id ?? '';
        const r = bySup.get(key) ?? { lines: 0, pcs: 0, v: 0 };
        r.lines += 1; r.pcs += Number(l.qty_short); r.v += Number(l.qty_short) * (Number(l.unit_cost) || cost(l.item_id)); bySup.set(key, r);
      }
      if (bySup.size) A.push({ level: 'watch', title: 'Suppliers shorted deliveries in the last 90 days',
        detail: 'Closed short on receiving. Check you weren\'t billed for them.',
        items: [...bySup].sort((a, b) => b[1].v - a[1].v).map(([sid, r]) => `${sid ? supplierName(sid) : 'No supplier'} · ${r.lines} line${r.lines === 1 ? '' : 's'}, ${num(r.pcs)} pcs, ${money(r.v)}`) });
      if (recs.length) A.push({ level: 'fix', title: `${recs.length} item${recs.length === 1 ? '\'s' : 's\''} usage changed more than 20%`,
        detail: 'Approve the new rates in Recommendations below so min/max and Reorder follow real usage.' });
      if (k.priceGaps.length) A.push({ level: 'fix', title: `${k.priceGaps.length} item${k.priceGaps.length === 1 ? '' : 's'} with stock or movement ${k.priceGaps.length === 1 ? 'has' : 'have'} no price`,
        detail: 'Every dollar figure here is low until these are priced.', items: k.priceGaps.slice(0, 8).map((g) => g.i.name), link: { to: '/inventory-settings', label: 'Fix prices' } });
      if (k.adj.v < 0) {
        const adjVal = valuePerItem(moves, 'adjust', new Date(now.getTime() - win * DAY), now, cost);
        const worst = [...adjVal].filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]).slice(0, 6);
        A.push({ level: 'watch', title: `Count corrections lost ${money(-k.adj.v)} in ${win} days`,
          detail: 'Recount these first and check how they leave the warehouse.', items: worst.map(([id, v]) => `${name(id)} · ${money(v)}`), link: { to: '/audits', label: 'Start an audit' } });
      }
      if (lastAcc && accPct(lastAcc) < accTarget) A.push({ level: accPct(lastAcc) < 95 ? 'act' : 'watch',
        title: `Count accuracy ${accPct(lastAcc).toFixed(1)}%, under the ${accTarget}% target`,
        detail: `Audit #${lastAcc.number}: ${lastAcc.lines - lastAcc.ok} of ${lastAcc.lines} counted lines were outside tolerance. Industry: under 95% is at risk, 98%+ is good.`,
        link: { to: '/audits', label: 'Open audits' } });
      if (k.dead.length) {
        const dv = k.dead.reduce((t, d) => t + d.value, 0);
        A.push({ level: 'watch', title: `${money(dv)} in dead stock (${k.dead.length} item${k.dead.length === 1 ? '' : 's'}, nothing out in 90 days)`,
          detail: 'Use it, return it, or stop reordering it.', items: k.dead.slice(0, 8).map((d) => `${d.i.name} · ${num(d.onHand)} on hand · ${money(d.value)}`) });
      }
      if (k.turnover != null && k.turnover < target * 0.8) A.push({ level: 'watch', title: `Turnover ${k.turnover.toFixed(1)}× a year, under the ${target}× target`,
        detail: 'Too much money sits on the shelf. Lower max on slow movers and clear dead stock.' });
      const rising = tr.rising.slice(0, 5);
      if (rising.length) A.push({ level: 'watch', title: 'Rising fastest (moved out, last 90 days vs the 90 before)',
        detail: 'Make sure min/max keeps up.', items: rising.map((r) => `${name(r.item_id)} · ${num(r.prev)} → ${num(r.now)} pcs`) });
      setReport({ at: new Date(), actions: A });
    } catch (e) { setError((e as Error).message); }
    setRunning(false);
  }
  const sku = (id: string) => itemById(id)?.sku ?? '';

  return (
    <main className="page analytics">
      <div className="print-blocked">Analytics can’t be printed.</div>
      <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1>Analytics</h1>
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              {loaded ? (firstAt ? `History since ${firstAt.toLocaleDateString()} (${historyDays} days).` : 'No stock movement recorded yet.') : 'Loading the ledger…'} Warehouse value at today’s prices; purchases, moved-out and sold at what the stock cost.
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <span className="pill grey" title="Every figure covers the last 90 days and moves forward each day">Rolling 90 days</span>
            <button className="btn primary" disabled={!loaded || running} onClick={runAnalysis}>{running ? 'Analyzing…' : report ? 'Run again' : 'Run analysis'}</button>
          </div>
        </div>
        <ErrorMsg error={error} />

        {report && (
          <section className="card flush">
            <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div><h2>What to do</h2><div className="small muted">Built from the last {win} days at {report.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Most urgent first.</div></div>
              <button className="btn sm" onClick={() => setReport(null)}>Hide</button>
            </div>
            {report.actions.length === 0 && <div style={{ padding: 16 }} className="muted">Nothing needs attention. Stock, orders, prices and counts all look in line.</div>}
            {report.actions.map((a, idx) => (
              <div key={idx} style={{ padding: '12px 16px', borderBottom: '1px solid var(--line-2)', display: 'flex', gap: 12 }}>
                <span className={`pill ${a.level === 'act' ? 'warn' : a.level === 'fix' ? 'dark-pill' : 'grey'}`} style={{ alignSelf: 'flex-start', minWidth: 54, textAlign: 'center' }}>{a.level === 'act' ? 'Act' : a.level === 'fix' ? 'Fix' : 'Watch'}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{idx + 1}. {a.title}</div>
                  {a.detail && <div className="small muted" style={{ marginTop: 2 }}>{a.detail}</div>}
                  {a.items && a.items.length > 0 && <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>{a.items.map((x) => <li key={x}>{x}</li>)}</ul>}
                </div>
                {a.link && <Link className="btn sm" to={a.link.to} style={{ alignSelf: 'flex-start' }}>{a.link.label}</Link>}
              </div>
            ))}
          </section>
        )}

        {(k.priceGaps.length > 0 || k.unpricedMoved > 0) && (
          <section className="price-flag" role="alert">
            <div className="price-flag-head">
              <span className="price-flag-icon" aria-hidden>!</span>
              <div>
                <div className="price-flag-title">{k.priceGaps.length} item{k.priceGaps.length === 1 ? '' : 's'} with stock or recent movement {k.priceGaps.length === 1 ? 'has' : 'have'} no price. Every dollar figure on this page is too low.</div>
                <div className="small">{k.unpricedMoved > 0 ? `${num(k.unpricedMoved)} pieces moved in the last ${win} days counted as $0. ` : ''}{k.noCost} of {k.activeCount} active items have no price in total. Prices are the main thing these numbers depend on.</div>
              </div>
              <Link className="btn sm" to="/inventory-settings" style={{ marginLeft: 'auto' }}>Fix prices</Link>
            </div>
            <div className="price-flag-list">
              {k.priceGaps.slice(0, 12).map((g) => (
                <Link key={g.i.id} to={`/items/${g.i.id}`} className="price-flag-item">
                  <span>{g.i.name}</span>
                  <span className="mono small">{[g.onHand > 0 ? `${num(g.onHand)} on hand` : '', g.moved > 0 ? `${num(g.moved)} moved` : ''].filter(Boolean).join(' · ')}</span>
                </Link>
              ))}
              {k.priceGaps.length > 12 && <span className="small">+ {k.priceGaps.length - 12} more</span>}
            </div>
          </section>
        )}

        <section className="card flush">
          <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <h2>Recommendations {recs.length > 0 && <span className="pill warn" style={{ marginLeft: 6 }}>{recs.length}</span>}</h2>
              <div className="small muted">Monthly usage from the last 90 days of real movement, where it’s 20%+ off what the item says. Approve to update the item; its min/max and reorder point follow.</div>
            </div>
            {recs.length > 1 && (
              <div className="row" style={{ gap: 8 }}>
                <button className="btn sm" disabled={!!busyRec} onClick={() => decide(recs, 'declined')}>Decline all</button>
                <button className="btn sm primary" disabled={!!busyRec} onClick={() => decide(recs, 'approved')}>{busyRec === 'all' ? 'Saving…' : `Approve all ${recs.length}`}</button>
              </div>
            )}
          </div>
          {recMsg && <div className="ok-msg" style={{ margin: '10px 16px 0' }}>{recMsg}</div>}
          <div className="tbl"><table>
            <thead><tr><th>Item</th><th className="num">Usage now</th><th className="num">Recommended</th><th className="num">Min / max now → after</th><th>Based on</th><th></th></tr></thead>
            <tbody>
              {recs.map((r) => {
                const it = itemById(r.item_id)!;
                const before = minMax(it, settings);
                const after = minMax({ ...it, monthly_usage: r.recommended, usage_sd: r.sd }, settings);
                const up = r.recommended > r.current;
                return (
                  <tr key={r.item_id}>
                    <td>{it.name}<div className="small muted mono">{it.sku}</div></td>
                    <td className="num mono">{r.current ? `${r.current}/mo` : <span style={{ color: 'var(--warn)', fontWeight: 700 }}>not set</span>}</td>
                    <td className="num mono" style={{ fontWeight: 800 }}><span className={up ? 'up' : 'down'}>{up ? '▲' : '▼'}</span> {r.recommended}/mo</td>
                    <td className="num mono">{before.overridden || after.overridden ? <span className="small muted">manual min/max kept</span> : `${before.min}/${before.max} → ${after.min}/${after.max}`}</td>
                    <td className="small">{num(r.moved)} pcs in {r.basisDays} days · <span className={r.confidence === 'low' ? 'down' : r.confidence === 'good' ? 'up' : ''}>{r.confidence === 'low' ? 'low confidence' : r.confidence === 'medium' ? 'medium confidence' : 'good confidence'}</span></td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <button className="btn sm" disabled={!!busyRec} onClick={() => decide([r], 'declined')}>Decline</button>{' '}
                      <button className="btn sm primary" disabled={!!busyRec} onClick={() => decide([r], 'approved')}>{busyRec === r.item_id ? 'Saving…' : 'Approve'}</button>
                    </td>
                  </tr>
                );
              })}
              {!recs.length && <tr><td colSpan={6} className="muted">Nothing to review. Every moving item’s usage matches the last 90 days within 20%.</td></tr>}
            </tbody>
          </table></div>
        </section>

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
          <Kpi label="Moved out (loaded on trucks)" value={money(k.loaded.v)} sub={`${num(k.loaded.u)} pcs · ${pct(pctChange(k.loaded.v, k.loadedPrev.v))} vs prior ${win} days`} tone={tone(pctChange(k.loaded.v, k.loadedPrev.v))} />
          <Kpi label="Moved in (purchased)" value={money(k.rec.v)} sub={`${num(k.rec.u)} pcs · ${pct(pctChange(k.rec.v, k.recPrev.v))} vs prior ${win} days`} />
          <Kpi label="Inventory on hand" value={money(k.invValue)} sub={`${num(k.invUnits)} pcs · warehouse ${money(k.whValue)}`} />
          <Kpi label={`Turnover (per year) · target ${target}×`} value={k.turnover == null ? '—' : `${k.turnover.toFixed(1)}×`}
            tone={k.turnover == null ? undefined : k.turnover >= target ? 'up' : 'warn'}
            sub={<>{k.turnover == null ? 'Needs movement to calculate' : `${k.turnover >= target ? 'On target' : `Below target (${Math.round(365 / target)} days of supply)`} · ≈ ${Math.round(k.daysOfSupply ?? 0)} days on hand`} · <button className="linklike" onClick={editTarget}>change target</button></>} />
          <Kpi label="At or below min" value={String(k.lowItems.length)} sub={<Link to="/inventory?tab=reorder">Open Reorder</Link>} tone={k.lowItems.length ? 'warn' : undefined} />
          <Kpi label="Out of stock (moving items)" value={String(k.stockouts.length)} sub={k.stockouts.slice(0, 2).map((i) => i.name).join(', ') || 'None'} tone={k.stockouts.length ? 'warn' : undefined} />
          <Kpi label={`Dead stock${provisional ? ' (provisional)' : ''} · target ${Math.round(DEAD_STOCK_TARGET * 100)}%`}
            value={deadPct == null ? '—' : `${(deadPct * 100).toFixed(1)}%`}
            tone={deadPct != null && deadPct > DEAD_STOCK_TARGET ? 'warn' : undefined}
            sub={<>{money(deadStock.dead$)} of {money(k.whValue)} warehouse value · {money(deadStock.spare$)} held as spares{deadStock.unpriced ? ` · ${deadStock.unpriced} unpriced` : ''}{provisional ? ` · not moved in ${slowDays} days; true 90-day number from ${firstAt ? new Date(firstAt.getTime() + 90 * DAY).toLocaleDateString() : '—'}` : ''}</>} />
          <Kpi label={`Count accuracy · target ${accTarget}%`} value={lastAcc ? `${accPct(lastAcc).toFixed(1)}%` : '—'}
            tone={lastAcc ? (accPct(lastAcc) >= accTarget ? 'up' : 'warn') : undefined}
            sub={<>{lastAcc ? `Audit #${lastAcc.number}: ${lastAcc.ok} of ${lastAcc.lines} lines within tolerance (${lastAcc.exact} exact) · ${accBand(accPct(lastAcc))}` : 'Complete an audit to measure'} · <button className="linklike" onClick={editAccTarget}>change target</button></>} />
          <Kpi label="Count corrections" value={money(k.adj.v)} sub={`${num(k.adj.u)} pcs net · negative = shrink`} tone={k.adj.v < 0 ? 'warn' : undefined} />
          <Kpi label="Sold (used on jobs)" value={money(k.used.v)} sub={`${num(k.used.u)} pcs · ${pct(pctChange(k.used.v, k.usedPrev.v))} vs prior ${win} days`} />
          <Kpi label="On order (open POs)" value={money(k.openPoValue)} sub={`${openOrders.length} open order${openOrders.length === 1 ? '' : 's'}`} />
        </section>

        {audits.length > 0 && (
          <section className="card flush">
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
              <h2>Count accuracy vs industry</h2>
              <div className="small muted">Share of counted lines (item at a location) within tolerance, per completed audit. Tolerance by unit cost: $1.00 and under ±5%, $1.01–$5.00 ±1%, over $5.00 and unpriced items exact. Industry: under 95% at risk, 95–98% acceptable, 98–99%+ good, 99.9% best-in-class (WERC DC Measures). Your target: {accTarget}%.</div>
            </div>
            <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(() => {
                const lo = Math.max(0, Math.floor((Math.min(...audits.map(accPct), 95) - 5) / 10) * 10);
                const x = (p: number) => `${((p - lo) / (100 - lo)) * 100}%`;
                const marks: [number, string, string][] = [[95, '95% risk line', '#b42318'], [accTarget, `${accTarget}% target`, '#1e7a45'], [99.9, '99.9% best', '#2f5597']];
                return (
                  <>
                    <div style={{ position: 'relative', height: 18, marginLeft: 110 }} aria-hidden="true">
                      {marks.map(([p, t, c]) => <span key={t} className="small" style={{ position: 'absolute', left: x(p), transform: 'translateX(-50%)', color: c, fontWeight: 700, whiteSpace: 'nowrap', fontSize: 11 }}>{t}</span>)}
                    </div>
                    {audits.map((a) => {
                      const p = accPct(a);
                      return (
                        <div key={a.id} className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
                          <div className="small" style={{ width: 100, flex: 'none' }}>#{a.number} · {new Date(a.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{a.lines < 10 ? <span className="muted"> (small)</span> : null}</div>
                          <div style={{ position: 'relative', flex: 1, height: 22, background: 'var(--line-2, #eeede8)', borderRadius: 4 }}>
                            <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: x(Math.max(lo, p)), background: p >= accTarget ? '#1e7a45' : p >= 95 ? '#c2621a' : '#b42318', borderRadius: 4, opacity: a.lines < 10 ? 0.45 : 1 }} />
                            {marks.map(([m, t, c]) => <div key={t} style={{ position: 'absolute', left: x(m), top: -2, bottom: -2, width: 2, background: c }} />)}
                          </div>
                          <div className="small mono" style={{ width: 190, flex: 'none', textAlign: 'right' }} title={`${a.exact} exact`}>{p.toFixed(1)}% · {a.ok}/{a.lines} <span className="muted">({a.exact} exact)</span></div>
                        </div>
                      );
                    })}
                    {lastAcc && accPct(lastAcc) < accTarget && (
                      <div className="small" style={{ marginTop: 4 }}>
                        To hit {accTarget}% on a {lastAcc.lines}-line count, no more than {Math.floor(lastAcc.lines * (1 - accTarget / 100))} line{Math.floor(lastAcc.lines * (1 - accTarget / 100)) === 1 ? '' : 's'} can be off. Audit #{lastAcc.number} had {lastAcc.lines - lastAcc.ok} outside tolerance.
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </section>
        )}

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <h2>Where the money sits <span className="small muted" style={{ fontWeight: 400 }}>· on hand now</span></h2>
              <div className="row" style={{ gap: 14 }}>
                {([['wh', 'Warehouse'], ['tk', 'Trucks']] as const).map(([key, label]) => (
                  <label key={key} className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input type="checkbox" checked={carryIn[key]} onChange={(e) => setCarryIn({ ...carryIn, [key]: e.target.checked })} style={{ width: 18, height: 18 }} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div className="kpis" style={{ margin: '10px 0' }}>
              <button type="button" className="kpi" onClick={() => setCarryIn({ wh: true, tk: false })} style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', outline: carryIn.wh && !carryIn.tk ? '2px solid var(--accent)' : undefined }}>
                <div className="kpi-label">Warehouse only</div><div className="kpi-value">{money(carrying.whV)}</div>
              </button>
              <button type="button" className="kpi" onClick={() => setCarryIn({ wh: false, tk: true })} style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', outline: !carryIn.wh && carryIn.tk ? '2px solid var(--accent)' : undefined }}>
                <div className="kpi-label">Trucks only</div><div className="kpi-value">{money(carrying.tkV)}</div>
                <div className="kpi-sub small muted">{carrying.perTruck.map((p) => `${p.t.name} ${money(p.v)}`).join(' · ') || 'No trucks'}</div>
              </button>
              <button type="button" className="kpi" onClick={() => setCarryIn({ wh: true, tk: true })} style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', outline: carryIn.wh && carryIn.tk ? '2px solid var(--accent)' : undefined }}>
                <div className="kpi-label">Both</div><div className="kpi-value">{money(carrying.whV + carrying.tkV)}</div>
              </button>
            </div>
            <div className="small muted">{!carryIn.wh && !carryIn.tk ? 'Tick Warehouse, Trucks, or both.' : <>{money(carrying.total)} across {num(carrying.count)} priced items {carryIn.wh && carryIn.tk ? 'in the warehouse and on trucks' : carryIn.wh ? 'in the warehouse' : 'on trucks'}, at today's prices.</>}{carrying.for80 > 0 ? ` ${carrying.for80} item${carrying.for80 === 1 ? ' holds' : 's hold'} 80% of it.` : ''}</div>
          </div>
          <div className="tbl"><table>
            <thead><tr><th>Item</th>{carryIn.wh && <th className="num">Warehouse</th>}{carryIn.tk && <th className="num">Trucks</th>}<th className="num">Unit cost</th><th className="num">Value</th><th className="num">Share</th></tr></thead>
            <tbody>
              {carrying.top.map((x) => (
                <tr key={x.i.id}>
                  <td><Link to={`/items/${x.i.id}`}>{x.i.name}</Link> <span className="small muted mono">{x.i.sku}</span></td>
                  {carryIn.wh && <td className="num">{num(x.wh)}</td>}
                  {carryIn.tk && <td className="num">{num(x.tk)}</td>}
                  <td className="num">{money(x.c)}</td>
                  <td className="num"><b>{money(x.v)}</b></td>
                  <td className="num">{Math.round(x.share * 100)}%</td>
                </tr>
              ))}
              {!carrying.top.length && <tr><td colSpan={6} className="muted">Nothing priced on hand.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <h2>Ticket value <span className="small muted" style={{ fontWeight: 400 }}>· last {win} days</span></h2>
            <div className="small muted">{num(ticketValue.count)} tickets worth {money(ticketValue.total)} in stock moved, at what each piece cost when it moved. * = some lines had no recorded cost and use today's price.</div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))' }}>
            <div className="tbl"><table>
              <thead><tr><th>Type</th><th className="num">Tickets</th><th className="num">Value</th><th className="num">Avg</th></tr></thead>
              <tbody>
                {ticketValue.rows.map((r) => (
                  <tr key={r.type} onClick={() => setTypeSel(typeSel === r.type ? null : r.type)} style={{ cursor: 'pointer', background: typeSel === r.type ? 'var(--accent-soft, #eef3fb)' : undefined }} title="Show these tickets"><td>{typeSel === r.type ? '▸ ' : ''}<u>{TYPE_LABEL[r.type as TicketType] ?? r.type}</u></td><td className="num">{num(r.n)}</td><td className="num">{money(r.v)}{r.est ? '*' : ''}</td><td className="num">{money(r.n ? r.v / r.n : 0)}</td></tr>
                ))}
                {!ticketValue.rows.length && <tr><td colSpan={4} className="muted">No tickets in the last {win} days.</td></tr>}
              </tbody>
            </table></div>
            <div className="tbl"><table>
              <thead><tr><th>{typeSel ? <>{TYPE_LABEL[typeSel as TicketType] ?? typeSel} tickets, newest first <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => setTypeSel(null)}>Show biggest</button></> : 'Biggest tickets · tap a type to list it'}</th><th>When</th><th className="num">Value</th></tr></thead>
              <tbody>
                {ticketList.map(({ t, v, est }) => (
                  <tr key={t.id} onClick={() => showTicket(t)} style={{ cursor: 'pointer' }} title="Open ticket">
                    <td><span className="mono" style={{ textDecoration: 'underline' }}>{t.number != null ? ticketCode({ type: t.type as TicketType, number: t.number }) : t.type}</span> <span className="small muted">{TYPE_LABEL[t.type as TicketType] ?? t.type}{t.job_ref ? ` · ${t.job_ref}` : ''}</span></td>
                    <td className="small">{when(t.created_at)}</td>
                    <td className="num">{money(v)}{est ? '*' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div><h2>Forecast: next 30 days</h2><div className="small muted">Straight-line usage from the last 90 days (or all the history there is, {historyDays} days so far). It sharpens as history builds; no seasonality yet.</div></div>
            <div className="kpis">
              <Kpi label="Projected to move out" value={money(fc.next30Value)} sub="next 30 days, at today’s prices" />
              <Kpi label="Projected to buy to keep up" value={money(fc.toBuy)} sub="usage beyond warehouse + on order" />
              <Kpi label="Order within 7 days" value={String(fc.orderSoon.length)} sub={fc.orderSoon.slice(0, 2).map((r) => name(r.item_id)).join(', ') || 'Nothing urgent'} tone={fc.orderSoon.length ? 'warn' : undefined} />
            </div>
          </div>
          <div className="tbl"><table>
            <thead><tr><th>Item</th><th className="num">Per week</th><th className="num">Have + on order</th><th className="num">Runs out</th><th className="num">Order by</th></tr></thead>
            <tbody>
              {fc.rows.slice(0, 15).map((r) => {
                const late = r.orderBy && r.orderBy <= new Date(now.getTime() + 7 * DAY);
                return (
                  <tr key={r.item_id}>
                    <td>{name(r.item_id)}<div className="small muted mono">{sku(r.item_id)}</div></td>
                    <td className="num mono">{(r.perDay * 7).toFixed(r.perDay * 7 < 10 ? 1 : 0)}</td>
                    <td className="num mono">{num(r.available)}</td>
                    <td className="num mono">{r.runsOut ? (r.daysLeft! < 1 ? 'Now' : `${Math.round(r.daysLeft!)}d · ${r.runsOut.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`) : '—'}</td>
                    <td className="num mono" style={late ? { color: 'var(--warn)', fontWeight: 800 } : undefined}>{r.orderBy ? (r.orderBy <= now ? 'Overdue' : r.orderBy.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })) : '—'}</td>
                  </tr>
                );
              })}
              {!fc.rows.length && <tr><td colSpan={5} className="muted">Nothing has moved out yet to forecast from.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <h2>Purchased vs moved out vs sold <span className="small muted" style={{ fontWeight: 400 }}>· last 90 days</span></h2>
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
          <div className="chips" role="group" aria-label="Series">
            {([['purchased', 'Moved in (purchased)'], ['loaded', 'Moved out (loaded on truck)'], ['sold', 'Sold (used on job)']] as const).map(([key, label]) => (
              <button key={key} className="chip" aria-pressed={show[key]} onClick={() => setShow({ ...show, [key]: !show[key] })}>
                <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 6, background: SERIES_COLOR[key] }} />{label}
              </button>
            ))}
          </div>
          <Bars labels={chart.labels} fmt={metric === 'value' ? (v) => money(v) : num}
            series={(['purchased', 'loaded', 'sold'] as const).filter((key) => show[key]).map((key) => ({ label: SERIES_LABEL[key], color: SERIES_COLOR[key], values: chart[key].map((p) => p[metric]) }))} />
          {(() => { const miss = (['purchased', 'loaded', 'sold'] as const).reduce((t, key) => t + chart[key].reduce((s2, p) => s2 + p.unpriced, 0), 0);
            return metric === 'value' && miss > 0 ? <div className="err small"><b>{num(miss)} pieces in this chart have no price and count as $0.</b> <Link to="/inventory-settings">Fix prices</Link></div> : null; })()}
          {chart.labels.length <= 2 && <div className="small muted">Only {chart.labels.length} {grain === 'month' ? 'month' : 'week'}{chart.labels.length === 1 ? '' : 's'} of history so far. Month-over-month gets meaningful after 3–4 months.</div>}
        </section>

        <div className="grid2" style={{ alignItems: 'start' }}>
          <TrendTable title="Rising" hint={`Pieces moved out, last ${trendDays} days vs the ${trendDays} before${trendDays < win ? ` (half the ${historyDays} days of history; grows to ${win})` : ''}`} rows={tr.rising.slice(0, 10)} name={name} sku={sku} />
          <TrendTable title="Falling" hint={`Pieces moved out, last ${trendDays} days vs the ${trendDays} before${trendDays < win ? ` (half the ${historyDays} days of history; grows to ${win})` : ''}`} rows={tr.falling.slice(0, 10)} name={name} sku={sku} />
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
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}><h2>System costs</h2><div className="small muted">What each system pulls from stock, at today’s prices. Verify parts come installed on the head and are never bought again, so they aren’t in the cost.</div></div>
          <div className="tbl"><table>
            <thead><tr><th>System</th><th className="num">System cost</th><th className="num">On the head already (not counted)</th><th>Missing prices</th></tr></thead>
            <tbody>
              {sysCosts.map((c) => (
                <tr key={c.x.id}>
                  <td><span className="mono" style={{ fontWeight: 700 }}>{c.x.code}</span><div className="small muted">{c.x.name}</div></td>
                  <td className="num mono" style={{ fontWeight: 700 }}>{money(c.total)}</td>
                  <td className="num mono muted">{money(c.onHead)}</td>
                  <td className="small">{c.missing.length ? <span style={{ color: 'var(--warn)', fontWeight: 700 }}>{c.missing.length} part{c.missing.length === 1 ? '' : 's'}: {c.missing.slice(0, 3).map(name).join(', ')}{c.missing.length > 3 ? '…' : ''}</span> : <span className="muted">All priced</span>}</td>
                </tr>
              ))}
              {!sysCosts.length && <tr><td colSpan={4} className="muted">No active systems yet.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <h2>Dead stock · spare check <span className="small muted" style={{ fontWeight: 400 }}>· nothing out in {slowDays} days</span></h2>
            <div className="small muted">Each unmoved item keeps a few pieces as spares: 1 at $500+, 2 at $250–499, 3 at $100–249, 4 at $25–99, 5 at $10–24, 6 under $10. Pieces past that count as dead. Dead: <b>{money(deadStock.dead$)}</b>{deadPct != null ? ` (${(deadPct * 100).toFixed(1)}% of warehouse value, target ${Math.round(DEAD_STOCK_TARGET * 100)}%)` : ''} · spares: {money(deadStock.spare$)}.</div>
          </div>
          <div className="tbl"><table>
            <thead><tr><th>Item</th><th className="num">Unit cost</th><th className="num">On hand</th><th className="num">Spares allowed</th><th>Check</th><th className="num">Dead $</th></tr></thead>
            <tbody>
              {deadStock.rows.map((d) => (
                <tr key={d.item_id}>
                  <td><Link to={`/items/${d.item_id}`}>{d.i.name}</Link><div className="small muted mono">{d.i.sku}</div></td>
                  <td className="num mono">{d.c > 0 ? money(d.c) : 'no cost'}</td>
                  <td className="num mono">{num(d.onHand)}</td>
                  <td className="num mono">{d.allow}</td>
                  <td>{d.over > 0 ? <span className="pill warn">{num(d.over)} over</span> : <span className="pill grey">Within spares</span>}</td>
                  <td className="num mono" style={d.dead$ > 0 ? { fontWeight: 700 } : { color: 'var(--muted)' }}>{money(d.dead$)}</td>
                </tr>
              ))}
              {!deadStock.rows.length && <tr><td colSpan={6} className="muted">Everything in the warehouse has gone out at least once in this window.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <h2>Slowest movers <span className="small muted" style={{ fontWeight: 400 }}>· last {slowDays} days</span></h2>
            <div className="small muted">Everything in the warehouse, slowest first (pieces out per day tracked), then most dollars sitting. {money(stillCash)} is in items that haven't gone out once{slowDays < 90 ? `. Only ${slowDays} days of history: some of these are spares or seasonal, not dead` : ''}.</div>
          </div>
          <div className="tbl"><table>
            <thead><tr><th>Item</th><th className="num">Moved out</th><th className="num">Per month</th><th className="num">Last out</th><th className="num">On hand</th><th className="num">$ tied up</th></tr></thead>
            <tbody>
              {slowest.slice(0, 25).map((d) => (
                <tr key={d.item_id}>
                  <td><Link to={`/items/${d.item_id}`}>{d.i.name}</Link><div className="small muted mono">{d.i.sku}</div></td>
                  <td className="num mono" style={d.moved <= 0 ? { color: 'var(--warn)', fontWeight: 800 } : undefined}>{num(d.moved)}</td>
                  <td className="num mono">{d.moved > 0 ? (d.perDay * 30).toFixed(1) : '0'}</td>
                  <td className="num mono">{d.lastOut ? `${Math.round((now.getTime() - d.lastOut.getTime()) / DAY)}d ago` : <span style={{ color: 'var(--warn)', fontWeight: 700 }}>never</span>}</td>
                  <td className="num mono">{num(d.onHand)}</td>
                  <td className="num mono">{Number(d.i.unit_cost) > 0 ? money(d.value) : 'no cost'}</td>
                </tr>
              ))}
              {!slowest.length && <tr><td colSpan={6} className="muted">Nothing in the warehouse.</td></tr>}
            </tbody>
          </table></div>
        </section>

        <section className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <h2>Year over year</h2>
            <div className="small muted">Each month against the same month last year, and a 3-month forecast: same month last year × the growth of the last 12 months over the 12 before. This is the model that catches seasons.</div>
          </div>
          {!yoy.loaded.ready ? (
            <div className="small" style={{ padding: 16 }}>
              Needs 13 months of history. It switches on by itself around <b>{yoy.loaded.readyOn?.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) ?? 'next year'}</b>. Until then the 90-day forecast above is the best estimate.
            </div>
          ) : (
            <>
              <div className="tbl"><table>
                <thead><tr><th>Month</th><th className="num">Purchased</th><th className="num">vs last year</th><th className="num">Moved out</th><th className="num">vs last year</th><th className="num">Sold</th><th className="num">vs last year</th></tr></thead>
                <tbody>
                  {yoy.loaded.months.slice().reverse().map((m, i, arr) => {
                    const j = arr.length - 1 - i;
                    const P = yoy.purchased.months[j]; const S = yoy.sold.months[j];
                    const cell = (x: typeof m) => <><td className="num mono">{money(x.thisYear)}</td><td className={`num mono ${x.change != null && x.change > 0 ? 'up' : x.change != null && x.change < 0 ? 'down' : ''}`}>{pct(x.change)}</td></>;
                    return <tr key={m.label}><td>{m.label}</td>{cell(P)}{cell(m)}{cell(S)}</tr>;
                  })}
                </tbody>
              </table></div>
              <div className="kpis" style={{ padding: 16 }}>
                {yoy.loaded.next.map((n, i) => (
                  <Kpi key={n.label} label={`Forecast ${n.label}`} value={money(n.forecast)} sub={`moved out · purchased ≈ ${money(yoy.purchased.next[i]?.forecast ?? 0)} · last year ${money(n.lastYear)}`} />
                ))}
                <Kpi label="12-month growth (moved out)" value={pct(yoy.loaded.growth == null ? null : yoy.loaded.growth - 1)} sub={`${money(yoy.loaded.trailing12)} vs ${money(yoy.loaded.prior12 ?? 0)} the year before`} />
              </div>
            </>
          )}
        </section>

        {openTicket && (() => {
          const t = openTicket;
          const lines = (t.ticket_lines ?? []).map((l) => {
            const c = Number(l.unit_cost) > 0 ? Number(l.unit_cost) : cost(l.item_id);
            return { ...l, c, est: !(Number(l.unit_cost) > 0), v: Math.abs(Number(l.qty)) * c };
          });
          const total = lines.reduce((s2, l) => s2 + l.v, 0);
          return (
            <Sheet title={t.number != null ? ticketCode({ type: t.type as TicketType, number: t.number }) : 'Ticket'} sub={`${TYPE_LABEL[t.type as TicketType] ?? t.type} · ${new Date(t.created_at).toLocaleString()}`} onClose={() => setOpenTicket(null)}
              foot={<button className="btn" onClick={() => setOpenTicket(null)}>Close</button>}>
              <div className="small" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px' }}>
                <span className="muted">From</span><span>{t.from_location_id ? locName(t.from_location_id) : t.type === 'receive' ? 'Supplier' : '—'}</span>
                <span className="muted">To</span><span>{t.to_location_id ? locName(t.to_location_id) : t.type === 'job' ? 'Customer job' : '—'}</span>
                {t.job_ref && <><span className="muted">Job</span><span>{t.job_ref}</span></>}
                <span className="muted">By</span><span>{ticketMeta ? ticketMeta.by ?? '—' : '…'}</span>
                {ticketMeta?.note && <><span className="muted">Note</span><span style={{ whiteSpace: 'pre-wrap' }}>{ticketMeta.note}</span></>}
                <span className="muted">Status</span><span>{t.status}</span>
              </div>
              <div className="tbl" style={{ marginTop: 12 }}><table>
                <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Value</th></tr></thead>
                <tbody>
                  {lines.map((l, idx) => (
                    <tr key={idx}>
                      <td><Link to={`/items/${l.item_id}`}>{name(l.item_id)}</Link> <span className="small muted mono">{sku(l.item_id)}</span></td>
                      <td className="num">{num(Number(l.qty))}</td>
                      <td className="num">{money(l.c)}{l.est ? '*' : ''}</td>
                      <td className="num">{money(l.v)}</td>
                    </tr>
                  ))}
                  <tr><td><b>Total</b></td><td className="num">{num(lines.reduce((s2, l) => s2 + Math.abs(Number(l.qty)), 0))}</td><td /><td className="num"><b>{money(total)}</b></td></tr>
                </tbody>
              </table></div>
              {lines.some((l) => l.est) && <div className="small muted">* No cost was recorded when it moved; today's price is used.</div>}
            </Sheet>
          );
        })()}

        <section className="card small muted" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <b style={{ color: 'var(--ink)' }}>How these are counted</b>
          <span>Moved in = deliveries received. Moved out = loaded on trucks − returns from trucks. Sold = used on jobs (closed jobs + shop builds). Turnover and dead stock use everything that left the warehouse (loads + shop builds − returns). Reversed tickets cancel out; pending and cancelled tickets don’t count.</span>
          <span>Pricing: purchases are valued at what was paid, and anything that moved out or sold at its purchase price, both recorded on the ticket when it moved. Warehouse value always uses today’s price, rebuilt day by day from the ledger back from what’s on hand now. Moves from before price recording started use today’s price.</span>
          <span>Turnover target: HVAC and plumbing contractors are benchmarked around 6 turns a year; the median small business turns 3–5. Your min/max (30–45 days of supply) plans for about 10. Turnover = dollars moved out per year ÷ dollars on hand (warehouse + trucks). Days of supply = dollars on hand ÷ dollars moved out per day.</span>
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

const SERIES_COLOR = { purchased: '#e0913a', loaded: '#075fcd', sold: '#182152' } as const;
const SERIES_LABEL = { purchased: 'Moved in (purchased)', loaded: 'Moved out (loaded on truck)', sold: 'Sold (used on job)' } as const;

/** Grouped bar chart, any number of series, plain SVG. */
function Bars({ labels, series: ss, fmt }: { labels: string[]; series: { label: string; color: string; values: number[] }[]; fmt: (v: number) => string }) {
  const W = 760; const H = 240; const pad = { l: 60, r: 8, t: 18, b: 26 };
  const max = Math.max(1, ...ss.flatMap((x) => x.values));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
  const gw = labels.length ? iw / labels.length : iw;
  const n = Math.max(1, ss.length);
  const bw = Math.min(26, (gw - 12) / n);
  const y = (v: number) => pad.t + ih - (Math.max(0, v) / top) * ih;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  if (!ss.length) return <div className="small muted">Pick at least one series above.</div>;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={ss.map((x) => x.label).join(', ') + ' per period'} style={{ display: 'block', maxHeight: 300 }}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
          <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{fmt(t)}</text>
        </g>
      ))}
      {labels.map((lab, i) => {
        const cx = pad.l + gw * i + gw / 2;
        const x0 = cx - (n * bw + (n - 1) * 2) / 2;
        return (
          <g key={lab}>
            {ss.map((x, j) => (
              <rect key={x.label} x={x0 + j * (bw + 2)} y={y(x.values[i] ?? 0)} width={bw} height={pad.t + ih - y(x.values[i] ?? 0)} fill={x.color} rx={2}>
                <title>{`${lab} · ${x.label}: ${fmt(x.values[i] ?? 0)}`}</title>
              </rect>
            ))}
            <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">{lab}</text>
          </g>
        );
      })}
    </svg>
  );
}

function niceStep(max: number) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Count tolerance (± % of the expected count) by unit cost: $1.00 and under ±5%, $1.01–$5.00 ±1%, over $5.00 exact.
 *  Unpriced items ($0) must match exactly, so missing prices can't buy tolerance. */
export function countTolerancePct(unitCost: number): number {
  if (!(unitCost > 0)) return 0;
  if (unitCost <= 1) return 5;
  if (unitCost <= 5) return 1;
  return 0;
}
