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

import { forecast, slowMovers } from './analytics';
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
