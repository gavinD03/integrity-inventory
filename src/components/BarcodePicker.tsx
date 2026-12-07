import { useMemo, useState } from 'react';
import { useData } from '../lib/data';
import type { Item } from '../lib/types';
import { Sheet } from './ui';

/** Step 1 of printing barcodes: search and tick the SKUs. Step 2 is LabelPrint (how many, size). */
export default function BarcodePicker({ initial, onNext, onClose }: { initial?: Set<string>; onNext: (items: Item[]) => void; onClose: () => void }) {
  const { items } = useData();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('all');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initial ?? []));
  const withSku = useMemo(() => items.filter((i) => i.sku), [items]);
  const cats = useMemo(() => Array.from(new Set(withSku.map((i) => i.category).filter(Boolean) as string[])).sort(), [withSku]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return withSku.filter((i) => (cat === 'all' || i.category === cat) && (!s || i.name.toLowerCase().includes(s) || (i.sku ?? '').toLowerCase().includes(s)));
  }, [withSku, q, cat]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = list.length > 0 && list.every((i) => picked.has(i.id));
  const noSku = items.length - withSku.length;

  return (
    <Sheet title="Print barcodes" sub="Pick the SKUs to print. Next you choose how many of each." onClose={onClose}
      foot={<div className="row" style={{ gap: 10, width: '100%' }}>
        {picked.size > 0 && <button className="btn" onClick={() => setPicked(new Set())}>Clear</button>}
        <button className="btn primary" style={{ marginLeft: 'auto' }} disabled={!picked.size} onClick={() => onNext(items.filter((i) => picked.has(i.id)))}>
          Next: {picked.size} SKU{picked.size === 1 ? '' : 's'}
        </button>
      </div>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <input className="inp" type="search" autoFocus placeholder="Search name or SKU" aria-label="Search SKUs" value={q} onChange={(e) => setQ(e.target.value)} />
        {cats.length > 0 && (
          <div className="chips" role="group" aria-label="Category">
            <button className="chip" aria-pressed={cat === 'all'} onClick={() => setCat('all')}>All</button>
            {cats.map((c) => <button key={c} className="chip" aria-pressed={cat === c} onClick={() => setCat(c)}>{c}</button>)}
          </div>
        )}
        <label className="small row" style={{ gap: 8 }}>
          <input type="checkbox" checked={allShown} onChange={() => setPicked((p) => { const n = new Set(p); list.forEach((i) => (allShown ? n.delete(i.id) : n.add(i.id))); return n; })} style={{ width: 18, height: 18 }} />
          Tick all {list.length} shown
        </label>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {list.map((i) => (
            <label key={i.id} className="row" style={{ gap: 10, padding: '8px 2px', borderBottom: '1px solid var(--line)', cursor: 'pointer', flexWrap: 'nowrap' }}>
              <input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i.id)} style={{ width: 20, height: 20, flex: 'none' }} />
              <span style={{ minWidth: 0 }}>
                <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{i.sku}</span>
                <span className="small" style={{ display: 'block' }}>{i.name}</span>
              </span>
            </label>
          ))}
          {!list.length && <div className="muted small" style={{ padding: 8 }}>No SKUs match.</div>}
        </div>
        {noSku > 0 && <div className="small muted">{noSku} item{noSku === 1 ? '' : 's'} without a SKU aren't listed. Give them a SKU in Inventory settings first.</div>}
      </div>
    </Sheet>
  );
}
