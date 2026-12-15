// Inventory analytics from the ticket ledger. Pure functions so they can be tested.
//
// Buckets (pieces, signed):
//   purchased = deliveries received (moved in)
//   loaded    = loaded onto trucks, minus returns from trucks
//   sold      = used on jobs: closed jobs and shop builds
//   out       = everything that left the warehouse: loads + shop builds − returns (for turnover, trends, dead stock)
//   adjust    = count corrections (negative = shrink / loss, positive = found)
// A reversal counts as the negative of the ticket it reverses. Pending or cancelled tickets don't count.
// Each piece carries the cost recorded when it moved (what was paid / its purchase price).

export type LedgerTicket = {
  id: string;
  type: string;
  status: string;
  created_at: string;
  from_location_id: string | null;
  to_location_id: string | null;
  reverses_ticket_id: string | null;
  number?: number;
  job_ref?: string | null;
  ticket_lines: { item_id: string; qty: number; unit_cost?: number | null }[];
};

export type Bucket = 'purchased' | 'loaded' | 'sold' | 'out' | 'adjust';
export type Movement = { item_id: string; at: Date; bucket: Bucket; qty: number; cost: number | null };

/**
 * truckIds: when given, a job ticket that doesn't come off a truck (Scan job pulls straight from the warehouse)
 * also counts as stock leaving the warehouse ('out').
 */
export function movements(tickets: LedgerTicket[], truckIds?: Set<string>): Movement[] {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const out: Movement[] = [];
  for (const t of tickets) {
    if (t.status !== 'applied') continue;
    let type = t.type;
    let sign = 1;
    let src = t;
    if (t.type === 'reverse') {
      const orig = t.reverses_ticket_id ? byId.get(t.reverses_ticket_id) : undefined;
      if (!orig) continue;
      type = orig.type; sign = -1; src = orig;
    }
    const at = new Date(t.created_at);
    for (const l of t.ticket_lines ?? []) {
      const q = Number(l.qty) * sign;
      if (!q) continue;
      const cost = l.unit_cost != null && Number(l.unit_cost) > 0 ? Number(l.unit_cost) : null;
      const push = (bucket: Bucket, qty: number) => out.push({ item_id: l.item_id, at, bucket, qty, cost });
      if (type === 'load') { push('loaded', q); push('out', q); }
      else if (type === 'build') { push('out', q); push('sold', q); }
      else if (type === 'return') {
        if (src.from_location_id) { push('loaded', -q); push('out', -q); } // back from a truck
        else { push('out', -q); push('sold', -q); }                         // swapped-out part back from a shop build
      }
      else if (type === 'job') {
        push('sold', q);
        if (truckIds && src.from_location_id && !truckIds.has(src.from_location_id)) push('out', q);
      }
      else if (type === 'receive') push('purchased', q);
      else if (type === 'adjust') push('adjust', src.to_location_id ? q : -q);
    }
  }
  return out;
}

/** Dollar value of a movement: the cost recorded when it moved, else today's price (estimated), else nothing. */
export function valueOf(m: Movement, current: (id: string) => number): { value: number; priced: 'paid' | 'estimated' | 'none' } {
  if (m.cost != null) return { value: m.qty * m.cost, priced: 'paid' };
  const c = current(m.item_id);
  return c > 0 ? { value: m.qty * c, priced: 'estimated' } : { value: 0, priced: 'none' };
}

export const DAY = 86_400_000;

/** Monday 00:00 of the week containing d (local time). */
export function weekStart(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7;
  x.setDate(x.getDate() - dow);
  return x;
}

export type Period = { key: string; label: string; start: Date; end: Date };

/** The last n months (or weeks), oldest first, ending with the current one. */
export function periods(kind: 'month' | 'week', n: number, now = new Date()): Period[] {
  const list: Period[] = [];
  for (let k = n - 1; k >= 0; k--) {
    if (kind === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth() - k, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      list.push({ key: `${start.getFullYear()}-${start.getMonth() + 1}`, label: start.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }), start, end });
    } else {
      const start = weekStart(new Date(now.getTime() - k * 7 * DAY));
      const end = new Date(start.getTime() + 7 * DAY);
      list.push({ key: start.toISOString().slice(0, 10), label: start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), start, end });
    }
  }
  return list;
}

/** Sum of a bucket per period, in pieces and dollars (recorded cost), with pieces that had no price. */
export function series(moves: Movement[], ps: Period[], bucket: Bucket, cost: (id: string) => number) {
  return ps.map((p) => {
    let units = 0; let value = 0; let unpriced = 0; let estimated = 0;
    for (const m of moves) if (m.bucket === bucket && m.at >= p.start && m.at < p.end) {
      const v = valueOf(m, cost);
      units += m.qty; value += v.value;
      if (v.priced === 'none') unpriced += m.qty; else if (v.priced === 'estimated') estimated += m.qty;
    }
    return { ...p, units, value, unpriced, estimated };
  });
}

/** Totals of a bucket inside [from, to): pieces, dollars and how many pieces had no price. */
export function totals(moves: Movement[], bucket: Bucket, from: Date, to: Date, cost: (id: string) => number) {
  let units = 0; let value = 0; let unpriced = 0;
  for (const m of moves) if (m.bucket === bucket && m.at >= from && m.at < to) {
    const v = valueOf(m, cost); units += m.qty; value += v.value; if (v.priced === 'none') unpriced += m.qty;
  }
  return { u: units, v: value, unpriced };
}

/** Dollars per item for a bucket inside [from, to), at recorded cost. */
export function valuePerItem(moves: Movement[], bucket: Bucket, from: Date, to: Date, cost: (id: string) => number): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of moves) if (x.bucket === bucket && x.at >= from && x.at < to) m.set(x.item_id, (m.get(x.item_id) ?? 0) + valueOf(x, cost).value);
  return m;
}

/** Per-item totals of a bucket inside [from, to). */
export function perItem(moves: Movement[], bucket: Bucket, from: Date, to: Date): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of moves) if (x.bucket === bucket && x.at >= from && x.at < to) m.set(x.item_id, (m.get(x.item_id) ?? 0) + x.qty);
  return m;
}

export type Trend = { item_id: string; prev: number; now: number; change: number; pct: number | null };

/**
 * Rising and falling products: this window vs the window before it.
 * Only items that moved at least `minUnits` across both windows, so one stray piece isn't a "trend".
 */
export function trends(moves: Movement[], bucket: Bucket, now: Date, days: number, minUnits = 3): { rising: Trend[]; falling: Trend[] } {
  const cur = perItem(moves, bucket, new Date(now.getTime() - days * DAY), now);
  const prev = perItem(moves, bucket, new Date(now.getTime() - 2 * days * DAY), new Date(now.getTime() - days * DAY));
  const ids = new Set([...cur.keys(), ...prev.keys()]);
  const all: Trend[] = [...ids].map((id) => {
    const a = prev.get(id) ?? 0; const b = cur.get(id) ?? 0;
    return { item_id: id, prev: a, now: b, change: b - a, pct: a > 0 ? (b - a) / a : null };
  }).filter((t) => Math.abs(t.prev) + Math.abs(t.now) >= minUnits && t.change !== 0);
  return {
    rising: all.filter((t) => t.change > 0).sort((x, y) => y.change - x.change),
    falling: all.filter((t) => t.change < 0).sort((x, y) => x.change - y.change),
  };
}

/** Percent change, or null when there's nothing to compare against. */
export const pctChange = (now: number, prev: number) => (prev ? (now - prev) / Math.abs(prev) : null);

export type DayPoint = { day: Date; warehouse: number; total: number; spentCum: number; spent: number };

/**
 * Day-by-day dollar values from `start` to today:
 *   warehouse = value sitting in the warehouse at the end of that day
 *   total     = value of everything the company owns (warehouse + trucks)
 *   spent     = value received that day, at what was paid; spentCum = running total since `start`
 * Warehouse and total are at today's price, rebuilt backwards from what's on hand now,
 * so the last point always matches today's real stock.
 */
export function dailyValues(
  tickets: LedgerTicket[], warehouseId: string | undefined, start: Date, now: Date,
  onHandNow: { warehouse: number; total: number }, cost: (id: string) => number,
): DayPoint[] {
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const delta = new Map<string, { wh: number; tot: number; spent: number }>();
  for (const t of tickets) {
    if (t.status !== 'applied') continue;
    const k = dayKey(new Date(t.created_at));
    const d = delta.get(k) ?? { wh: 0, tot: 0, spent: 0 };
    for (const l of t.ticket_lines ?? []) {
      const v = Number(l.qty) * cost(l.item_id);
      if (t.to_location_id === warehouseId && warehouseId) d.wh += v;
      if (t.from_location_id === warehouseId && warehouseId) d.wh -= v;
      if (t.to_location_id && !t.from_location_id) d.tot += v;
      if (t.from_location_id && !t.to_location_id) d.tot -= v;
      if (t.type === 'receive') d.spent += Number(l.qty) * (Number(l.unit_cost) > 0 ? Number(l.unit_cost) : cost(l.item_id));
      if (t.type === 'reverse' && !t.to_location_id && t.from_location_id === warehouseId) {
        // A reversed delivery takes the spend back out, at what was paid.
        const orig = tickets.find((x) => x.id === t.reverses_ticket_id);
        if (orig?.type === 'receive') d.spent -= Number(l.qty) * (Number(l.unit_cost) > 0 ? Number(l.unit_cost) : cost(l.item_id));
      }
    }
    delta.set(k, d);
  }
  const days: Date[] = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d <= now; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) days.push(d);
  // Walk backwards from today's values.
  const pts: DayPoint[] = new Array(days.length);
  let wh = onHandNow.warehouse; let tot = onHandNow.total;
  for (let i = days.length - 1; i >= 0; i--) {
    const dd = delta.get(dayKey(days[i]));
    pts[i] = { day: days[i], warehouse: wh, total: tot, spent: dd?.spent ?? 0, spentCum: 0 };
    wh -= dd?.wh ?? 0; tot -= dd?.tot ?? 0;
  }
  let cum = 0;
  for (const p of pts) { cum += p.spent; p.spentCum = cum; }
  return pts;
}

/** Spending (received value) per calendar month, oldest first, with change vs the month before. */
export function monthlySpend(points: DayPoint[]) {
  const m = new Map<string, { label: string; start: Date; spent: number; endWarehouse: number }>();
  for (const p of points) {
    const k = `${p.day.getFullYear()}-${p.day.getMonth()}`;
    const cur = m.get(k) ?? { label: p.day.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), start: new Date(p.day.getFullYear(), p.day.getMonth(), 1), spent: 0, endWarehouse: 0 };
    cur.spent += p.spent; cur.endWarehouse = p.warehouse;
    m.set(k, cur);
  }
  const list = [...m.values()];
  return list.map((x, i) => ({ ...x, change: i ? pctChange(x.spent, list[i - 1].spent) : null }));
}

/** First day each item shows up in the ledger (any applied movement). */
export function firstSeen(moves: Movement[]): Map<string, Date> {
  const m = new Map<string, Date>();
  for (const x of moves) { const d = m.get(x.item_id); if (!d || x.at < d) m.set(x.item_id, x.at); }
  return m;
}

export type ForecastRow = {
  item_id: string;
  perDay: number;          // pieces leaving the warehouse per day
  next30: number;          // projected pieces over the next 30 days
  available: number;       // warehouse + on order
  daysLeft: number | null; // until warehouse + on order runs out at this rate
  runsOut: Date | null;
  orderBy: Date | null;    // runsOut − lead time
  basisDays: number;       // days of history the rate is based on
};

/**
 * Usage forecast per item: average pieces leaving the warehouse per day over the last `lookback` days
 * (or since the item first appeared, if newer), projected forward. A straight-line rate: no seasonality yet.
 */
export function forecast(
  moves: Movement[], now: Date, lookback: number,
  stock: (id: string) => { warehouse: number; onOrder: number; leadDays: number },
): ForecastRow[] {
  const from = new Date(now.getTime() - lookback * DAY);
  const used = perItem(moves, 'out', from, now);
  const seen = firstSeen(moves);
  const rows: ForecastRow[] = [];
  for (const [id, q] of used) {
    if (q <= 0) continue;
    const start = seen.get(id) && seen.get(id)! > from ? seen.get(id)! : from;
    const basisDays = Math.max(7, (now.getTime() - start.getTime()) / DAY); // at least a week, so one busy day isn't a trend
    const perDay = q / basisDays;
    const s = stock(id);
    const available = Math.max(0, s.warehouse) + Math.max(0, s.onOrder);
    const daysLeft = perDay > 0 ? available / perDay : null;
    const runsOut = daysLeft == null ? null : new Date(now.getTime() + daysLeft * DAY);
    const orderBy = runsOut ? new Date(runsOut.getTime() - Math.max(0, s.leadDays) * DAY) : null;
    rows.push({ item_id: id, perDay, next30: perDay * 30, available, daysLeft, runsOut, orderBy, basisDays: Math.round(basisDays) });
  }
  return rows.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
}

/**
 * Slowest movers: items in the warehouse that have at least `days` of history, ranked by
 * fewest pieces moved out in that window (then most dollars sitting). Newer items aren't judged yet.
 */
export function slowMovers(moves: Movement[], now: Date, days: number, onHand: (id: string) => number, ids: string[]) {
  const since = new Date(now.getTime() - days * DAY);
  const seen = firstSeen(moves);
  const out = perItem(moves, 'out', since, now);
  return ids
    .filter((id) => onHand(id) > 0 && seen.has(id) && seen.get(id)! <= since)
    .map((id) => ({ item_id: id, moved: Math.max(0, out.get(id) ?? 0), onHand: onHand(id) }));
}

/**
 * Slowest movers over the history there is (up to `days`): every item with stock on hand, ranked by pieces
 * moved out per day it was tracked. Items first seen inside the window are judged on the days since then.
 */
export function slowestMovers(moves: Movement[], now: Date, days: number, onHand: (id: string) => number, ids: string[]) {
  const since = new Date(now.getTime() - days * DAY);
  const seen = firstSeen(moves);
  const out = perItem(moves, 'out', since, now);
  const last = new Map<string, Date>();
  for (const m of moves) if (m.bucket === 'out' && m.qty > 0) { const d = last.get(m.item_id); if (!d || m.at > d) last.set(m.item_id, m.at); }
  return ids.filter((id) => onHand(id) > 0).map((id) => {
    const from = seen.get(id) && seen.get(id)! > since ? seen.get(id)! : since;
    const tracked = Math.max(1, Math.round((now.getTime() - from.getTime()) / DAY));
    const moved = Math.max(0, out.get(id) ?? 0);
    return { item_id: id, moved, onHand: onHand(id), tracked, perDay: moved / tracked, lastOut: last.get(id) ?? null };
  });
}

/** How many unmoved pieces of an item count as a spare (not dead stock), by unit cost. Anything past this is dead. */
export function spareAllowance(unitCost: number): number {
  if (unitCost >= 500) return 1;
  if (unitCost >= 250) return 2;
  if (unitCost >= 100) return 3;
  if (unitCost >= 25) return 4;
  if (unitCost >= 10) return 5;
  return 6;
}
export const DEAD_STOCK_TARGET = 0.05;

export type Decision = { item_id: string; decision: 'approved' | 'declined'; new_usage: number; decided_at: string };
export type UsageRec = {
  item_id: string;
  current: number;          // monthly usage on the item now
  recommended: number;      // pieces per month from the last 90 days
  sd: number;               // month-to-month spread (pieces), for safety stock
  moved: number;            // pieces moved out in the basis window
  basisDays: number;
  confidence: 'low' | 'medium' | 'good';
};

/**
 * Usage updates worth approving: where the last 90 days of real movement say an item's monthly usage
 * is off by at least 20% (and at least 1 piece a month), or the item has no usage set yet.
 * A declined recommendation stays hidden until the forecast moves another 25% from what was declined.
 */
export function usageRecommendations(
  moves: Movement[], now: Date, items: { id: string; monthly_usage: number | null; active: boolean; strategy?: string }[],
  decisions: Decision[],
): UsageRec[] {
  const window = 90;
  const from = new Date(now.getTime() - window * DAY);
  const seen = firstSeen(moves);
  const lastDecision = new Map<string, Decision>();
  for (const d of [...decisions].sort((a, b) => a.decided_at.localeCompare(b.decided_at))) lastDecision.set(d.item_id, d);
  const out: UsageRec[] = [];
  for (const it of items) {
    if (!it.active || it.strategy === 'job') continue;
    const start = seen.get(it.id) && seen.get(it.id)! > from ? seen.get(it.id)! : from;
    const basisDays = Math.max(7, (now.getTime() - start.getTime()) / DAY);
    // Weekly totals across the basis window, for the spread.
    const weeks = Math.max(1, Math.round(basisDays / 7));
    const wk = new Array(weeks).fill(0);
    let moved = 0;
    for (const m of moves) {
      if (m.item_id !== it.id || m.bucket !== 'out' || m.at < start || m.at > now) continue;
      moved += m.qty;
      const i = Math.min(weeks - 1, Math.floor((m.at.getTime() - start.getTime()) / (7 * DAY)));
      wk[i] += m.qty;
    }
    if (moved <= 0) continue;
    const recommended = Math.round((moved / basisDays) * 30 * 10) / 10;
    const mean = wk.reduce((a, b) => a + b, 0) / weeks;
    const sdWeek = weeks > 1 ? Math.sqrt(wk.reduce((a, b) => a + (b - mean) ** 2, 0) / (weeks - 1)) : 0;
    const sd = Math.round(sdWeek * Math.sqrt(30 / 7) * 10) / 10;
    const current = Math.max(0, Number(it.monthly_usage) || 0);
    const diff = Math.abs(recommended - current);
    const off = current === 0 || (diff >= 1 && diff / Math.max(current, recommended) >= 0.2);
    if (!off) continue;
    const d = lastDecision.get(it.id);
    if (d?.decision === 'declined' && d.new_usage > 0 && Math.abs(recommended - d.new_usage) / d.new_usage < 0.25) continue;
    out.push({ item_id: it.id, current, recommended, sd, moved, basisDays: Math.round(basisDays), confidence: basisDays >= 60 ? 'good' : basisDays >= 30 ? 'medium' : 'low' });
  }
  return out.sort((a, b) => Math.abs(b.recommended - b.current) / Math.max(1, b.current) - Math.abs(a.recommended - a.current) / Math.max(1, a.current));
}

export type YoyMonth = { label: string; start: Date; thisYear: number; lastYear: number | null; change: number | null };
export type YoyForecast = { label: string; start: Date; lastYear: number; forecast: number };

/**
 * Year over year, by calendar month, for one bucket (in dollars at recorded cost).
 * Comparisons need the same month last year; the forecast for the next 3 months is
 * "same month last year × growth", where growth = last 12 months ÷ the 12 before them.
 * Returns ready = false until there are 13 months of history.
 */
export function yearOverYear(moves: Movement[], bucket: Bucket, now: Date, cost: (id: string) => number, historyStart: Date | null) {
  const monthStart = (y: number, m: number) => new Date(y, m, 1);
  const sumMonth = (start: Date) => {
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    let v = 0;
    for (const m of moves) if (m.bucket === bucket && m.at >= start && m.at < end) v += valueOf(m, cost).value;
    return v;
  };
  const readyOn = historyStart ? new Date(historyStart.getFullYear(), historyStart.getMonth() + 13, 1) : null;
  const ready = !!readyOn && now >= readyOn;
  const months: YoyMonth[] = [];
  for (let k = 11; k >= 0; k--) {
    const start = monthStart(now.getFullYear(), now.getMonth() - k);
    const ly = monthStart(start.getFullYear() - 1, start.getMonth());
    const lastYear = historyStart && ly >= monthStart(historyStart.getFullYear(), historyStart.getMonth()) ? sumMonth(ly) : null;
    const thisYear = sumMonth(start);
    months.push({ label: start.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), start, thisYear, lastYear, change: lastYear ? pctChange(thisYear, lastYear) : null });
  }
  const t12 = months.reduce((t, m) => t + m.thisYear, 0);
  const p12 = months.every((m) => m.lastYear != null) ? months.reduce((t, m) => t + (m.lastYear ?? 0), 0) : null;
  const growth = p12 ? t12 / p12 : null;
  const next: YoyForecast[] = [];
  if (ready && growth != null) {
    for (let k = 1; k <= 3; k++) {
      const start = monthStart(now.getFullYear(), now.getMonth() + k);
      const lastYear = sumMonth(monthStart(start.getFullYear() - 1, start.getMonth()));
      next.push({ label: start.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), start, lastYear, forecast: lastYear * growth });
    }
  }
  return { ready, readyOn, months, growth, next, trailing12: t12, prior12: p12 };
}
