// Bin labels: Code 128, drawn as vector bars. When a SKU is too long for clean bars on a 2" label,
// the bars carry the item's short numeric bin code (a linked barcode) and the SKU is printed as text.
// Formats: Avery 5160 (30 per letter sheet, 1" x 2-5/8"), 2" x 1" thermal, and 4" x 6" for big items.
import { CODE128 } from 'jsbarcode/bin/barcodes/CODE128';

export function code128Bits(text: string): string {
  const b = new CODE128(text, {});
  if (!b.valid()) throw new Error(`Can't encode "${text}" as Code 128`);
  return b.encode().data;
}

export interface LabelSpec {
  sku: string;
  /** What the bars encode, if not the SKU (a short bin code for long SKUs). */
  code?: string;
  name: string;
  size: string;
  /** Extra lines for the 4" × 6" label. */
  details?: {
    category?: string | null;
    supplier?: string | null;
    perBox?: number | null;
    stocked?: string | null;
    serial?: boolean;
    shelfLife?: number | null;
    truckPar?: number | null;
    notes?: string | null;
  };
}

export type LabelFormat = 'avery5160' | 'thermal2x1' | 'label4x6';

type Doc = import('jspdf').jsPDF;

const IN = 72; // pt per inch

/** Draws one label with its top-left at (x, y), size w × h (points). */
function drawLabel(doc: Doc, l: LabelSpec, x: number, y: number, w: number, h: number, compact = false) {
  const pad = (compact ? 0.05 : 0.08) * IN;
  const quiet = (compact ? 0.08 : 0.1) * IN; // quiet zone each side of the bars
  // Top row: short name (left) and size (right, large)
  doc.setFont('helvetica', 'bold');
  const sizeFs = Math.min(16, h * 0.22);
  doc.setFontSize(sizeFs);
  const sizeW = l.size ? doc.getTextWidth(l.size) : 0;
  if (l.size) doc.text(l.size, x + w - pad - sizeW, y + pad + sizeFs * 0.8);
  doc.setFont('helvetica', 'normal');
  const nameFs = Math.min(8, h * 0.12);
  doc.setFontSize(nameFs);
  const maxNameW = w - 2 * pad - sizeW - 4;
  let name = l.name;
  while (name.length > 3 && doc.getTextWidth(name) > maxNameW) name = name.slice(0, -2);
  if (name !== l.name) name = name.replace(/\s+\S*$/, '') + '…';
  doc.text(name, x + pad, y + pad + nameFs * 0.85);

  // Bars
  const bits = code128Bits(l.code ?? l.sku);
  const barTop = y + pad + sizeFs + 2;
  const skuFs = Math.min(8, h * 0.12);
  const barH = h - (barTop - y) - pad - skuFs - 2;
  const avail = w - 2 * (pad + quiet);
  const m = avail / bits.length;
  const startX = x + pad + quiet + (avail - m * bits.length) / 2;
  doc.setFillColor(0, 0, 0);
  let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === '1') { run++; continue; }
    if (run) doc.rect(startX + (i - run) * m, barTop, run * m, barH, 'F');
    run = 0;
  }
  // SKU text under the bars
  doc.setFont('courier', 'bold');
  doc.setFontSize(skuFs);
  const tw = doc.getTextWidth(l.sku);
  doc.text(l.sku, x + (w - tw) / 2, y + h - pad);
}

/** skip = blank positions to leave at the start of the first Avery sheet (for partly used sheets). */
function detailRows(l: LabelSpec): [string, string][] {
  const d = l.details ?? {};
  const rows: [string, string][] = [];
  if (d.supplier) rows.push(['Supplier', d.supplier]);
  if (d.perBox) rows.push(['Per box', `${d.perBox}`]);
  if (d.stocked) rows.push(['Stocked', d.stocked]);
  if (d.truckPar) rows.push(['Truck par', `${d.truckPar}`]);
  if (d.shelfLife) rows.push(['Shelf life', `${d.shelfLife} mo`]);
  if (d.serial) rows.push(['Serial', 'Record the serial number']);
  return rows;
}

/** 4" × 6" portrait label for big items: name, size, big Code 128 and item details. */
function draw4x6(doc: Doc, l: LabelSpec) {
  const W = 4 * IN, H = 6 * IN, pad = 0.2 * IN;
  const d = l.details ?? {};
  doc.setTextColor(0, 0, 0);
  let y = pad;
  if (d.category) { doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(d.category.toUpperCase(), pad, y + 9); y += 16; }
  const sizeW = l.size ? (doc.setFont('helvetica', 'bold'), doc.setFontSize(30), doc.getTextWidth(l.size)) : 0;
  if (l.size) doc.text(l.size, W - pad - sizeW, y + 26);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22);
  const nameLines = (doc.splitTextToSize(l.name, W - 2 * pad - (sizeW ? sizeW + 10 : 0)) as string[]).slice(0, 3);
  nameLines.forEach((ln, i) => doc.text(ln, pad, y + 20 + i * 24));
  y += 20 + nameLines.length * 24 + 6;
  doc.setLineWidth(1.2); doc.line(pad, y, W - pad, y); y += 14;
  // Code 128 across the label
  const bits = code128Bits(l.sku);
  const avail = W - 2 * pad - 0.2 * IN; const m = avail / bits.length; const bx = pad + 0.1 * IN; const bh = 1.1 * IN;
  doc.setFillColor(0, 0, 0);
  let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === '1') { run++; continue; }
    if (run) doc.rect(bx + (i - run) * m, y, run * m, bh, 'F');
    run = 0;
  }
  y += bh + 18;
  doc.setFont('courier', 'bold'); doc.setFontSize(16);
  doc.text(l.sku, (W - doc.getTextWidth(l.sku)) / 2, y); y += 14;
  doc.line(pad, y, W - pad, y); y += 12;
  // Details
  const tx = pad; let ty = y + 10;
  for (const [k, v] of detailRows(l)) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text(k.toUpperCase(), tx, ty);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    const vl = (doc.splitTextToSize(v, W - pad - tx) as string[]).slice(0, 2);
    vl.forEach((ln, i) => doc.text(ln, tx, ty + 13 + i * 13));
    ty += 30 + (vl.length - 1) * 13;
  }
  y = ty + 4;
  if (d.notes) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    (doc.splitTextToSize(d.notes, W - 2 * pad) as string[]).slice(0, Math.max(0, Math.floor((H - pad - 20 - y) / 12))).forEach((ln, i) => doc.text(ln, pad, y + 10 + i * 12));
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`Integrity Water Treatment · printed ${new Date().toLocaleDateString()}`, pad, H - pad + 4);
}

export async function buildLabelPdf(labels: LabelSpec[], format: LabelFormat, skip = 0): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  if (format === 'label4x6') {
    const doc = new jsPDF({ unit: 'pt', format: [4 * IN, 6 * IN], orientation: 'portrait' });
    labels.forEach((l, i) => { if (i > 0) doc.addPage([4 * IN, 6 * IN], 'portrait'); draw4x6(doc, l); });
    doc.viewerPreferences({ PrintScaling: 'None', PickTrayByPDFSize: true });
    return doc.output('blob');
  }
  if (format === 'thermal2x1') {
    const doc = new jsPDF({ unit: 'pt', format: [2 * IN, 1 * IN], orientation: 'landscape' });
    labels.forEach((l, i) => {
      if (i > 0) doc.addPage([2 * IN, 1 * IN], 'landscape');
      drawLabel(doc, l, 0, 0, 2 * IN, 1 * IN, true);
    });
    doc.viewerPreferences({ PrintScaling: 'None', PickTrayByPDFSize: true });
    return doc.output('blob');
  }
  // Avery 5160: letter, 3 columns x 10 rows, label 2.625" x 1", top margin 0.5", left 0.1875", column pitch 2.75"
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' });
  labels.forEach((l, n) => {
    const i = n + Math.max(0, Math.min(29, skip));
    const slot = i % 30;
    if (n > 0 && slot === 0) doc.addPage('letter', 'portrait');
    const col = slot % 3;
    const row = Math.floor(slot / 3);
    drawLabel(doc, l, (0.1875 + col * 2.75) * IN, (0.5 + row * 1) * IN, 2.625 * IN, 1 * IN);
  });
  doc.viewerPreferences({ PrintScaling: 'None' });
  return doc.output('blob');
}

/** Longest SKU that still prints at ≥2 printer dots per bar on a 203 dpi 2" thermal label (15 decoded, 17+ failed in testing). */
export const THERMAL_203_MAX_SKU = 15;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/**
 * One 2" × 1" label as HTML. Each barcode module is a whole number of printer dots
 * (e.g. 2 dots at 203 dpi), so every bar prints the same width instead of being rounded unevenly.
 */
/** Whole printer dots per module for Code 128 across widthIn, keeping ~0.05" quiet each side. 0 = won't fit at 2+ dots. */
export function barDots(sku: string, widthIn: number, dpi: number): number {
  const bits = code128Bits(sku).length;
  const usable = Math.floor((widthIn - 0.1) * dpi);
  const dots = Math.floor(usable / bits);
  return dots >= 2 ? dots : 0;
}

function thermalLabelHtml(l: LabelSpec, dpi: number): string {
  const enc = l.code ?? l.sku;
  const bits = code128Bits(enc);
  const dots = Math.max(1, barDots(enc, 2, dpi) || Math.floor(((2 - 0.1) * dpi) / bits.length));
  const barsIn = (bits.length * dots) / dpi;
  let rects = '';
  let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === '1') { run++; continue; }
    if (run) rects += `<rect x="${i - run}" y="0" width="${run}" height="1"/>`;
    run = 0;
  }
  return `<div class="lbl"><div class="top"><span class="name">${esc(l.name)}</span>${l.size ? `<span class="size">${esc(l.size)}</span>` : ''}</div>`
    + `<svg class="bars" style="width:${barsIn.toFixed(4)}in" viewBox="0 0 ${bits.length} 1" preserveAspectRatio="none" shape-rendering="crispEdges">${rects}</svg>`
    + `<div class="sku">${esc(l.sku)}</div></div>`;
}

/**
 * Prints 2" × 1" labels straight from the browser. The page declares its paper as 2in × 1in (@page),
 * so the print dialog uses label-sized pages instead of the default Letter sheet.
 */
export function thermalLabelsDocument(labels: LabelSpec[], dpi = 203): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>IWT labels</title><style>
    @page { size: 2in 1in; margin: 0; }
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .lbl { width: 2in; height: 1in; box-sizing: border-box; padding: 0.05in 0.1in; display: flex; flex-direction: column; overflow: hidden; break-after: page; page-break-after: always; font-family: Helvetica, Arial, sans-serif; color: #000; }
    .lbl:last-child { break-after: auto; page-break-after: auto; }
    .top { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; height: 0.2in; }
    .name { font-size: 8pt; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .size { font-size: 14pt; font-weight: 700; white-space: nowrap; }
    .bars { display: block; margin: 0 auto; flex: 1; min-height: 0; fill: #000; }
    .sku { font: 700 8pt 'Courier New', Courier, monospace; text-align: center; height: 0.13in; line-height: 0.13in; }
  </style></head><body>${labels.map((l) => thermalLabelHtml(l, dpi)).join('')}</body></html>`;
}

/** 4" × 6" label as HTML for a 4×6 thermal printer, bars a whole number of dots wide. */
function label4x6Html(l: LabelSpec, dpi: number): string {
  const bits = code128Bits(l.sku);
  const dots = Math.max(1, Math.floor(((4 - 0.5) * dpi) / bits.length));
  const barsIn = (bits.length * dots) / dpi;
  let rects = ''; let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === '1') { run++; continue; }
    if (run) rects += `<rect x="${i - run}" y="0" width="${run}" height="1"/>`;
    run = 0;
  }
  const d = l.details ?? {};
  const rows = detailRows(l).map(([k, v]) => `<div class="dk">${esc(k)}</div><div class="dv">${esc(v)}</div>`).join('');
  return `<div class="big">`
    + `${d.category ? `<div class="cat">${esc(d.category)}</div>` : ''}`
    + `<div class="hd"><div class="nm">${esc(l.name)}</div>${l.size ? `<div class="sz">${esc(l.size)}</div>` : ''}</div>`
    + `<svg class="bb" style="width:${barsIn.toFixed(4)}in" viewBox="0 0 ${bits.length} 1" preserveAspectRatio="none" shape-rendering="crispEdges">${rects}</svg>`
    + `<div class="bsku">${esc(l.sku)}</div>`
    + `<div class="dl">${rows}</div>`
    + `${d.notes ? `<div class="nt">${esc(d.notes)}</div>` : ''}`
    + `<div class="ft">Integrity Water Treatment · printed ${new Date().toLocaleDateString()}</div></div>`;
}

export function label4x6Document(labels: LabelSpec[], dpi = 203): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>IWT 4x6 labels</title><style>
    @page { size: 4in 6in; margin: 0; }
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: Helvetica, Arial, sans-serif; color: #000; }
    .big { width: 4in; height: 6in; box-sizing: border-box; padding: 0.2in; display: flex; flex-direction: column; overflow: hidden; break-after: page; page-break-after: always; }
    .big:last-child { break-after: auto; page-break-after: auto; }
    .cat { font-size: 10pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .hd { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.1in; border-bottom: 1.5pt solid #000; padding-bottom: 0.08in; margin-bottom: 0.14in; }
    .nm { font-size: 22pt; font-weight: 800; line-height: 1.1; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .sz { font-size: 30pt; font-weight: 800; white-space: nowrap; }
    .bb { display: block; height: 1.1in; margin: 0 auto; fill: #000; }
    .bsku { font: 700 16pt 'Courier New', Courier, monospace; text-align: center; margin: 0.06in 0 0.1in; border-bottom: 1.5pt solid #000; padding-bottom: 0.08in; }
    .dl { display: grid; grid-template-columns: auto 1fr; gap: 0.06in 0.15in; align-content: start; font-size: 13pt; padding-top: 0.04in; }
    .dk { font-size: 9pt; text-transform: uppercase; letter-spacing: .05em; align-self: center; }
    .dv { font-weight: 700; overflow-wrap: anywhere; }
    .nt { margin-top: 0.1in; font-size: 10pt; line-height: 1.25; flex: 1; overflow: hidden; }
    .ft { margin-top: auto; font-size: 8pt; }
  </style></head><body>${labels.map((l) => label4x6Html(l, dpi)).join('')}</body></html>`;
}

export function printThermalLabels(labels: LabelSpec[], dpi = 203, format: 'thermal2x1' | 'label4x6' = 'thermal2x1'): Promise<void> {
  const html = format === 'label4x6' ? label4x6Document(labels, dpi) : thermalLabelsDocument(labels, dpi);
  return new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(f);
    const done = () => { setTimeout(() => f.remove(), 1000); resolve(); };
    f.onload = () => {
      const w = f.contentWindow;
      if (!w) return done();
      w.addEventListener('afterprint', done);
      w.focus();
      w.print();
      setTimeout(done, 60_000); // fallback if afterprint never fires
    };
    f.srcdoc = html;
  });
}
