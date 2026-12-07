import { useState } from 'react';
import { printHtml } from '../../lib/build';
import { LABEL_TEMPLATES, labelDocument, labelPreview, type LabelTemplate } from '../../lib/printLabels';

/** Printable logs and forms that aren't tied to one item or job. */
export default function PrintLogs() {
  return (
    <main className="page">
      <div>
        <h1>Maintenance logs</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>
          Pick a log, set how many, and print. In the print window choose your thermal printer, paper 4 × 6 in, scale 100% (no “fit to page”).
        </p>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
        {LABEL_TEMPLATES.map((t) => <LabelCard key={t.id} t={t} />)}
      </div>
    </main>
  );
}

function LabelCard({ t }: { t: LabelTemplate }) {
  const [copies, setCopies] = useState(1);
  const [busy, setBusy] = useState(false);
  const set = (n: number) => setCopies(Math.max(1, Math.min(100, Math.floor(n) || 1)));
  return (
    <section className="card" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start', maxWidth: 560 }}>
      <div style={{ width: 192, height: 288, border: '1px solid var(--line, #ccc)', borderRadius: 6, overflow: 'hidden', background: '#fff', flex: 'none' }}>
        <iframe title={`${t.name} preview`} srcDoc={labelPreview(t)} tabIndex={-1}
          style={{ width: 384, height: 576, border: 0, transform: 'scale(0.5)', transformOrigin: '0 0', pointerEvents: 'none' }} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 200, flex: 1 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t.name}</h2>
          <div className="small muted">{t.size}</div>
        </div>
        <p className="small" style={{ margin: 0 }}>{t.description}</p>
        <label className="small" htmlFor={`copies-${t.id}`} style={{ fontWeight: 600 }}>Copies</label>
        <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
          <button type="button" className="btn" aria-label="One fewer" onClick={() => set(copies - 1)} disabled={copies <= 1}>−</button>
          <input id={`copies-${t.id}`} className="inp" type="number" inputMode="numeric" min={1} max={100} value={copies}
            onChange={(e) => set(Number(e.target.value))} style={{ width: 72, textAlign: 'center' }} />
          <button type="button" className="btn" aria-label="One more" onClick={() => set(copies + 1)} disabled={copies >= 100}>+</button>
        </div>
        <button type="button" className="btn primary" disabled={busy}
          onClick={async () => { setBusy(true); await printHtml(labelDocument(t, copies)); setBusy(false); }}>
          {busy ? 'Printing…' : `Print ${copies} label${copies === 1 ? '' : 's'}`}
        </button>
      </div>
    </section>
  );
}
