import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { orderCode, STATUS_LABEL, usePeople } from '../../lib/build';
import type { Order, OrderStatus } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';

type Row = Order & { jobs: { id: string; builds: { reversed_at: string | null }[] }[] };

export default function Orders() {
  const { hasRole } = useData();
  const nav = useNavigate();
  const people = usePeople();
  const [rows, setRows] = useState<Row[]>([]);
  const [show, setShow] = useState<'open' | OrderStatus | 'all'>('open');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.from('orders').select('*, jobs(id, builds(reversed_at))').order('requested_install_date').limit(500)
      .then((r) => { try { setRows(must(r) as Row[]); } catch (e) { setError((e as Error).message); } });
  }, []);

  const name = (id: string | null) => people.find((p) => p.id === id)?.full_name ?? '—';
  const canCreate = hasRole('sales', 'dispatch', 'manager', 'owner');
  const visible = rows
    .filter((o) => show === 'all' ? true : show === 'open' ? !['installed', 'cancelled'].includes(o.status) : o.status === show)
    .filter((o) => !search || `${orderCode(o.number)} ${o.customer_name} ${o.address}`.toLowerCase().includes(search.toLowerCase()));
  const count = (s: OrderStatus) => rows.filter((o) => o.status === s).length;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Orders</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>{!hasRole('dispatch', 'manager', 'owner') ? 'Your orders.' : 'Install orders and their jobs. Each job gets one label.'}</p>
        </div>
        {canCreate && <Link className="btn primary" to="/orders/new">+ New order</Link>}
      </div>
      <ErrorMsg error={error} />
      <div className="card flush">
        <div className="row" style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)' }}>
          <div className="chips">
            <button className="chip" aria-pressed={show === 'open'} onClick={() => setShow('open')}>Open</button>
            {(['pending', 'ready', 'printed', 'built', 'installed', 'cancelled'] as OrderStatus[]).map((s) => (
              <button key={s} className="chip" aria-pressed={show === s} onClick={() => setShow(s)}>{STATUS_LABEL[s]} · {count(s)}</button>
            ))}
            <button className="chip" aria-pressed={show === 'all'} onClick={() => setShow('all')}>All</button>
          </div>
          <input className="inp" type="search" placeholder="Search order, customer, address" aria-label="Search orders" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 260, marginLeft: 'auto' }} />
        </div>
        <div className="tbl">
          <table>
            <thead><tr><th>Order</th><th>Customer</th><th>Install</th><th>Tech</th><th className="num">Jobs</th><th>Status</th></tr></thead>
            <tbody>
              {visible.length === 0 && <tr><td colSpan={6} className="muted" style={{ padding: 20 }}>No orders here.</td></tr>}
              {visible.map((o) => {
                const built = o.jobs.filter((j) => j.builds.some((b) => !b.reversed_at)).length;
                return (
                  <tr key={o.id} className="click" onClick={() => nav(`/orders/${o.id}`)}>
                    <td className="mono">{orderCode(o.number)}</td>
                    <td><div style={{ fontWeight: 600 }}>{o.customer_name}</div><div className="small muted">{o.address}</div></td>
                    <td>{new Date(`${o.requested_install_date}T12:00:00`).toLocaleDateString()}</td>
                    <td>{name(o.tech_id)}</td>
                    <td className="num">{built}/{o.jobs.length} built</td>
                    <td><span className={`pill ${o.status === 'cancelled' ? 'grey' : o.status === 'pending' ? 'amber' : o.status === 'built' || o.status === 'installed' ? 'ok' : 'grey'}`}>{STATUS_LABEL[o.status]}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
