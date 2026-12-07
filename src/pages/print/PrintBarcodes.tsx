import { useMemo, useState } from 'react';
import { useData } from '../../lib/data';
import LabelPrint from '../../components/LabelPrint';

/** Pick any items and print their bin barcode labels. */
export default function PrintBarcodes() {
  const { items } = useData();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((i) => !s || i.name.toLowerCase().includes(s) || (i.sku ?? '').toLowerCase().includes(s) || (i.category ?? '').toLowerCase().includes(s));
  }, [items, q]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = list.length > 0 && list.every((i) => picked.has(i.id));

  return (
    <main className="page">
      <div>
        <h1>Barcode labels</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>Tick the items, then print. You set how many of each and the label size on the next step.</p>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <input className="inp" type="search" placeholder="Search name, SKU or category" aria-label="Search items" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: '1 1 260px' }} />
        <button className="btn" onClick={() => setPicked((p) => { const n = new Set(p); list.forEach((i) => (allShown ? n.delete(i.id) : n.add(i.id))); return n; })}>{allShown ? 'Untick shown' : 'Tick all shown'}</button>
        <button className="btn primary" disabled={!picked.size} onClick={() => setOpen(true)}>Print {picked.size || ''} label{picked.size === 1 ? '' : 's'}</button>
      </div>
      <section className="card flush">
        <div className="tbl">
          <table>
            <thead><tr><th style={{ width: 44 }}><span className="sr-only">Pick</span></th><th>Item</th><th>SKU</th><th>Category</th></tr></thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} onClick={() => toggle(i.id)} style={{ cursor: 'pointer' }}>
                  <td><input type="checkbox" aria-label={`Pick ${i.name}`} checked={picked.has(i.id)} onChange={() => toggle(i.id)} onClick={(e) => e.stopPropagation()} /></td>
                  <td>{i.name}</td>
                  <td className="small" style={{ fontFamily: 'monospace' }}>{i.sku ?? <span className="muted">No SKU yet</span>}</td>
                  <td className="small">{i.category ?? ''}</td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={4} className="muted">No items match.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {open && <LabelPrint items={items.filter((i) => picked.has(i.id))} onClose={() => { setOpen(false); setPicked(new Set()); }} />}
    </main>
  );
}
