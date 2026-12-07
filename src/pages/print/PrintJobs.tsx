import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { jobLabelsDocument, labelsForOrder, loadOrder, orderCode, printHtml, STATUS_LABEL, useBuildBook, usePeople, type JobLabelSize } from '../../lib/build';
import type { Order } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';

/** Job labels for any open order, without opening the order. */
export default function PrintJobs() {
  const { itemById } = useData();
  const book = useBuildBook();
  const people = usePeople();
  const [orders, setOrders] = useState<Order[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const byId = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);

  const load = async () => {
    const { data, error } = await supabase.from('orders').select('*').order('requested_install_date').limit(500);
    if (error) setError(error.message); else setOrders((data ?? []) as Order[]);
  };
  useEffect(() => { load(); }, []);

  const shown = orders.filter((o) => showAll || ['pending', 'ready', 'printed'].includes(o.status));

  async function print(o: Order, size: JobLabelSize) {
    setBusy(o.id + size); setError(null); setMsg(null);
    try {
      let dpi = 203;
      try { dpi = Number(localStorage.getItem('iwt-label-dpi')) || 203; } catch { /* storage blocked */ }
      const full = await loadOrder(o.id);
      if (!full.jobs.length) throw new Error(`${orderCode(o.number)} has no jobs yet.`);
      const tech = people.find((p) => p.id === o.tech_id)?.full_name ?? '';
      await printHtml(jobLabelsDocument(labelsForOrder(full, byId, tech, itemById, (sid) => book.systems.find((x) => x.id === sid)?.code), size, dpi));
      if (o.status === 'pending' || o.status === 'ready') {
        must(await supabase.from('orders').update({ status: 'printed' }).eq('id', o.id).select('id'));
        await load();
      }
      setMsg(`Sent ${orderCode(o.number)} to the printer.`);
    } catch (e) { setError((e as Error).message); }
    setBusy(null);
  }

  return (
    <main className="page">
      <div>
        <h1>Job labels</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>One label per job. Printing moves a pending or ready order to Printed, same as printing from the order.</p>
      </div>
      <ErrorMsg error={error} />
      {msg && <div className="ok-msg">{msg}</div>}
      <label className="small row" style={{ gap: 6 }}><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show built, installed and cancelled orders too</label>
      <section className="card flush">
        <div className="tbl">
          <table>
            <thead><tr><th>Order</th><th>Customer</th><th>Install</th><th>Status</th><th>Print</th></tr></thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id}>
                  <td><Link to={`/orders/${o.id}`}>{orderCode(o.number)}</Link></td>
                  <td>{o.customer_name}<div className="small muted">{o.address}</div></td>
                  <td className="small">{o.requested_install_date}</td>
                  <td className="small">{STATUS_LABEL[o.status]}</td>
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <button className="btn sm" disabled={!!busy} onClick={() => print(o, '4x6')}>{busy === o.id + '4x6' ? 'Printing…' : '4×6'}</button>
                      <button className="btn sm" disabled={!!busy} onClick={() => print(o, '2x1')}>{busy === o.id + '2x1' ? 'Printing…' : '2×1'}</button>
                    </div>
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={5} className="muted">No open orders.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
