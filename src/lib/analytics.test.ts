import { describe, expect, it } from 'vitest';
import { movements, perItem, series, trends, periods, type LedgerTicket } from './analytics';

const T = (id: string, type: string, at: string, lines: [string, number][], extra: Partial<LedgerTicket> = {}): LedgerTicket => ({
  id, type, status: 'applied', created_at: at, from_location_id: 'w', to_location_id: 't', reverses_ticket_id: null,
  ticket_lines: lines.map(([item_id, qty]) => ({ item_id, qty })), ...extra,
});

describe('movements', () => {
  it('buckets loads, returns, builds, jobs, receipts and adjustments', () => {
    const m = movements([
      T('1', 'load', '2026-11-03T12:00:00Z', [['a', 10]]),
      T('2', 'return', '2026-11-04T12:00:00Z', [['a', 2]], { from_location_id: 't', to_location_id: 'w' }),
      T('3', 'build', '2026-11-05T12:00:00Z', [['b', 1]], { to_location_id: null }),
      T('4', 'job', '2026-11-06T12:00:00Z', [['a', 3]], { from_location_id: 't', to_location_id: null }),
      T('5', 'receive', '2026-11-07T12:00:00Z', [['a', 50]], { from_location_id: null, to_location_id: 'w' }),
      T('6', 'adjust', '2026-11-08T12:00:00Z', [['a', 4]], { from_location_id: 'w', to_location_id: null }),
      T('7', 'adjust', '2026-11-09T12:00:00Z', [['b', 1]], { from_location_id: null, to_location_id: 'w' }),
      T('8', 'load', '2026-11-10T12:00:00Z', [['a', 99]], { status: 'cancelled' }),
    ]);
    const all = new Date('2026-01-01'); const end = new Date('2027-01-01');
    expect(perItem(m, 'out', all, end).get('a')).toBe(8);
    expect(perItem(m, 'out', all, end).get('b')).toBe(1);
    expect(perItem(m, 'loaded', all, end).get('a')).toBe(8);
    expect(perItem(m, 'loaded', all, end).get('b')).toBeUndefined();
    expect(perItem(m, 'sold', all, end).get('a')).toBe(3);
    expect(perItem(m, 'sold', all, end).get('b')).toBe(1);
    expect(perItem(m, 'purchased', all, end).get('a')).toBe(50);
    expect(perItem(m, 'adjust', all, end).get('a')).toBe(-4);
    expect(perItem(m, 'adjust', all, end).get('b')).toBe(1);
  });

  it('a reversal cancels the ticket it reverses', () => {
    const m = movements([
      T('1', 'load', '2026-11-03T12:00:00Z', [['a', 10]]),
      T('2', 'reverse', '2026-11-04T12:00:00Z', [['a', 10]], { reverses_ticket_id: '1', from_location_id: 't', to_location_id: 'w' }),
    ]);
    expect(perItem(m, 'out', new Date('2026-01-01'), new Date('2027-01-01')).get('a')).toBe(0);
  });
});

describe('series and trends', () => {
  it('sums per month in pieces and dollars, preferring the cost recorded when it moved', () => {
    const tk = [T('1', 'load', '2026-11-03T12:00:00Z', [['a', 10]]), T('2', 'load', '2026-12-03T12:00:00Z', [['a', 4]])];
    tk[0].ticket_lines[0].unit_cost = 3; // paid $3 then; today it's $2.50
    const s = series(movements(tk), periods('month', 2, new Date('2026-12-15T12:00:00')), 'loaded', () => 2.5);
    expect(s.map((x) => x.units)).toEqual([10, 4]);
    expect(s.map((x) => x.value)).toEqual([30, 10]);
    expect(s.map((x) => x.estimated)).toEqual([0, 4]);
    const none = series(movements(tk), periods('month', 2, new Date('2026-12-15T12:00:00')), 'loaded', () => 0);
    expect(none.map((x) => x.unpriced)).toEqual([0, 4]);
  });

  it('finds rising and falling items against the previous window', () => {
    const now = new Date('2026-12-31T00:00:00Z');
    const m = movements([
      T('1', 'load', '2026-11-10T12:00:00Z', [['up', 2], ['down', 10], ['tiny', 1]]),
      T('2', 'load', '2026-12-10T12:00:00Z', [['up', 12], ['down', 3]]),
    ]);
    const t = trends(m, 'out', now, 30);
    expect(t.rising.map((x) => x.item_id)).toEqual(['up']);
    expect(t.falling.map((x) => x.item_id)).toEqual(['down']);
    expect(t.rising[0].pct).toBe(5);
  });
});

import { dailyValues, monthlySpend } from './analytics';
describe('dailyValues', () => {
  it('rebuilds history backwards so today matches what is on hand', () => {
    // spend at recorded cost: none recorded here, so today's $10 is used
    const tk: LedgerTicket[] = [
      T('r', 'receive', '2026-11-01T15:00:00', [['a', 10]], { from_location_id: null, to_location_id: 'w' }),
      T('l', 'load', '2026-11-02T15:00:00', [['a', 4]], { from_location_id: 'w', to_location_id: 't' }),
      T('j', 'job', '2026-11-03T15:00:00', [['a', 1]], { from_location_id: 't', to_location_id: null }),
    ];
    const pts = dailyValues(tk, 'w', new Date('2026-10-31T12:00:00'), new Date('2026-11-04T12:00:00'), { warehouse: 60, total: 90 }, () => 10);
    expect(pts.map((p) => p.warehouse)).toEqual([0, 100, 60, 60, 60]);
    expect(pts.map((p) => p.total)).toEqual([0, 100, 100, 90, 90]);
    expect(pts.at(-1)!.spentCum).toBe(100);
    expect(monthlySpend(pts).map((m) => m.spent)).toEqual([0, 100]);
  });
});

import { forecast, slowMovers, slowestMovers } from './analytics';
describe('forecast and slow movers', () => {
  it('projects usage, run-out and order-by dates', () => {
    const now = new Date('2026-12-31T00:00:00Z');
    const m = movements([T('1', 'load', '2026-12-01T00:00:00Z', [['a', 30]])]); // 30 pcs over ~30 days = 1/day
    const f = forecast(m, now, 90, () => ({ warehouse: 10, onOrder: 5, leadDays: 5 }));
    expect(f[0].perDay).toBeCloseTo(1, 1);
    expect(f[0].daysLeft).toBeCloseTo(15, 0);
    expect(Math.round((f[0].orderBy!.getTime() - now.getTime()) / 86_400_000)).toBe(10);
  });
  it('only judges items with enough history', () => {
    const now = new Date('2026-12-31T00:00:00Z');
    const m = movements([
      T('1', 'receive', '2026-09-01T00:00:00Z', [['old', 5]], { from_location_id: null, to_location_id: 'w' }),
      T('2', 'receive', '2026-12-01T00:00:00Z', [['new', 5]], { from_location_id: null, to_location_id: 'w' }),
    ]);
    expect(slowMovers(m, now, 90, () => 5, ['old', 'new']).map((x) => x.item_id)).toEqual(['old']);
  });
});

import { usageRecommendations } from './analytics';
describe('usage recommendations', () => {
  const now = new Date('2026-12-31T00:00:00Z');
  const m = movements([T('1', 'load', '2026-10-05T00:00:00Z', [['a', 30], ['b', 30]]), T('2', 'load', '2026-12-01T00:00:00Z', [['a', 60], ['b', 60]])]);
  const items = [{ id: 'a', monthly_usage: 5, active: true }, { id: 'b', monthly_usage: 30, active: true }];
  it('recommends when usage is off by 20%+, skips when close', () => {
    const r = usageRecommendations(m, now, items, []);
    expect(r.map((x) => x.item_id)).toEqual(['a']); // ~31/mo: b (30) is already within 20%
    expect(r[0].recommended).toBe(31); // 90 pcs over the 87 days since it first appeared
  });
  it('a decline hides it until the forecast moves 25% more', () => {
    expect(usageRecommendations(m, now, items, [{ item_id: 'a', decision: 'declined', new_usage: 29, decided_at: '2026-12-30' }])).toEqual([]);
    expect(usageRecommendations(m, now, items, [{ item_id: 'a', decision: 'declined', new_usage: 15, decided_at: '2026-12-30' }]).length).toBe(1);
  });
});

import { yearOverYear } from './analytics';
describe('year over year', () => {
  it('waits for 13 months, then forecasts same month last year × growth', () => {
    const tk: LedgerTicket[] = [];
    for (let m = 0; m < 24; m++) {
      const d = new Date(2025, m, 15); // Jan 2025 .. Dec 2026
      tk.push(T(`t${m}`, 'load', d.toISOString(), [['a', m < 12 ? 10 : 12]])); // 20% growth in year two
    }
    const mv = movements(tk);
    const early = yearOverYear(mv, 'loaded', new Date(2025, 6, 20), () => 1, new Date(2025, 0, 15));
    expect(early.ready).toBe(false);
    const y = yearOverYear(mv, 'loaded', new Date(2026, 11, 20), () => 1, new Date(2025, 0, 15));
    expect(y.ready).toBe(true);
    expect(y.growth).toBeCloseTo(1.2, 5);
    expect(y.months.at(-1)!.change).toBeCloseTo(0.2, 5);
    expect(y.next[0].forecast).toBeCloseTo(14.4, 5); // Jan 2027 = Jan 2026 (12) × 1.2 growth
  });
});

describe('warehouse job pulls and slowest movers', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const tk = (id: string, type: string, at: string, from: string | null, lines: [string, number][]) =>
    ({ id, type, status: 'applied', created_at: at, from_location_id: from, to_location_id: null, reverses_ticket_id: null, ticket_lines: lines.map(([item_id, qty]) => ({ item_id, qty })) });
  it('counts a job ticket off the warehouse as out, but not one off a truck', () => {
    const m = movements([tk('1', 'job', '2026-12-10T00:00:00Z', 'wh', [['a', 2]]), tk('2', 'job', '2026-12-10T00:00:00Z', 'truck1', [['b', 3]])], new Set(['truck1']));
    expect(m.filter((x) => x.bucket === 'out').map((x) => x.item_id)).toEqual(['a']);
  });
  it('ranks by pieces per tracked day and marks never-moved items', () => {
    const m = movements([
      tk('1', 'receive', '2026-10-21T00:00:00Z', null, [['a', 10], ['b', 10]]),
      tk('2', 'job', '2026-12-01T00:00:00Z', 'wh', [['a', 5]]),
    ], new Set());
    const r = slowestMovers(m, now, 55, () => 5, ['a', 'b']).sort((x, y) => x.perDay - y.perDay);
    expect(r[0]).toMatchObject({ item_id: 'b', moved: 0, lastOut: null });
    expect(r[1].moved).toBe(5);
  });
});

import { spareAllowance } from './analytics';
describe('spareAllowance', () => {
  it('allows fewer spares the pricier the part', () => {
    expect([600, 500, 499, 250, 249, 100, 99, 25, 24, 10, 9.99, 0].map(spareAllowance)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  });
});
