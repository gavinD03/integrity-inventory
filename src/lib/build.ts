// Build book, orders and job labels.
import { useCallback, useEffect, useState } from 'react';
import { must, supabase } from './supabase';
import { code128Bits } from './labels';
import type { BuildComponent, BuildSystem, Conflict, Item, Job, JobItemSlot, JobType, Order, OrderStatus, Person, Section } from './types';

/** "H1-10 · Standard softener head": code and name together wherever a page is shown. */
export const compLabel = (c: { code: string; name: string }) => (c.name ? `${c.code} · ${c.name}` : c.code);

export const orderCode = (n: number) => `O-${String(n).padStart(4, '0')}`;
export const jobCode = (n: number) => `JOB-${String(n).padStart(6, '0')}`;
export const parseJobCode = (raw: string): number | null => {
  const m = raw.trim().toUpperCase().match(/^JOB-?0*(\d+)$/);
  return m ? Number(m[1]) : null;
};

export const JOB_TYPES: { key: JobType; label: string }[] = [
  { key: 'treatment', label: 'Water treatment' },
  { key: 'water_heater', label: 'Water heater' },
  { key: 'well_pump', label: 'Well pump' },
  { key: 'bladder_tank', label: 'Bladder tank' },
];
/** Every product on a job is a real inventory item, picked into one of these slots. */
export const SLOT: Record<Exclude<JobItemSlot, 'other'>, { label: string; categories?: string[]; qty: number; qtyHint?: string }> = {
  water_heater: { label: 'Water heater', categories: ['Water heater'], qty: 1 },
  expansion_tank: { label: 'Expansion tank', categories: ['Water heater', 'Well'], qty: 1 },
  drain_pan: { label: 'Drain pan', categories: ['Water heater'], qty: 1 },
  pump: { label: 'Well pump', categories: ['Well', 'Well repair'], qty: 1 },
  bladder_tank: { label: 'Bladder tank', categories: ['Well', 'Well repair'], qty: 1 },
  pipe1: { label: 'Pipe 1', categories: ['Pipe'], qty: 1, qtyHint: 'Quantity in the item’s own unit (sticks or feet)' },
  pipe2: { label: 'Pipe 2', categories: ['Pipe'], qty: 1, qtyHint: 'Quantity in the item’s own unit (sticks or feet)' },
  pad: { label: 'Pad', qty: 1 },
};
export const SLOTS_FOR: Record<JobType, Exclude<JobItemSlot, 'other'>[]> = {
  treatment: ['pipe1', 'pipe2', 'pad'],
  water_heater: ['water_heater', 'expansion_tank', 'drain_pan', 'pipe1', 'pipe2', 'pad'],
  well_pump: ['pump', 'pipe1', 'pipe2', 'pad'],
  bladder_tank: ['bladder_tank', 'pipe1', 'pipe2', 'pad'],
};

export const jobTypeLabel = (t: JobType) => JOB_TYPES.find((x) => x.key === t)?.label ?? t;

export const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: 'Pending', ready: 'Ready to print', printed: 'Labels printed', built: 'Built', installed: 'Installed', cancelled: 'Cancelled',
};

export const GOALS = ['hardness', 'chlorine', 'iron', 'sulfur', 'bacterial'];

export const ACTION_LABEL = { verify: 'Verify', add: 'Add', swap: 'Swap', remove: 'Remove' } as const;

export function blankJob(seq: number, job_type: JobType = 'treatment'): Job {
  return {
    seq, job_type,
    pipe1_type: null, pipe1_size_in: null, pipe1_length_ft: null,
    pipe2_type: null, pipe2_size_in: null, pipe2_length_ft: null,
    digging: false, pad: false, pad_size_in: null,
    wall_drill: false, wall_type: null, wall_hole_size_in: null,
    water_source: null, goals: [], house_size: null,
    wh_fuel: null, wh_gallons: null, wh_drain_pan: null, wh_expansion_tank: null,
    pump_type: null, bladder_tank_size: null, notes: null,
    job_components: [], job_items: [],
  };
}

/** The whole build book (components with their parts charts) plus conflict pairs. */
export function useBuildBook() {
  const [components, setComponents] = useState<BuildComponent[]>([]);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [systems, setSystems] = useState<BuildSystem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const [c, x, y] = await Promise.all([
        supabase.from('components').select('*, component_parts(*)').order('section').order('code'),
        supabase.from('component_conflicts').select('*'),
        supabase.from('systems').select('*, system_components(section, component_id), system_items(id, item_id, qty, slot)').order('code'),
      ]);
      setSystems((must(y) as BuildSystem[]).map((k) => ({ ...k, system_items: (k.system_items ?? []).map((i) => ({ ...i, qty: Number(i.qty) })) })));
      setComponents((must(c) as BuildComponent[]).map((k) => ({
        ...k,
        base_qty: Number(k.base_qty ?? 1),
        component_parts: (k.component_parts ?? []).map((p) => ({ ...p, qty: Number(p.qty) })).sort((a, b) => a.line_no - b.line_no),
      })));
      setConflicts(must(x) as Conflict[]);
      setError(null);
    } catch (e) { setError((e as Error).message); } finally { setLoaded(true); }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { components, conflicts, systems, loaded, error, reload };
}

export const conflictBetween = (conflicts: Conflict[], a: string, b: string) => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return conflicts.find((c) => c.component_a === x && c.component_b === y) ?? null;
};

/** Pairs of chosen components that the build book says can't go together. */
export function jobConflicts(ids: string[], conflicts: Conflict[], byId: Map<string, BuildComponent>) {
  const out: string[] = [];
  for (let i = 0; i < ids.length; i++) for (let k = i + 1; k < ids.length; k++) {
    const c = conflictBetween(conflicts, ids[i], ids[k]);
    if (c) { const a = byId.get(ids[i]); const b = byId.get(ids[k]); out.push(`${a ? compLabel(a) : '?'} can't go with ${b ? compLabel(b) : '?'}${c.note ? ` (${c.note})` : ''}`); }
  }
  return out;
}

export function usePeople() {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => { supabase.rpc('people_directory').then(({ data }) => setPeople((data ?? []) as Person[])); }, []);
  return people;
}

export type OrderWithJobs = Order & { jobs: Job[] };

export async function loadOrder(id: string): Promise<OrderWithJobs> {
  const r = must(await supabase.from('orders')
    .select('*, jobs(*, job_components(component_id, section), job_items(id, item_id, qty, slot), builds(*))')
    .eq('id', id).single()) as OrderWithJobs;
  r.jobs = (r.jobs ?? []).sort((a, b) => a.seq - b.seq).map((j) => ({
    ...j,
    job_items: (j.job_items ?? []).map((x) => ({ ...x, qty: Number(x.qty) })),
    builds: (j.builds ?? []).sort((a, b) => b.built_at.localeCompare(a.built_at)),
  }));
  return r;
}

export const activeBuild = (j: Job) => (j.builds ?? []).find((b) => !b.reversed_at) ?? null;

// ---------------- Job labels ----------------
export interface JobLabel {
  barcode: string;
  order: string;
  seqText: string;     // "1 of 2"
  customer: string;
  address: string;
  installDate: string;
  tech: string;
  jobType: string;
  codes: string;       // "H1-10 · T-1054-A · F-PLAT · B6"
  pages?: string[];    // "H1-10 · Standard softener head" (4×6 only)
  flags: string[];     // DIG, PAD 3x3, WALL brick 1.5", SEE NOTE
  /** Parts to pull for this job (4×6 only): name, SKU (barcode) and quantity. */
  parts?: { name: string; sku: string | null; qty: number }[];
  /** The same parts split by where they go: each build page, then install parts, then other items. */
  groups?: PartGroup[];
  /** Order, job, system and build-page notes, printed in full on the 4×6. */
  notes?: string[];
  /** The system's own code when the job uses one: the 4×6 barcode (same on every order). */
  systemCode?: string;
}

/**
 * What to pull from the warehouse for one job, same rules as a build: each page's prebuilt base unit,
 * its add and swap lines, and the job's own items (slots, system items, other). Verify lines pull nothing.
 */
export function pullTotals(componentIds: string[], extra: { item_id: string; qty: number }[], byId: Map<string, BuildComponent>): Map<string, number> {
  const totals = new Map<string, number>();
  const add = (id: string | null | undefined, q: number) => { if (id && q > 0) totals.set(id, (totals.get(id) ?? 0) + q); };
  for (const cid of componentIds) {
    const c = byId.get(cid);
    if (!c || c.is_none) continue;
    add(c.base_item_id, Number(c.base_qty ?? 1));
    for (const p of c.component_parts ?? []) if (p.action === 'add' || p.action === 'swap') add(p.item_id, Number(p.qty));
  }
  for (const x of extra) add(x.item_id, Number(x.qty));
  return totals;
}

/** Everything a system pulls from stock: its pages (base unit, add and swap lines) and its own items. */
export const systemPullParts = (sys: BuildSystem, byId: Map<string, BuildComponent>) =>
  [...pullTotals(sys.system_components.map((c) => c.component_id), sys.system_items, byId)].map(([item_id, qty]) => ({ item_id, qty }));

export function jobPullParts(j: Job, byId: Map<string, BuildComponent>, itemById: (id: string) => Item | undefined) {
  const totals = new Map<string, number>();
  const add = (id: string | null | undefined, q: number) => { if (id && q > 0) totals.set(id, (totals.get(id) ?? 0) + q); };
  for (const jc of j.job_components ?? []) {
    const c = byId.get(jc.component_id);
    if (!c || c.is_none) continue;
    add(c.base_item_id, Number(c.base_qty ?? 1));
    for (const p of c.component_parts ?? []) if (p.action === 'add' || p.action === 'swap') add(p.item_id, Number(p.qty));
  }
  for (const x of j.job_items ?? []) add(x.item_id, Number(x.qty));
  return [...totals].map(([id, qty]) => { const it = itemById(id); return { name: it?.name ?? 'Unknown item', sku: it?.sku ?? null, qty }; });
}
export type JobLabelSize = '4x6' | '2x1';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

export function bars(text: string, widthIn: number, dpi: number) {
  const bits = code128Bits(text);
  const widthDots = widthIn * dpi;
  let dots = Math.floor(widthDots / (bits.length + 20));
  if (dots < 2) dots = Math.max(dots, Math.floor(widthDots / (bits.length + 10)));
  dots = Math.max(1, dots);
  let rects = ''; let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === '1') { run++; continue; }
    if (run) rects += `<rect x="${i - run}" y="0" width="${run}" height="1"/>`;
    run = 0;
  }
  return `<svg class="bars" style="width:${((bits.length * dots) / dpi).toFixed(4)}in" viewBox="0 0 ${bits.length} 1" preserveAspectRatio="none" shape-rendering="crispEdges">${rects}</svg>`;
}

/** 4×6 job label: customer, date, one job barcode (scan to load every part), and every part to pull with SKU and quantity. Long lists run onto a second label. */
/**
 * "REMOVE BEFORE JOB" watermark for job labels. position: fixed repeats it on every printed page.
 * Outlined letters, not grey fill: thermal printers can't print grey. Barcodes get a white backing so the mark never crosses the bars.
 */
const WATERMARK_HTML = '<div class="wm" aria-hidden="true"><span>REMOVE BEFORE JOB</span></div>';
const watermarkCss = (fontPt: number, stroke: number) => `
    .wm { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; overflow: hidden; }
    .wm span { transform: rotate(-32deg); font: 900 ${fontPt}pt Helvetica, Arial, sans-serif; letter-spacing: .04em; white-space: nowrap; color: transparent; -webkit-text-stroke: ${stroke}pt #000; }
    .job, .lbl { position: relative; z-index: 1; }
    .bars { background: #fff; position: relative; z-index: 2; padding: 0 0.2in; box-sizing: content-box; } /* white quiet zone either side so the watermark never touches the barcode */`;

function bigJobLabels(labels: JobLabel[], dpi: number): string {
  const body = labels.map((l) => `<section class="job">
    <div class="top"><span class="ord">${esc(l.order)}</span><span class="seq">Job ${esc(l.seqText)}</span></div>
    <div class="cust">${esc(l.customer)}</div>
    <div class="addr">${esc(l.address)}</div>
    <div class="meta"><span><b>Install</b> ${esc(l.installDate)}</span><span><b>Tech</b> ${esc(l.tech || '—')}</span></div>
    <div class="meta2"><b>${esc(l.jobType)}</b>${l.codes ? ` · <span class="mono">${esc(l.codes)}</span>` : ''}</div>
    <div class="jobbar">${(() => { try { return bars(l.barcode, 3.3, dpi); } catch { return ''; } })()}<div class="jbcode">${esc(l.barcode)} · scan to pull this job's parts</div></div>
    ${l.systemCode ? `<div class="sysbar">${(() => { try { return bars(l.systemCode, 1.6, dpi); } catch { return ''; } })()}<div class="jbcode">SYSTEM ${esc(l.systemCode)} · build sheet</div></div>` : ''}
    ${l.flags.filter((f) => f !== 'SEE NOTE').length ? `<div class="flags">${l.flags.filter((f) => f !== 'SEE NOTE').map((f) => `<span class="flag">${esc(f)}</span>`).join('')}</div>` : ''}
    ${l.notes?.length ? `<div class="notes"><b>Notes:</b> ${l.notes.map(esc).join(' · ')}</div>` : ''}
    <table class="parts">
      <colgroup><col style="width:0.42in"><col><col style="width:1.25in"></colgroup>
      <thead><tr><th colspan="3" class="ctx">${esc(l.order)} · Job ${esc(l.seqText)} · ${esc(l.customer)}</th></tr><tr><th class="q">Qty</th><th>Part</th><th>SKU</th></tr></thead>
      ${partRowsHtml(l.groups ?? [{ title: '', parts: l.parts ?? [] }]) || '<tbody><tr><td colspan="3" class="none">No parts picked for this job.</td></tr></tbody>'}
    </table>
  </section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Job labels</title><style>
    @page { size: 4in 6in; margin: 0.18in; }
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font: 9.5pt Helvetica, Arial, sans-serif; color: #000; }
    .job { break-after: page; page-break-after: always; display: flex; flex-direction: column; gap: 0.05in; }
    .job:last-child { break-after: auto; page-break-after: auto; }
    .top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 3px solid #000; padding-bottom: 0.03in; }
    .ord { font-size: 22pt; font-weight: 800; } .seq { font-size: 13pt; font-weight: 700; }
    .cust { font-size: 15pt; font-weight: 800; line-height: 1.1; } .addr { font-size: 11pt; line-height: 1.2; }
    .meta { display: flex; justify-content: space-between; font-size: 10.5pt; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 0.03in 0; }
    .meta2 { font-size: 9.5pt; display: flex; gap: 4px; flex-wrap: wrap; align-items: baseline; } .meta2 .jc { margin-left: auto; font: 700 9pt 'Courier New', monospace; }
    .mono { font-family: 'Courier New', monospace; font-weight: 700; }
    .flags { display: flex; flex-wrap: wrap; gap: 0.05in; } .flag { border: 2px solid #000; padding: 0 5px; font-weight: 800; font-size: 9.5pt; }
    .notes { font-size: 9pt; border: 1.5px solid #000; padding: 0.03in 0.05in; }
    table.parts { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 0.02in; }
    .parts th.ctx { font-size: 7.5pt; font-weight: 700; border-bottom: 0; padding: 0 2px 1px; text-align: left; }
    .parts th { text-align: left; font-size: 8.5pt; border-bottom: 2.5px solid #000; padding: 2px; }
    .parts td { border-bottom: 1.5px solid #000; padding: 4px 2px; vertical-align: middle; }
    .parts tr { break-inside: avoid; page-break-inside: avoid; }
    .parts .q { width: 0.42in; text-align: right; font-size: 12pt; font-weight: 800; padding-right: 6px; }
    .parts th.q { font-size: 8.5pt; }
    .parts .nm { font-size: 9.5pt; font-weight: 700; line-height: 1.15; word-break: break-word; }
        .bars { display: block; fill: #000; height: 0.34in; margin: 0 auto; }
    .parts td.sku { font: 700 8pt 'Courier New', monospace; word-break: break-all; }
    .none { font-style: italic; text-align: center; }
    ${PART_ROW_CSS}
    .jobbar { text-align: center; } .jobbar .bars { height: 0.6in; } .sysbar { text-align: center; } .sysbar .bars { height: 0.3in; } .jbcode { font: 700 8.5pt 'Courier New', monospace; margin-top: 1px; }
    ${watermarkCss(27, 0.6)}
  </style></head><body>${WATERMARK_HTML}${body}</body></html>`;
}

export function jobLabelsDocument(labels: JobLabel[], size: JobLabelSize, dpi = 203): string {
  if (size === '4x6') return bigJobLabels(labels, dpi);
  const big = false;
  const css = big
    ? `@page { size: 4in 6in; margin: 0; }
       .lbl { width: 4in; height: 6in; padding: 0.2in; gap: 0.08in; }
       .top { display: flex; justify-content: space-between; align-items: baseline; }
       .ord { font-size: 30pt; font-weight: 800; } .seq { font-size: 16pt; font-weight: 700; }
       .cust { font-size: 16pt; font-weight: 700; } .addr { font-size: 11pt; }
       .meta { font-size: 11pt; display: flex; justify-content: space-between; border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 0.05in 0; }
       .type { font-size: 14pt; font-weight: 700; } .codes { font: 700 18pt 'Courier New', monospace; word-break: break-word; }
       .pages { font-size: 10pt; line-height: 1.25; }
       .flags { display: flex; flex-wrap: wrap; gap: 0.06in; } .flag { border: 2px solid #000; padding: 1px 6px; font-weight: 800; font-size: 11pt; }
       .bars { height: 1in; margin: auto auto 0; } .code { text-align: center; font: 700 12pt 'Courier New', monospace; }`
    : `@page { size: 2in 1in; margin: 0; }
       .lbl { width: 2in; height: 1in; padding: 0.04in 0.1in; }
       .top { display: flex; justify-content: space-between; font-size: 9pt; font-weight: 800; }
       .cust, .addr, .meta, .type, .flags, .pages { display: none; } .codes { font: 700 7pt 'Courier New', monospace; white-space: nowrap; overflow: hidden; }
       .bars { flex: 1; min-height: 0; margin: 0 auto; } .code { text-align: center; font: 700 7pt 'Courier New', monospace; }`;
  const body = labels.map((l) => `<div class="lbl">
    <div class="top"><span class="ord">${esc(l.order)}</span><span class="seq">Job ${esc(l.seqText)}</span></div>
    <div class="cust">${esc(l.customer)}</div><div class="addr">${esc(l.address)}</div>
    <div class="meta"><span>Install ${esc(l.installDate)}</span><span>Tech: ${esc(l.tech || '—')}</span></div>
    <div class="type">${esc(l.jobType)}</div>
    <div class="codes">${esc(l.codes || '')}</div>
    ${l.pages?.length ? `<div class="pages">${l.pages.map((p) => `<div>${esc(p)}</div>`).join('')}</div>` : ''}
    ${l.flags.length ? `<div class="flags">${l.flags.map((f) => `<span class="flag">${esc(f)}</span>`).join('')}</div>` : '<div class="flags"></div>'}
    ${bars(l.barcode, big ? 3.6 : 1.8, dpi)}
    <div class="code rbj"><span>${esc(l.barcode)}</span><b>REMOVE BEFORE JOB</b></div>
  </div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Job labels</title><style>
    ${css}
    html, body { margin: 0; padding: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: Helvetica, Arial, sans-serif; color: #000; }
    .lbl { box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; break-after: page; page-break-after: always; }
    .lbl:last-child { break-after: auto; page-break-after: auto; }
    .bars { display: block; fill: #000; }
    .rbj { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; }
    .rbj b { font: 900 6.5pt Helvetica, Arial, sans-serif; letter-spacing: .03em; white-space: nowrap; }
  </style></head><body>${body}</body></html>`;
}

export function printHtml(html: string): Promise<void> {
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
      setTimeout(done, 60_000);
    };
    f.srcdoc = html;
  });
}

/** Builds the label text for each job of an order. */
const SECTION_NAME: Record<Section, string> = { head: 'Head', tank: 'Tank', finish: 'Finish', brine: 'Brine' };

export type PartRow = { name: string; sku: string | null; qty: number; kind?: 'pull' | 'verify' | 'remove' };
export type PartGroup = { title: string; parts: PartRow[]; empty?: string };

/**
 * Parts in sections, for labels and the scan book: each page (base unit, then every chart line in order:
 * add/swap = pull, verify = check only, remove = take off), then install parts, then other items.
 */
export function partGroups(comps: BuildComponent[], items: { item_id: string; qty: number; slot?: JobItemSlot | null }[], itemById: (id: string) => Item | undefined): PartGroup[] {
  const row = (id: string | null | undefined, qty: number, kind: PartRow['kind'], fallback?: string | null): PartRow => {
    const it = id ? itemById(id) : undefined;
    return { name: it?.name ?? fallback ?? 'Unknown item', sku: it?.sku ?? null, qty, kind };
  };
  const merge = (list: { item_id: string; qty: number }[]) => {
    const m = new Map<string, number>();
    for (const x of list) if (x.item_id && Number(x.qty) > 0) m.set(x.item_id, (m.get(x.item_id) ?? 0) + Number(x.qty));
    return [...m].map(([id, q]) => row(id, q, 'pull'));
  };
  const groups: PartGroup[] = comps.map((c) => {
    const parts: PartRow[] = [];
    if (c.base_item_id) parts.push(row(c.base_item_id, Number(c.base_qty ?? 1), 'pull'));
    for (const p of [...(c.component_parts ?? [])].sort((x, y) => x.line_no - y.line_no)) {
      const kind = p.action === 'verify' ? 'verify' : p.action === 'remove' ? 'remove' : 'pull';
      parts.push(row(p.item_id, Number(p.qty), kind, [p.label, p.spec].filter(Boolean).join(' · ') || null));
    }
    return { title: `${SECTION_NAME[c.section]}: ${c.code}${c.name ? ` · ${c.name}` : ''}`, parts, empty: parts.length ? undefined : 'Nothing listed on this page' };
  });
  const install = merge(items.filter((x) => (x.slot ?? 'other') !== 'other'));
  const other = merge(items.filter((x) => (x.slot ?? 'other') === 'other'));
  if (install.length) groups.push({ title: 'Install parts', parts: install });
  if (other.length) groups.push({ title: 'Other items', parts: other });
  return groups;
}

/** Ready-made row markup shared by the job label and the scan book (needs the .parts styles). */
export function partRowsHtml(groups: PartGroup[]): string {
  const row = (p: PartRow) => {
    const tag = p.kind === 'verify' ? '<span class="tag">VERIFY</span> ' : p.kind === 'remove' ? '<span class="tag">REMOVE</span> ' : '';
    const q = Number(p.qty.toFixed(2));
    return `<tr class="${p.kind ?? 'pull'}"><td class="q">${p.kind === 'verify' ? `<span class="box"></span>${q}` : q}</td><td class="nm">${tag}${esc(p.name)}</td><td class="sku">${esc(p.sku ?? (p.kind === 'pull' ? 'NO SKU' : ''))}</td></tr>`;
  };
  return groups.map((g, gi) => `<tbody class="g${g.parts.length <= 8 ? ' keep' : ''}">${gi > 0 ? '<tr class="gap"><td colspan="3"></td></tr>' : ''}${g.title ? `<tr class="grp"><td colspan="3">${esc(g.title)}</td></tr>` : ''}${g.parts.map(row).join('')}${!g.parts.length && g.empty ? `<tr><td></td><td colspan="2" class="empty">${esc(g.empty)}</td></tr>` : ''}</tbody>`).join('');
}

/** Styles for partRowsHtml rows. */
export const PART_ROW_CSS = `
    .parts tr.grp td { background: #000; color: #fff; font-weight: 800; font-size: 9pt; text-transform: uppercase; letter-spacing: 0.02em; padding: 2px 5px; border-bottom: 0; }
    .parts tr.grp { break-after: avoid; page-break-after: avoid; }
    .parts tbody.keep { break-inside: avoid; page-break-inside: avoid; }
    .parts tr.gap td { height: 0.14in; padding: 0; border: 0; } .parts tr.gap { break-after: avoid; page-break-after: avoid; }
    .parts td.empty { font-size: 8.5pt; font-style: italic; }
    .parts tr.verify .nm, .parts tr.remove .nm { font-weight: 600; }
    .parts tr.verify .q { font-size: 10pt; font-weight: 700; white-space: nowrap; }
    .parts .box { display: inline-block; width: 0.11in; height: 0.11in; border: 1.5px solid #000; margin-right: 3px; vertical-align: -1px; }
    .parts .tag { display: inline-block; border: 1.5px solid #000; font-size: 6.5pt; font-weight: 800; padding: 0 2px; letter-spacing: 0.03em; vertical-align: 1px; }
`;

export function labelsForOrder(o: OrderWithJobs, byId: Map<string, BuildComponent>, techName: string, itemById: (id: string) => Item | undefined, systemOf?: (id: string) => Pick<BuildSystem, 'code' | 'notes'> | undefined): JobLabel[] {
  const sectionOrder: Section[] = ['head', 'tank', 'finish', 'brine'];
  return o.jobs.map((j) => {
    const comps = sectionOrder
      .map((s) => j.job_components?.find((c) => c.section === s))
      .map((c) => (c ? byId.get(c.component_id) : undefined))
      .filter((c): c is BuildComponent => !!c && !c.is_none);
    const slot = (k: string) => (j.job_items ?? []).filter((x) => x.slot === k).map((x) => itemById(x.item_id)).filter((x): x is Item => !!x);
    const main = ['water_heater', 'pump', 'bladder_tank'].flatMap(slot);
    const flags: string[] = [];
    if (j.digging) flags.push('DIG');
    const pad = slot('pad')[0];
    if (pad) flags.push(`PAD ${pad.sku ?? pad.name}`);
    if (j.wall_drill) flags.push(`WALL ${j.wall_type ?? ''} ${j.wall_hole_size_in ?? ''}"`.replace(/\s+/g, ' ').trim());
    const sys = j.system_id && systemOf ? systemOf(j.system_id) : undefined;
    if (comps.some((c) => c.notes) || j.notes || sys?.notes) flags.push('SEE NOTE');
    return {
      barcode: jobCode(j.number ?? 0),
      order: orderCode(o.number),
      seqText: `${j.seq} of ${o.jobs.length}`,
      customer: o.customer_name,
      address: o.address,
      installDate: new Date(`${o.requested_install_date}T12:00:00`).toLocaleDateString(),
      tech: techName,
      jobType: jobTypeLabel(j.job_type),
      codes: [...(sys ? [sys.code] : []), ...comps.map((c) => c.code), ...main.map((m) => m.sku ?? m.name)].filter(Boolean).join(' · '),
      systemCode: sys?.code,
      flags,
      pages: comps.map(compLabel),
      parts: jobPullParts(j, byId, itemById),
      groups: partGroups(comps, j.job_items ?? [], itemById),
      notes: [o.notes, j.notes, sys?.notes ? `${sys.code}: ${sys.notes}` : null, ...comps.filter((c) => c.notes).map((c) => `${c.code}: ${c.notes}`)].filter((n): n is string => !!n && !!n.trim()),
    };
  });
}

/**
 * What a system costs, at today's prices: everything pulled from stock (base units, add and swap parts,
 * and the system's own items). Verify parts come installed on the head already, so they're never bought
 * again and don't count; `onHead` is their value for reference only. Remove lines aren't counted either.
 * missing = pulled parts with no price, so the cost runs low until they're priced.
 */
export function systemCost(sys: Pick<BuildSystem, 'system_components' | 'system_items'>, byId: Map<string, BuildComponent>, itemById: (id: string) => Item | undefined) {
  let pulled = 0; let verify = 0;
  const missing = new Set<string>();
  const add = (id: string | null | undefined, q: number, kind: 'pulled' | 'verify') => {
    if (!id || !(q > 0)) return;
    const c = Number(itemById(id)?.unit_cost) || 0;
    if (c <= 0) { if (kind === 'pulled') missing.add(id); return; }
    if (kind === 'pulled') pulled += c * q; else verify += c * q;
  };
  for (const sc of sys.system_components) {
    const c = byId.get(sc.component_id);
    if (!c || c.is_none) continue;
    add(c.base_item_id, Number(c.base_qty ?? 1), 'pulled');
    for (const p of c.component_parts ?? []) {
      if (p.action === 'add' || p.action === 'swap') add(p.item_id, Number(p.qty), 'pulled');
      else if (p.action === 'verify') add(p.item_id, Number(p.qty), 'verify');
    }
  }
  for (const x of sys.system_items) add(x.item_id, Number(x.qty), 'pulled');
  return { pulled, onHead: verify, total: pulled, missing: [...missing] };
}

/** Parts a system would buy twice: Verify (already installed) on one of its pages, but also pulled as a system item. */
export function verifyDoubles(sys: Pick<BuildSystem, 'system_components' | 'system_items'>, byId: Map<string, BuildComponent>): { item_id: string; page: string }[] {
  const onPage = new Map<string, string>();
  for (const sc of sys.system_components) {
    const c = byId.get(sc.component_id);
    for (const p of c?.component_parts ?? []) if (p.action === 'verify' && p.item_id) onPage.set(p.item_id, c!.code);
  }
  return sys.system_items.filter((x) => x.item_id && onPage.has(x.item_id)).map((x) => ({ item_id: x.item_id, page: onPage.get(x.item_id)! }));
}
