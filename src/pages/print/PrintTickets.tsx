import { useEffect, useState } from 'react';
import { useData } from '../../lib/data';
import { supabase } from '../../lib/supabase';
import { ticketCode, TYPE_LABEL, when } from '../../lib/format';
import { printHtml } from '../../lib/build';
import { ticketSlipsDocument, type TicketSlip } from '../../lib/printLabels';
import type { Profile, Ticket, TicketType } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';

type Line = { item_id: string; qty: number; serial: string | null };

/** Print 4 × 6 slips of stock tickets (loads, returns, receipts…). */
export default function PrintTickets() {
  const { itemById, locName } = useData();
  const [tickets, setTickets] = useState<(Ticket & { ticket_lines: Line[] })[]>([]);
  const [people, setPeople] = useState<Profile[]>([]);
  const [type, setType] = useState<TicketType | 'all'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      supabase.from('tickets').select('*, ticket_lines(item_id, qty, serial)').order('created_at', { ascending: false }).limit(200),
      supabase.from('profiles').select('*'),
    ]).then(([t, p]) => {
      if (t.error) setError(t.error.message);
      setTickets((t.data ?? []) as (Ticket & { ticket_lines: Line[] })[]);
      setPeople((p.data ?? []) as Profile[]);
    });
  }, []);

  const shown = tickets.filter((t) => type === 'all' || t.type === type);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.full_name ?? '—';

  function slip(t: Ticket & { ticket_lines: Line[] }): TicketSlip {
    return {
      code: ticketCode(t), type: TYPE_LABEL[t.type], when: when(t.created_at), status: t.status,
      from: t.from_location_id ? locName(t.from_location_id) : '—', to: t.to_location_id ? locName(t.to_location_id) : (t.type === 'job' ? 'Job' : '—'),
      by: nameOf(t.created_by), jobRef: t.job_ref, note: t.note,
      lines: t.ticket_lines.map((l) => { const i = itemById(l.item_id); return { qty: Number(l.qty), name: i?.name ?? 'Unknown item', sku: i?.sku ?? '', serial: l.serial }; }),
    };
  }
  const printPicked = () => printHtml(ticketSlipsDocument(tickets.filter((t) => picked.has(t.id)).map(slip)));

  return (
    <main className="page">
      <div>
        <h1>Tickets</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>Print a 4 × 6 slip of any stock ticket: what moved, from where to where, who and when. The last 200 tickets are listed.</p>
      </div>
      <ErrorMsg error={error} />
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <select className="inp" aria-label="Ticket type" value={type} onChange={(e) => setType(e.target.value as TicketType | 'all')} style={{ width: 'auto' }}>
          <option value="all">All types</option>
          {(Object.keys(TYPE_LABEL) as TicketType[]).map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}
        </select>
        <button className="btn primary" disabled={!picked.size} onClick={printPicked}>Print {picked.size || ''} slip{picked.size === 1 ? '' : 's'}</button>
      </div>
      <section className="card flush">
        <div className="tbl">
          <table>
            <thead><tr><th style={{ width: 44 }}><span className="sr-only">Pick</span></th><th>Ticket</th><th>Type</th><th>From → to</th><th>By</th><th>When</th><th>Lines</th></tr></thead>
            <tbody>
              {shown.map((t) => (
                <tr key={t.id} onClick={() => toggle(t.id)} style={{ cursor: 'pointer' }}>
                  <td><input type="checkbox" aria-label={`Pick ${ticketCode(t)}`} checked={picked.has(t.id)} onChange={() => toggle(t.id)} onClick={(e) => e.stopPropagation()} /></td>
                  <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{ticketCode(t)}</td>
                  <td className="small">{TYPE_LABEL[t.type]}</td>
                  <td className="small">{t.from_location_id ? locName(t.from_location_id) : '—'} → {t.to_location_id ? locName(t.to_location_id) : '—'}</td>
                  <td className="small">{nameOf(t.created_by)}</td>
                  <td className="small">{when(t.created_at)}</td>
                  <td className="small">{t.ticket_lines.length}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={7} className="muted">No tickets.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
