import { useMemo, useState } from 'react';
import { bars, JOB_TYPES, printHtml, useBuildBook } from '../../lib/build';
import type { BuildSystem, JobType } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** Letter pages: every system's code as a barcode, grouped by job type, with its notes. */
function scanBookDocument(systems: BuildSystem[], dpi: number): string {
  const groups = JOB_TYPES.map((t) => ({ t, list: systems.filter((x) => (x.job_type ?? 'treatment') === t.key) })).filter((g) => g.list.length);
  const body = groups.map((g) => `<h2>${esc(g.t.label)}</h2><div class="grid">${g.list.map((x) => {
    let code = ''; try { code = bars(x.code, 3.0, dpi); } catch { code = '<div class="bad">Code can’t be printed as a barcode</div>'; }
    return `<div class="card"><div class="code">${esc(x.code)}</div><div class="name">${esc(x.name)}</div>${code}${x.notes ? `<div class="notes"><b>Notes:</b> ${esc(x.notes)}</div>` : ''}</div>`;
  }).join('')}</div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>System scan book</title><style>
    @page { size: letter; margin: 0.5in; }
    html, body { margin: 0; } body { font: 10pt Helvetica, Arial, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    h1 { font-size: 20pt; margin: 0 0 4pt; } .sub { font-size: 9pt; margin-bottom: 10pt; }
    h2 { font-size: 13pt; margin: 12pt 0 6pt; border-bottom: 2px solid #000; padding-bottom: 2pt; break-after: avoid; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10pt; }
    .card { border: 1.5px solid #000; border-radius: 6pt; padding: 8pt 10pt; break-inside: avoid; page-break-inside: avoid; display: flex; flex-direction: column; gap: 4pt; }
    .code { font: 800 15pt 'Courier New', monospace; } .name { font-size: 10.5pt; font-weight: 700; }
    .bars { display: block; fill: #000; height: 0.6in; margin: 4pt auto; }
    .notes { font-size: 9pt; } .bad { font-style: italic; }
  </style></head><body><h1>System scan book</h1><div class="sub">Integrity Water Treatment · printed ${new Date().toLocaleDateString()} · scan a system in Shop builds to see its build sheet and the jobs waiting on it.</div>${body}</body></html>`;
}

export default function PrintSystems() {
  const book = useBuildBook();
  const [type, setType] = useState<JobType | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const active = useMemo(() => book.systems.filter((x) => x.active), [book.systems]);
  const shown = active.filter((x) => type === 'all' || (x.job_type ?? 'treatment') === type);
  async function print() {
    setBusy(true);
    let dpi = 600; try { dpi = Number(localStorage.getItem('iwt-label-dpi')) || 600; } catch { /* storage blocked */ }
    await printHtml(scanBookDocument(shown, Math.max(dpi, 300)));
    setBusy(false);
  }
  return (
    <main className="page">
      <div>
        <h1>System scan book</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>Every active system with its barcode, on letter paper for a binder at the shop bench. Prints on a regular printer, not the label printer. Archived systems are left out.</p>
      </div>
      <ErrorMsg error={book.error} />
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="chips" role="group" aria-label="Job type">
          <button className="chip" aria-pressed={type === 'all'} onClick={() => setType('all')}>All</button>
          {JOB_TYPES.map((t) => <button key={t.key} className="chip" aria-pressed={type === t.key} onClick={() => setType(t.key)}>{t.label}</button>)}
        </div>
        <button className="btn primary" disabled={busy || !shown.length} onClick={print}>{busy ? 'Printing…' : `Print ${shown.length} system${shown.length === 1 ? '' : 's'}`}</button>
      </div>
      <section className="card flush">
        <div className="tbl"><table>
          <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Notes</th></tr></thead>
          <tbody>
            {shown.map((x) => <tr key={x.id}><td className="mono" style={{ fontWeight: 700 }}>{x.code}</td><td>{x.name}</td><td className="small">{JOB_TYPES.find((t) => t.key === (x.job_type ?? 'treatment'))?.label}</td><td className="small">{x.notes ?? ''}</td></tr>)}
            {!shown.length && <tr><td colSpan={4} className="muted">{book.loaded ? 'No active systems. Build them in Settings → Build book.' : 'Loading…'}</td></tr>}
          </tbody>
        </table></div>
      </section>
    </main>
  );
}
