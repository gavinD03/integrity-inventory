// Fixed-layout labels printed from the Labels app (not tied to an item or job).
// Each template returns one full HTML document sized for the thermal printer.

export interface LabelTemplate {
  id: string;
  name: string;
  size: string;
  description: string;
  /** One label's markup (inside a 4in × 6in box). */
  body: () => string;
}

const COMPANY = 'Integrity Water Treatment';
const PHONE = '904-868-3609';

/** A 12-row log: title, numbered rows, company line. cols = [header, width %] (the # column takes 6%). */
const logLabel = (title: string, cols: [string, number][], legend?: string, note?: string): string => {
  const rows = Array.from({ length: 12 }, (_, i) => `<tr><td class="n">${i + 1}</td>${cols.map(() => '<td></td>').join('')}</tr>`).join('');
  return `<h1>${title}</h1>
  <table>
    <colgroup><col style="width:6%">${cols.map(([, w]) => `<col style="width:${w}%">`).join('')}</colgroup>
    <thead><tr><th>#</th>${cols.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${legend ? `<div class="legend">${legend}</div>` : ''}
  ${note ? `<div class="note">${note}</div>` : ''}
  <div class="co"><b>${COMPANY}</b><span>${PHONE}</span></div>`;
};

const saltLog = () => logLabel('Monthly Salt<br>Maintenance Log',
  [['Date', 19], ['Level before', 15], ['Level after', 15], ['Lbs added', 15], ['Hardness level', 15], ['Tech initials', 15]]);

const peroxideLog = () => logLabel('Monthly <span class="f">H<sub>2</sub>O<sub>2</sub></span><br>Maintenance Log',
  [['Date', 22], ['Jug(s) added', 17], ['Percentage', 19], ['Smell<br>(0–3)', 17], ['Tech initials', 19]],
  '<b>Smell:</b> 0 = none &nbsp;·&nbsp; 1 = faint &nbsp;·&nbsp; 2 = noticeable &nbsp;·&nbsp; 3 = strong',
  'Refill main jug every month');

const chlorineLog = () => logLabel('Monthly <span class="f">NaOCl</span><br>Maintenance Log',
  [['Date', 22], ['Jug(s) added', 17], ['Percentage', 19], ['Chlorine residual (ppm)', 17], ['Tech initials', 19]],
  undefined,
  'Refill main jug every month');

export const LABEL_TEMPLATES: LabelTemplate[] = [
  {
    id: 'salt-log',
    name: 'Monthly salt maintenance log',
    size: '4 × 6 in, portrait',
    description: '12 rows, one per visit. Goes on the brine tank.',
    body: saltLog,
  },
  {
    id: 'peroxide-log',
    name: 'Monthly H₂O₂ (peroxide) maintenance log',
    size: '4 × 6 in, portrait',
    description: '12 rows, one per visit. Goes on the peroxide tank.',
    body: peroxideLog,
  },
  {
    id: 'chlorine-log',
    name: 'Monthly NaOCl (chlorine) maintenance log',
    size: '4 × 6 in, portrait',
    description: '12 rows, one per visit. Goes on the chlorine tank.',
    body: chlorineLog,
  },
];

const CSS = `@page { size: 4in 6in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: Inter, Arial, Helvetica, sans-serif; }
  .lbl { width: 4in; height: 6in; padding: 0.25in; display: flex; flex-direction: column; justify-content: center; gap: 0.1in; overflow: hidden; page-break-after: always; break-after: page; }
  .lbl:last-child { page-break-after: auto; break-after: auto; }
  h1 .f { text-transform: none; }
  h1 sub { font-size: 0.6em; vertical-align: baseline; position: relative; top: 0.2em; text-transform: none; }
  h1 { margin: 0; font-size: 18pt; line-height: 1.1; font-weight: 800; text-transform: uppercase; letter-spacing: 0.01em; border-bottom: 3px solid #000; padding-bottom: 0.08in; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1.5px solid #000; }
  th { padding: 3px 1px; font-size: 7.5pt; line-height: 1.15; font-weight: 700; text-align: center; vertical-align: middle; }
  td { height: 0.3in; }
  td.n { text-align: center; font-size: 8pt; font-weight: 700; }
  .legend { font-size: 8.5pt; text-align: center; }
  .note { font-size: 10pt; font-weight: 800; text-align: center; text-transform: uppercase; border: 2px solid #000; padding: 0.04in; }
  .co { display: flex; justify-content: space-between; align-items: baseline; border-top: 3px solid #000; padding-top: 0.06in; font-size: 10pt; }
  .co b { font-weight: 800; text-transform: uppercase; letter-spacing: 0.02em; } .co span { font-weight: 700; }`;

export function labelDocument(t: LabelTemplate, copies: number): string {
  const n = Math.max(1, Math.min(100, Math.floor(copies) || 1));
  const one = `<div class="lbl">${t.body()}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${t.name}</title><style>${CSS}</style></head><body>${one.repeat(n)}</body></html>`;
}

/** Same document for an on-screen preview (one label). */
export function labelPreview(t: LabelTemplate): string {
  return labelDocument(t, 1);
}

const escHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export interface TicketSlip {
  code: string; type: string; when: string; from: string; to: string; by: string;
  jobRef: string | null; note: string | null; status: string;
  lines: { qty: number; name: string; sku: string; serial: string | null }[];
}

/** 4 × 6 ticket slips, one per ticket. Long tickets run onto a second label. */
export function ticketSlipsDocument(slips: TicketSlip[]): string {
  const body = slips.map((t) => `<div class="slip">
    <div class="top"><span class="code">${escHtml(t.code)}</span><span class="st">${escHtml(t.status)}</span></div>
    <div class="type">${escHtml(t.type)}</div>
    <div class="meta"><div><b>From</b> ${escHtml(t.from)}</div><div><b>To</b> ${escHtml(t.to)}</div>
      <div><b>Date</b> ${escHtml(t.when)}</div><div><b>By</b> ${escHtml(t.by)}</div>
      ${t.jobRef ? `<div><b>Job</b> ${escHtml(t.jobRef)}</div>` : ''}</div>
    <table><thead><tr><th class="q">Qty</th><th>Item</th></tr></thead><tbody>
      ${t.lines.map((l) => `<tr><td class="q">${l.qty}</td><td>${escHtml(l.name)}<div class="sku">${escHtml(l.sku)}${l.serial ? ` · SN ${escHtml(l.serial)}` : ''}</div></td></tr>`).join('')}
    </tbody></table>
    <div class="tot">${t.lines.length} line${t.lines.length === 1 ? '' : 's'} · ${t.lines.reduce((a, l) => a + l.qty, 0)} pcs</div>
    ${t.note ? `<div class="note"><b>Note</b> ${escHtml(t.note)}</div>` : ''}
  </div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Tickets</title><style>
    @page { size: 4in 6in; margin: 0.2in; }
    * { box-sizing: border-box; }
    html, body { margin: 0; background: #fff; color: #000; font: 10pt Inter, Arial, Helvetica, sans-serif; }
    .slip { break-after: page; page-break-after: always; display: flex; flex-direction: column; gap: 0.06in; }
    .slip:last-child { break-after: auto; page-break-after: auto; }
    .top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 3px solid #000; padding-bottom: 0.04in; }
    .code { font: 800 22pt 'Courier New', monospace; } .st { font-weight: 800; text-transform: uppercase; font-size: 10pt; }
    .type { font-size: 13pt; font-weight: 800; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; font-size: 9.5pt; }
    table { width: 100%; border-collapse: collapse; } th, td { border-bottom: 1.5px solid #000; padding: 3px 2px; text-align: left; vertical-align: top; }
    th { font-size: 9pt; border-bottom-width: 2.5px; } .q { width: 0.5in; font-weight: 800; text-align: right; padding-right: 8px; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    .sku { font: 8.5pt 'Courier New', monospace; } .tot { font-weight: 800; text-align: right; } .note { font-size: 9.5pt; }
  </style></head><body>${body}</body></html>`;
}
