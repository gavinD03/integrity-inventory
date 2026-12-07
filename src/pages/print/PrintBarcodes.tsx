import { useState } from 'react';
import BarcodePicker from '../../components/BarcodePicker';
import LabelPrint from '../../components/LabelPrint';
import type { Item } from '../../lib/types';

/** Print barcodes: pick SKUs, then how many of each. */
export default function PrintBarcodes() {
  const [choosing, setChoosing] = useState(true);
  const [toPrint, setToPrint] = useState<Item[] | null>(null);
  return (
    <main className="page">
      <div>
        <h1>Print barcodes</h1>
        <p className="muted" style={{ margin: '6px 0 0' }}>Pick the SKUs, then choose how many of each and the label size.</p>
      </div>
      <div><button className="btn primary" onClick={() => setChoosing(true)}>Print barcodes</button></div>
      {choosing && <BarcodePicker onClose={() => setChoosing(false)} onNext={(sel) => { setToPrint(sel); setChoosing(false); }} />}
      {toPrint && <LabelPrint items={toPrint} onClose={() => setToPrint(null)} />}
    </main>
  );
}
