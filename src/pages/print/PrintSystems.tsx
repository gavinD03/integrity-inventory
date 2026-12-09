import { useMemo, useState } from 'react';
import { bars, JOB_TYPES, PART_ROW_CSS, partGroups, partRowsHtml, printHtml, useBuildBook } from '../../lib/build';
import { useData } from '../../lib/data';
import { SECTIONS, type BuildComponent, type BuildSystem, type Item, type JobType } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** Letter pages: every system's barcode, grouped by job type, with its notes and every part (pulled, verify and remove lines). */
function scanBookDocument(systems: BuildSystem[], dpi: number, byId: Map<string, BuildComponent>, itemById: (id: string) => Item | undefined): string {
  const groups = JOB_TYPES.map((t) => ({ t, list: systems.filter((x) => (x.job_type ?? 'treatment') === t.key) })).filter((g) => g.list.length);
  const body = groups.map((g) => `<h2>${esc(g.t.label)}</h2>${g.list.map((x) => {
    let code = ''; try { code = bars(x.code, 3.0, dpi); } catch { code = '<div class="bad">Code can’t be printed as a barcode</div>'; }
    const comps = SECTIONS.map((s) => byId.get(x.system_components.find((c) => c.section === s.key)?.component_id ?? '')).filter((c): c is BuildComponent => !!c && !c.is_none);
    const rows = partRowsHtml(partGroups(comps, x.system_items, itemById));
    return `<section class="sys"><div class="head"><div class="ident"><div class="code">${esc(x.code)}</div><div class="name">${esc(x.name)}</div>${x.notes ? `<div class="notes"><b>Notes:</b> ${esc(x.notes)}</div>` : ''}</div><div class="bc">${code}</div></div>
      ${rows ? `<table class="parts"><colgroup><col style="width:0.55in"><col><col style="width:1.7in"></colgroup><thead><tr><th class="q">Qty</th><th>Part</th><th>SKU</th></tr></thead>${rows}</table>` : '<div class="bad">No parts listed yet.</div>'}</section>`;
  }).join('')}`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title> </title><style>
    @page { size: letter; margin: 0.5in; }
    html, body { margin: 0; } body { font: 10pt Helvetica, Arial, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    h1 { font-size: 20pt; margin: 0 0 4pt; } .sub { font-size: 9pt; margin-bottom: 10pt; }
    h2 { font-size: 14pt; margin: 14pt 0 6pt; border-bottom: 3px solid #000; padding-bottom: 2pt; break-after: avoid; }
    .sys { border: 1.5px solid #000; border-radius: 6pt; padding: 8pt 10pt; margin-bottom: 12pt; }
    .head { display: flex; gap: 12pt; align-items: center; justify-content: space-between; break-inside: avoid; break-after: avoid; margin-bottom: 6pt; }
    .code { font: 800 16pt 'Courier New', monospace; } .name { font-size: 11pt; font-weight: 700; } .notes { font-size: 9pt; margin-top: 3pt; }
    .bc { flex: none; } .bars { display: block; fill: #000; height: 0.6in; }
    table.parts { width: 100%; border-collapse: collapse; table-layout: fixed; }
    .parts th { text-align: left; font-size: 8.5pt; border-bottom: 2.5px solid #000; padding: 2px; }
    .parts td { border-bottom: 1px solid #000; padding: 3px 2px; vertical-align: middle; font-size: 9.5pt; }
    .parts tr { break-inside: avoid; }
    .parts .nm { font-weight: 700; }
    .parts .q { text-align: right; font-weight: 800; padding-right: 8px; } .parts td.sku { font: 700 8.5pt 'Courier New', monospace; }
    ${PART_ROW_CSS}
    .bad { font-style: italic; }
  </style></head><body>${body}</body></html>`;
}

/** 4×6 stickers: each system starts its own sticker; long part lists carry onto the next one with the system code repeated. */
function scanStickersDocument(systems: BuildSystem[], dpi: number, byId: Map<string, BuildComponent>, itemById: (id: string) => Item | undefined): string {
  const body = systems.map((x) => {
    let code = ''; try { code = bars(x.code, 3.3, dpi); } catch { code = '<div class="bad">Code can’t be printed as a barcode</div>'; }
    const comps = SECTIONS.map((s) => byId.get(x.system_components.find((c) => c.section === s.key)?.component_id ?? '')).filter((c): c is BuildComponent => !!c && !c.is_none);
    const rows = partRowsHtml(partGroups(comps, x.system_items, itemById));
    const type = JOB_TYPES.find((t) => t.key === (x.job_type ?? 'treatment'))?.label ?? '';
    return `<section class="stk">
      <div class="top"><span class="code">${esc(x.code)}</span><span class="type">${esc(type)}</span></div>
      <div class="name">${esc(x.name)}</div>
      <div class="bc">${code}</div>
      ${x.notes ? `<div class="notes"><b>Notes:</b> ${esc(x.notes)}</div>` : ''}
      ${rows ? `<table class="parts"><colgroup><col style="width:0.42in"><col><col style="width:1.25in"></colgroup><thead><tr><th colspan="3" class="ctx">${esc(x.code)} · ${esc(x.name)}</th></tr><tr><th class="q">Qty</th><th>Part</th><th>SKU</th></tr></thead>${rows}</table>` : '<div class="bad">No parts listed yet.</div>'}
    </section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title> </title><style>
    @page { size: 4in 6in; margin: 0.18in; }
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font: 9.5pt Helvetica, Arial, sans-serif; color: #000; }
    .stk { break-after: page; page-break-after: always; display: flex; flex-direction: column; gap: 0.05in; }
    .stk:last-child { break-after: auto; page-break-after: auto; }
    .top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 3px solid #000; padding-bottom: 0.03in; }
    .code { font: 800 18pt 'Courier New', monospace; } .type { font-size: 10pt; font-weight: 700; }
    .name { font-size: 12pt; font-weight: 800; line-height: 1.15; }
    .bc { text-align: center; } .bars { display: block; fill: #000; height: 0.6in; margin: 0 auto; }
    .notes { font-size: 9pt; border: 1.5px solid #000; padding: 0.03in 0.05in; }
    table.parts { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 0.02in; }
    .parts th { text-align: left; font-size: 8.5pt; border-bottom: 2.5px solid #000; padding: 2px; }
    .parts th.ctx { font-size: 7.5pt; font-weight: 700; border-bottom: 0; padding: 0 2px 1px; }
    .parts td { border-bottom: 1.5px solid #000; padding: 4px 2px; vertical-align: middle; }
    .parts tr { break-inside: avoid; page-break-inside: avoid; }
    .parts .q { text-align: right; font-size: 12pt; font-weight: 800; padding-right: 6px; } .parts th.q { font-size: 8.5pt; }
    .parts .nm { font-size: 9.5pt; font-weight: 700; line-height: 1.15; word-break: break-word; }
    .parts td.sku { font: 700 8pt 'Courier New', monospace; word-break: break-all; }
    ${PART_ROW_CSS}
    .bad { font-style: italic; }
  </style></head><body>${body}</body></html>`;
}

export default function PrintSystems() {
  const book = useBuildBook();
  const { itemById } = useData();
  const compById = useMemo(() => new Map(book.components.map((c) => [c.id, c])), [book.components]);
  const [type, setType] = useState<JobType | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<'stickers' | 'letter'>('stickers');
  const [skip, setSkip] = useState<Set<string>>(new Set()); // unticked systems (everything starts ticked)
  const active = useMemo(() => book.systems.filter((x) => x.active), [book.systems]);
  const shown = active.filter((x) => type === 'all' || (x.job_type ?? 'treatment') === type);
  const picked = shown.filter((x) => !skip.has(x.id));
  const toggle = (id: string) => setSkip((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((x) => !skip.has(x.id));
  async function print() {
    setBusy(true);
    let dpi = 600; try { dpi = Number(localStorage.getItem('iwt-label-dpi')) || 600; } catch { /* storage blocked */ }
    await printHtml(format === 'stickers'
      ? scanStickersDocument(picked, dpi, compById, itemById)
      : scanBookDocument(picked, Math.max(dpi, 300), compById, itemById));
    setBusy(false);
  }
  return (
    <main className="page">
      <div>
        <h1>System scan book</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>Every system with its barcode and every part (including Verify lines). 4×6 stickers: each system gets its own sticker, so you can stick them anywhere. Letter: pages for a binder on a regular printer. Tick the systems you want. Archived systems are left out.</p>
      </div>
      <ErrorMsg error={book.error} />
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="chips" role="group" aria-label="Job type">
          <button className="chip" aria-pressed={type === 'all'} onClick={() => setType('all')}>All</button>
          {JOB_TYPES.map((t) => <button key={t.key} className="chip" aria-pressed={type === t.key} onClick={() => setType(t.key)}>{t.label}</button>)}
        </div>
        <div className="chips" role="group" aria-label="Paper">
          <button className="chip" aria-pressed={format === 'stickers'} onClick={() => setFormat('stickers')}>4×6 stickers</button>
          <button className="chip" aria-pressed={format === 'letter'} onClick={() => setFormat('letter')}>Letter pages</button>
        </div>
        <button className="btn primary" disabled={busy || !picked.length} onClick={print}>{busy ? 'Printing…' : `Print ${picked.length} system${picked.length === 1 ? '' : 's'}`}</button>
      </div>
      <section className="card flush">
        <div className="tbl"><table>
          <thead><tr><th style={{ width: 44 }}><input type="checkbox" aria-label="Tick all shown" checked={allOn} onChange={() => setSkip((p) => { const n = new Set(p); shown.forEach((x) => (allOn ? n.add(x.id) : n.delete(x.id))); return n; })} /></th><th>Code</th><th>Name</th><th>Type</th><th>Notes</th></tr></thead>
          <tbody>
            {shown.map((x) => <tr key={x.id} onClick={() => toggle(x.id)} style={{ cursor: 'pointer' }}><td><input type="checkbox" aria-label={`Print ${x.code}`} checked={!skip.has(x.id)} onChange={() => toggle(x.id)} onClick={(e) => e.stopPropagation()} /></td><td className="mono" style={{ fontWeight: 700 }}>{x.code}</td><td>{x.name}</td><td className="small">{JOB_TYPES.find((t) => t.key === (x.job_type ?? 'treatment'))?.label}</td><td className="small">{x.notes ?? ''}</td></tr>)}
            {!shown.length && <tr><td colSpan={5} className="muted">{book.loaded ? 'No active systems. Build them in Settings → Build book.' : 'Loading…'}</td></tr>}
          </tbody>
        </table></div>
      </section>
    </main>
  );
}
