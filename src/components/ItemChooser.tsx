import { useState } from 'react';
import { useData } from '../lib/data';
import type { Item } from '../lib/types';
import { ItemThumb } from './TechPicker';
import { Sheet } from './ui';

/** Field that picks one real inventory item (photo, SKU, barcode), never free text. */
export default function ItemChooser({ value, onChange, title, categories, placeholder = 'Pick from stock…', disabled }: {
  value: string | null;
  onChange: (id: string | null) => void;
  title: string;
  categories?: string[];   // starts filtered to these categories; "All" shows everything
  placeholder?: string;
  disabled?: boolean;
}) {
  const { items, itemById, qty, warehouse } = useData();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState<string>('');
  const picked = value ? itemById(value) : undefined;
  const cats = [...new Set(items.map((i) => i.category ?? 'Other'))].sort();
  const preferred = (categories ?? []).filter((c) => cats.includes(c));

  const q = search.trim().toLowerCase();
  const list = items
    .filter((i) => !cat || (i.category ?? 'Other') === cat)
    .filter((i) => !q || `${i.sku ?? ''} ${i.name}`.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));

  const choose = (i: Item) => { onChange(i.id); setOpen(false); };

  return (
    <>
      <div className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
        <button type="button" className="item-field" disabled={disabled} onClick={() => { setSearch(''); setCat(preferred.length === 1 ? preferred[0] : ''); setOpen(true); }}>
          {picked ? (
            <>
              <ItemThumb item={picked} size={36} />
              <span style={{ minWidth: 0, textAlign: 'left' }}>
                <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{picked.name}</span>
                <span className="small muted mono">{picked.sku ?? 'no SKU'}</span>
              </span>
            </>
          ) : <span className="muted">{placeholder}</span>}
        </button>
        {picked && !disabled && <button type="button" className="btn sm" aria-label={`Clear ${title}`} onClick={() => onChange(null)}>✕</button>}
      </div>

      {open && (
        <Sheet title={title} sub="Pick an item from inventory" onClose={() => setOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' }}>
            <input className="inp" type="search" autoFocus placeholder="Search SKU or name" aria-label="Search items" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="chips chip-scroll" role="group" aria-label="Category">
              <button type="button" className="chip" aria-pressed={!cat} onClick={() => setCat('')}>All</button>
              {[...preferred, ...cats.filter((c) => !preferred.includes(c))].map((c) => (
                <button key={c} type="button" className="chip" aria-pressed={cat === c} onClick={() => setCat(cat === c ? '' : c)}>{c}</button>
              ))}
            </div>
            {list.length === 0 && <div className="small muted" style={{ padding: 8 }}>Nothing matches. Add the item under Warehouse manager → Add item first.</div>}
            {list.map((i) => (
              <button key={i.id} type="button" className="pick-row tap-row" onClick={() => choose(i)} style={i.id === value ? { background: 'var(--accent-soft)' } : undefined}>
                <ItemThumb item={i} />
                <div className="grow" style={{ textAlign: 'left' }}>
                  <div style={{ fontWeight: 600 }}>{i.name}</div>
                  <div className="small muted">{[i.sku, i.category, `${qty(i.id, warehouse?.id)} in warehouse`].filter(Boolean).join(' · ')}</div>
                </div>
                <span className="btn sm primary" aria-hidden>{i.id === value ? 'Picked' : 'Pick'}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}
