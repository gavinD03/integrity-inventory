import { useMemo, useState } from 'react';
import { useData } from '../../lib/data';
import { ACTION_LABEL, useBuildBook } from '../../lib/build';
import { SECTIONS, type Section } from '../../lib/types';
import { ItemThumb } from '../../components/TechPicker';
import { ErrorMsg } from '../../components/ui';

/** Read-only view of the build book for sales: what each code is and what goes into it. Editing lives in Settings → Build book. */
export default function Lookbook() {
  const { itemById } = useData();
  const book = useBuildBook();
  const [section, setSection] = useState<Section | '' | 'systems'>('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const byId = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);

  const shown = book.components
    .filter((c) => c.active)
    .filter((c) => section !== 'systems' && (!section || c.section === section))
    .filter((c) => !search || `${c.code} ${c.name}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <main className="page" style={{ maxWidth: 1000 }}>
      <div className="page-head">
        <div>
          <h1>Lookbook</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>Every head, tank, finish and brine code, and what goes into it.</p>
        </div>
        <input className="inp" type="search" placeholder="Search code or name" aria-label="Search codes" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 260 }} />
      </div>
      <div className="chips chip-scroll" role="group" aria-label="Section">
        <button className="chip" aria-pressed={!section} onClick={() => setSection('')}>All</button>
        <button className="chip" aria-pressed={section === 'systems'} onClick={() => setSection('systems')}>Systems</button>
        {SECTIONS.map((s) => <button key={s.key} className="chip" aria-pressed={section === s.key} onClick={() => setSection(s.key)}>{s.label}</button>)}
      </div>
      <ErrorMsg error={book.error} />
      {(section === '' || section === 'systems') && book.systems.filter((x) => x.active && (!search || `${x.code} ${x.name}`.toLowerCase().includes(search.toLowerCase()))).map((x) => (
        <div key={x.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="row" style={{ gap: 10 }}><span className="pill dark-pill">System</span><span className="mono" style={{ fontWeight: 800 }}>{x.code}</span><b>{x.name}</b></span>
          </div>
          <div className="chips">
            {SECTIONS.map((s) => { const c = byId.get(x.system_components.find((k) => k.section === s.key)?.component_id ?? ''); return c ? <button key={s.key} type="button" className="chip" onClick={() => { setSection(''); setSearch(''); setOpen(c.id); }}>{s.label}: <span className="mono">&nbsp;{c.code}</span></button> : null; })}
          </div>
          {x.system_items.length > 0 && <div className="small muted">Other: {x.system_items.map((i) => `${itemById(i.item_id)?.name ?? 'item'}${i.qty !== 1 ? ` × ${i.qty}` : ''}`).join(' · ')}</div>}
          {x.notes && <div className="small">{x.notes}</div>}
        </div>
      ))}
      {book.loaded && section !== 'systems' && shown.length === 0 && <div className="card muted">No codes here yet.</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {shown.map((c) => {
          const isOpen = open === c.id;
          const parts = c.component_parts ?? [];
          const conflicts = book.conflicts
            .filter((x) => x.component_a === c.id || x.component_b === c.id)
            .map((x) => byId.get(x.component_a === c.id ? x.component_b : x.component_a)?.code)
            .filter(Boolean);
          return (
            <div key={c.id} className="card flush">
              <button type="button" className="pick-row tap-row" style={{ padding: '14px 16px' }} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : c.id)}>
                <span className="pill grey" style={{ minWidth: 56, textAlign: 'center' }}>{SECTIONS.find((s) => s.key === c.section)?.label}</span>
                <span className="mono" style={{ fontWeight: 800, minWidth: 90, textAlign: 'left' }}>{c.code}</span>
                <span className="grow" style={{ textAlign: 'left', fontWeight: 600 }}>{c.name}</span>
                <span className="small muted">{c.is_none ? 'none' : `${parts.length} line${parts.length === 1 ? '' : 's'}`} · rev {c.revision}</span>
              </button>
              {isOpen && (
                <div style={{ padding: '0 16px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {c.base_item_id && (() => { const b = itemById(c.base_item_id); return (
                    <div className="pick-row">
                      <span className="pill dark-pill" style={{ minWidth: 64, textAlign: 'center' }}>Base</span>
                      {b && <ItemThumb item={b} size={40} />}
                      <div className="grow"><div style={{ fontWeight: 700 }}>{b?.name ?? 'Archived item'}{Number(c.base_qty) !== 1 ? ` × ${c.base_qty}` : ''}</div><div className="small muted">{[b?.sku, 'prebuilt, comes with the parts below'].filter(Boolean).join(' · ')}</div></div>
                    </div>
                  ); })()}
                  {parts.length === 0 && !c.base_item_id && <div className="small muted">{c.is_none ? 'This is the “none” option.' : 'No parts listed yet.'}</div>}
                  {parts.map((p) => {
                    const it = p.item_id ? itemById(p.item_id) : undefined;
                    const back = p.returns_item_id ? itemById(p.returns_item_id) : undefined;
                    return (
                      <div key={p.line_no} className="pick-row">
                        <span className={`pill ${p.action === 'verify' ? 'grey' : p.action === 'remove' ? 'amber' : 'ok'}`} style={{ minWidth: 64, textAlign: 'center' }}>{ACTION_LABEL[p.action]}</span>
                        {it && <ItemThumb item={it} size={40} />}
                        <div className="grow">
                          <div style={{ fontWeight: 600 }}>{p.action === 'verify' ? (p.label || p.spec || '—') : (it?.name ?? '—')}{p.qty !== 1 ? ` × ${p.qty}` : ''}</div>
                          <div className="small muted">{[it?.sku, p.action === 'verify' ? (p.label ? p.spec : null) : p.spec, back ? `replaces ${back.name}` : null].filter(Boolean).join(' · ')}</div>
                        </div>
                      </div>
                    );
                  })}
                  {c.notes && <div className="note small"><b>Note:</b> {c.notes}</div>}
                  {conflicts.length > 0 && <div className="small" style={{ color: 'var(--warn)' }}>Can’t be used with: {conflicts.join(', ')}</div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}
