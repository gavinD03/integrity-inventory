import { useState } from 'react';
import { useData } from '../lib/data';
import { must, supabase } from '../lib/supabase';
import { barDots, buildLabelPdf, printThermalLabels, type LabelFormat } from '../lib/labels';
import { sizeText } from '../lib/sku';
import { download } from '../lib/sheets';
import type { Item } from '../lib/types';
import { ErrorMsg, Sheet, Stepper } from './ui';

/** Bin labels: Code 128 of the SKU. Printing locks each item's SKU so labels never go stale. */
export default function LabelPrint({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const { skuCodes, refresh, supplierName } = useData();
  const printable = items.filter((i) => i.sku);
  const noSku = items.filter((i) => !i.sku);
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(printable.map((i) => [i.id, 1])));
  const [format, setFormatRaw] = useState<LabelFormat>(() => { try { const v = localStorage.getItem('iwt-label-format'); return v === 'avery5160' || v === 'label4x6' ? v : 'thermal2x1'; } catch { return 'thermal2x1'; } });
  const setFormat = (f: LabelFormat) => { setFormatRaw(f); try { localStorage.setItem('iwt-label-format', f); } catch { /* storage blocked */ } };
  const [skip, setSkip] = useState(0);
  const [dpi, setDpi] = useState<number>(() => { try { return Number(localStorage.getItem('iwt-label-dpi')) || 203; } catch { return 203; } });
  const pickDpi = (v: number) => { setDpi(v); try { localStorage.setItem('iwt-label-dpi', String(v)); } catch { /* storage blocked */ } };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const total = printable.reduce((t, i) => t + (qty[i.id] ?? 0), 0);
  const thermal = format === 'thermal2x1' || format === 'label4x6';
  // On 2" × 1" thermal, SKUs too long for 2-dot bars get their short bin code in the bars (SKU still printed as text).
  const binSkus = format === 'thermal2x1' ? printable.filter((i) => (qty[i.id] ?? 0) > 0 && !barDots(i.sku as string, 2, dpi)) : [];

  async function print(how: 'print' | 'pdf') {
    setBusy(true); setError(null);
    try {
      const codes = new Map<string, string>();
      if (binSkus.length) {
        const rows = must(await supabase.rpc('bin_codes', { p_items: binSkus.map((i) => i.id) })) as { item_id: string; code: string }[];
        rows.forEach((x) => codes.set(x.item_id, x.code));
      }
      const labels = printable.flatMap((i) => Array.from({ length: qty[i.id] ?? 0 }, () => ({
        sku: i.sku as string,
        code: codes.get(i.id),
        name: i.name,
        size: sizeText(i.sku as string, skuCodes),
        details: format === 'label4x6' ? {
          category: i.category,
          supplier: i.supplier_id ? supplierName(i.supplier_id) : i.supplier,
          perBox: i.units_per_box,
          stocked: i.strategy === 'truck' ? 'Truck stock' : i.strategy === 'job' ? 'Bought per job' : 'Warehouse',
          serial: i.serial_tracked,
          shelfLife: i.shelf_life_months,
          truckPar: i.truck_par || null,
          notes: i.notes,
        } : undefined,
      })));
      if (how === 'print') {
        await printThermalLabels(labels, dpi, format === 'label4x6' ? 'label4x6' : 'thermal2x1');
      } else {
        const pdf = await buildLabelPdf(labels, format, format === 'avery5160' ? skip : 0);
        download(pdf, `IWT_labels_${format === 'avery5160' ? 'Avery5160' : format === 'label4x6' ? '4x6' : '2x1'}_${new Date().toISOString().slice(0, 10)}.pdf`);
      }
      const ids = printable.filter((i) => (qty[i.id] ?? 0) > 0).map((i) => i.id);
      must(await supabase.rpc('mark_labels_printed', { p_items: ids }));
      await refresh();
      setDone(`${labels.length} labels generated. ${ids.length} SKU${ids.length === 1 ? ' is' : 's are'} now locked.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Print bin labels" sub="Code 128 of the SKU · for warehouse and truck bins" onClose={onClose}
      foot={done ? <button className="btn dark block" onClick={onClose}>Done</button> : (
        <>
          <ErrorMsg error={error} />
          {thermal ? (
            <>
              <button className="btn primary block" disabled={busy || total === 0} onClick={() => print('print')}>{busy ? 'Opening print…' : `Print ${total} label${total === 1 ? '' : 's'}`}</button>
              <button className="btn block" disabled={busy || total === 0} onClick={() => print('pdf')}>Download PDF instead</button>
            </>
          ) : (
            <button className="btn primary block" disabled={busy || total === 0} onClick={() => print('pdf')}>{busy ? 'Building PDF…' : `Download ${total} label${total === 1 ? '' : 's'} (PDF)`}</button>
          )}
        </>
      )}>
      {done ? <div className="ok-msg" style={{ margin: '8px 0' }}>{done} {thermal ? `In the print window pick the label printer, paper ${format === 'label4x6' ? '4 × 6' : '2 × 1'} in, scale 100% / Actual size, margins None.` : 'Print at 100% / “Actual size” (not “Fit to page”).'}</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '6px 0' }}>
          <div className="chips" role="group" aria-label="Label format">
            <button className="chip" aria-pressed={format === 'avery5160'} onClick={() => setFormat('avery5160')}>Avery 5160 sheet (30/page)</button>
            <button className="chip" aria-pressed={format === 'thermal2x1'} onClick={() => setFormat('thermal2x1')}>2" × 1" thermal</button>
            <button className="chip" aria-pressed={format === 'label4x6'} onClick={() => setFormat('label4x6')}>4" × 6" (big items)</button>
          </div>
          {format === 'avery5160' && (
            <label className="row small" style={{ gap: 8 }}>
              Skip the first
              <input className="inp mono" type="number" min={0} max={29} value={skip} onChange={(e) => setSkip(Math.max(0, Math.min(29, Number(e.target.value) || 0)))} style={{ width: 70, minHeight: 36 }} />
              labels (for a partly used sheet)
            </label>
          )}
          {format === 'label4x6' && <div className="small muted">Name, size, a big barcode of the SKU, supplier, box qty, where it's stocked, shelf life and notes. No prices.</div>}
          {thermal && (
            <div className="row" style={{ gap: 8 }}>
              <span className="small muted">Printer resolution</span>
              <div className="chips" role="group" aria-label="Printer resolution">
                {[203, 300, 600].map((v) => <button key={v} className="chip" aria-pressed={dpi === v} onClick={() => pickDpi(v)}>{v} dpi</button>)}
              </div>
              <span className="small muted">Match your printer so every bar is a whole number of dots.</span>
            </div>
          )}
          {binSkus.length > 0 && (
            <div className="note small">
              {binSkus.length} SKU{binSkus.length === 1 ? ' is' : 's are'} too long for clean bars on a 2" label ({binSkus.slice(0, 3).map((i) => i.sku).join(', ')}{binSkus.length > 3 ? '…' : ''}). {binSkus.length === 1 ? 'Its' : 'Their'} bars carry a short bin code instead, with the full SKU printed underneath. The app scans it straight to the item.
            </div>
          )}
          <div className="small muted">Printing locks each SKU: it can’t be renamed afterwards, so printed labels never go stale.</div>
          {printable.map((i) => (
            <div key={i.id} className="pick-row">
              <div className="grow">
                <div style={{ fontWeight: 600 }}>{i.name}</div>
                <div className="small muted mono">{i.sku}{i.label_printed_at ? ' · printed before' : ''}</div>
              </div>
              <Stepper value={qty[i.id] ?? 0} onChange={(v) => setQty({ ...qty, [i.id]: v })} />
            </div>
          ))}
          {noSku.length > 0 && <div className="err">{noSku.length} selected item{noSku.length === 1 ? ' has' : 's have'} no SKU and can’t get a label: {noSku.map((i) => i.name).join(', ')}.</div>}
        </div>
      )}
    </Sheet>
  );
}
