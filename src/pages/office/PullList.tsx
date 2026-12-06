import { useEffect, useState } from 'react';
import { useData } from '../../lib/data';
import { must, supabase } from '../../lib/supabase';
import { ErrorMsg } from '../../components/ui';

const iso = (d: Date) => d.toLocaleDateString('en-CA');
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return iso(d); };

type Row = { item_id: string; qty_out: number; qty_back: number; jobs: number };

/** Day-before pull list: every part the unbuilt jobs installing in the date range need, against warehouse stock. */
export default function PullList() {
  const { itemById, qty, warehouse } = useData();
  const [from, setFrom] = useState(tomorrow());
  const [to, setTo] = useState(tomorrow());
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    supabase.rpc('pull_list', { p_from: from, p_to: to < from ? from : to }).then((r) => {
      try { setRows((must(r) as Row[]).map((x) => ({ ...x, qty_out: Number(x.qty_out), qty_back: Number(x.qty_back) }))); setError(null); }
      catch (e) { setError((e as Error).message); }
      finally { setLoaded(true); }
    });
  }, [from, to]);

  const list = rows
    .filter((r) => r.qty_out > 0)
    .map((r) => ({ ...r, item: itemById(r.item_id), have: qty(r.item_id, warehouse?.id) }))
    .sort((a, b) => (a.item?.name ?? '').localeCompare(b.item?.name ?? ''));
  const back = rows.filter((r) => r.qty_back > 0);
  const short = list.filter((r) => r.have < r.qty_out).length;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Pull list</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>Parts to pull for jobs installing in these dates that aren’t built yet (pending, ready and printed orders).</p>
        </div>
        <div className="row">
          <label className="field"><span className="lbl">From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="lbl">To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <ErrorMsg error={error} />
      {short > 0 && <div className="err">{short} part{short === 1 ? '' : 's'} short in the warehouse.</div>}
      <div className="card flush">
        <div className="tbl">
          <table>
            <thead><tr><th>Part</th><th className="num">Pull</th><th className="num">In warehouse</th><th className="num">Jobs</th><th>Status</th></tr></thead>
            <tbody>
              {loaded && list.length === 0 && <tr><td colSpan={5} className="muted" style={{ padding: 20 }}>Nothing to pull for these dates.</td></tr>}
              {list.map((r) => (
                <tr key={r.item_id}>
                  <td><div style={{ fontWeight: 600 }}>{r.item?.name ?? 'Archived item'}</div><div className="small muted mono">{r.item?.sku}</div></td>
                  <td className="num" style={{ fontWeight: 700 }}>{r.qty_out}</td>
                  <td className="num">{r.have}</td>
                  <td className="num">{r.jobs}</td>
                  <td>{r.have >= r.qty_out ? <span className="pill ok">OK</span> : <span className="pill warn">Short {r.qty_out - r.have}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {back.length > 0 && (
        <div className="card">
          <h2>Coming back to stock from swaps/removes</h2>
          {back.map((r) => <div key={r.item_id} className="small row" style={{ justifyContent: 'space-between' }}><span>{itemById(r.item_id)?.name ?? 'Archived item'}</span><span className="mono">+{r.qty_back}</span></div>)}
        </div>
      )}
    </main>
  );
}
