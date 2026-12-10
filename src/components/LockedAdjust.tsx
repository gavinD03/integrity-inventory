import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useData } from '../lib/data';
import { money } from '../lib/format';
import { ErrorMsg, Field, Sheet } from './ui';

type Line = { item_id: string; count: number };

/**
 * PIN-locked direct inventory edit: pick a location, type the real counts, give a reason.
 * The database checks the PIN, posts adjustment tickets for the differences, logs the edit,
 * and a database trigger emails the owner. Five wrong PINs locks it for 15 minutes.
 */
export default function LockedAdjust({ onClose }: { onClose: () => void }) {
  const { items, itemById, qty, warehouse, trucks, refresh } = useData();
  const locs = useMemo(() => [...(warehouse ? [warehouse] : []), ...trucks], [warehouse, trucks]);
  const [status, setStatus] = useState<{ set: boolean; notify: string } | null>(null);
  const [loc, setLoc] = useState<string>(warehouse?.id ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; changed: number; value: number; emailed: 'waiting' | 'sent' | string } | null>(null);
  const [pinMode, setPinMode] = useState<null | 'set' | 'change'>(null);
  const [oldPin, setOldPin] = useState(''); const [newPin, setNewPin] = useState(''); const [newPin2, setNewPin2] = useState('');

  const loadStatus = async () => {
    const { data, error: e } = await supabase.rpc('adjust_pin_status');
    if (e) setError(e.message); else setStatus(data as { set: boolean; notify: string });
  };
  useEffect(() => { loadStatus(); }, []);
  useEffect(() => { if (status && !status.set) setPinMode('set'); }, [status]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return items.filter((i) => i.active && !lines.some((l) => l.item_id === i.id) && `${i.name} ${i.sku ?? ''}`.toLowerCase().includes(q)).slice(0, 8);
  }, [search, items, lines]);

  const rows = lines.map((l) => {
    const i = itemById(l.item_id); const before = qty(l.item_id, loc);
    return { ...l, i, before, delta: l.count - before, value: (l.count - before) * (Number(i?.unit_cost) || 0) };
  });
  const changed = rows.filter((r) => r.delta !== 0);
  const valueChange = changed.reduce((t, r) => t + r.value, 0);

  async function savePin() {
    setError(null);
    if (!/^\d{4,8}$/.test(newPin)) { setError('PIN must be 4 to 8 digits'); return; }
    if (newPin !== newPin2) { setError('The two PINs don’t match'); return; }
    setBusy(true);
    const { error: e } = await supabase.rpc('set_adjust_pin', { p_old: pinMode === 'change' ? oldPin : null, p_new: newPin });
    setBusy(false);
    if (e) { setError(e.message); return; }
    setOldPin(''); setNewPin(''); setNewPin2(''); setPinMode(null);
    await loadStatus();
  }

  async function submit() {
    setError(null);
    if (!changed.length) { setError('Nothing changed yet. Type the real count for at least one item.'); return; }
    if (!reason.trim()) { setError('Give a reason. It goes in the email.'); return; }
    if (!pin) { setError('Enter the PIN'); return; }
    setBusy(true);
    const { data, error: e } = await supabase.rpc('locked_adjust', {
      p_pin: pin, p_location: loc, p_reason: reason.trim(), p_lines: changed.map((r) => ({ item_id: r.item_id, count: r.count })),
    });
    setBusy(false); setPin('');
    if (e) { setError(e.message); return; }
    const res = data as { error?: string; id?: string; changed?: number; value_change?: number };
    if (res.error) { setError(res.error); return; }
    setDone({ id: res.id!, changed: res.changed ?? 0, value: Number(res.value_change) || 0, emailed: 'waiting' });
    await refresh();
    // The email goes out from the database; check it actually sent.
    for (let k = 0; k < 8; k++) {
      await new Promise((r) => setTimeout(r, 1500));
      const { data: row } = await supabase.from('inventory_edits').select('emailed_at, email_error').eq('id', res.id!).maybeSingle();
      if (row?.emailed_at) { setDone((d) => d && { ...d, emailed: 'sent' }); return; }
      if (row?.email_error) { setDone((d) => d && { ...d, emailed: row.email_error as string }); return; }
    }
  }

  if (pinMode) {
    return (
      <Sheet title={pinMode === 'set' ? 'Set the adjustment PIN' : 'Change the adjustment PIN'} sub="4 to 8 digits. Needed for every direct inventory edit." onClose={status?.set ? () => setPinMode(null) : onClose}
        foot={<><button className="btn" onClick={status?.set ? () => setPinMode(null) : onClose} disabled={busy}>Cancel</button><button className="btn primary" onClick={savePin} disabled={busy}>{busy ? 'Saving…' : 'Save PIN'}</button></>}>
        {pinMode === 'change' && <Field label="Current PIN" id="pin-old"><input id="pin-old" className="inp mono" type="password" inputMode="numeric" autoComplete="off" value={oldPin} onChange={(e) => setOldPin(e.target.value)} /></Field>}
        <Field label="New PIN" id="pin-new"><input id="pin-new" className="inp mono" type="password" inputMode="numeric" autoComplete="new-password" value={newPin} onChange={(e) => setNewPin(e.target.value)} /></Field>
        <Field label="New PIN again" id="pin-new2"><input id="pin-new2" className="inp mono" type="password" inputMode="numeric" autoComplete="new-password" value={newPin2} onChange={(e) => setNewPin2(e.target.value)} /></Field>
        <div className="small muted">Don’t use your login password. Anyone with a manager login also needs this PIN to edit counts.</div>
        <ErrorMsg error={error} />
      </Sheet>
    );
  }

  if (done) {
    return (
      <Sheet title="Inventory updated" onClose={onClose} foot={<button className="btn primary" onClick={onClose}>Done</button>}>
        <div>{done.changed} item{done.changed === 1 ? '' : 's'} set to the counts you entered. Value change {money(done.value)}.</div>
        <div className="small" style={{ marginTop: 8 }}>
          {done.emailed === 'waiting' ? `Emailing ${status?.notify ?? 'the owner'}…`
            : done.emailed === 'sent' ? `Emailed ${status?.notify ?? 'the owner'}.`
            : <span style={{ color: 'var(--warn)' }}>The edit is saved and logged, but the email failed: {done.emailed}</span>}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="Adjust inventory" sub={`Set the real count. PIN required. ${status?.notify ?? 'The owner'} gets an email for every edit.`} onClose={onClose}
      foot={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button><button className="btn primary" onClick={submit} disabled={busy || !status?.set}>{busy ? 'Saving…' : `Save ${changed.length || ''} change${changed.length === 1 ? '' : 's'}`}</button></>}>
      <Field label="Location" id="adj-loc">
        <select id="adj-loc" className="inp" value={loc} onChange={(e) => setLoc(e.target.value)}>
          {locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </Field>
      <Field label="Add items" id="adj-search">
        <input id="adj-search" className="inp" type="search" placeholder="Search name or SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
      </Field>
      {matches.length > 0 && (
        <div className="card flush" style={{ marginTop: -6 }}>
          {matches.map((i) => (
            <button key={i.id} type="button" className="pick-row" style={{ all: 'unset', display: 'flex', justifyContent: 'space-between', padding: '8px 12px', cursor: 'pointer', width: '100%', boxSizing: 'border-box' }}
              onClick={() => { setLines([...lines, { item_id: i.id, count: qty(i.id, loc) }]); setSearch(''); }}>
              <span>{i.name} <span className="small muted mono">{i.sku}</span></span><span className="small muted">have {qty(i.id, loc)}</span>
            </button>
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <div className="tbl"><table>
          <thead><tr><th>Item</th><th className="num">Now</th><th className="num">Real count</th><th className="num">Change</th><th /></tr></thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={r.item_id}>
                <td>{r.i?.name ?? 'Item'}</td>
                <td className="num">{r.before}</td>
                <td className="num"><input className="inp mono" type="number" min={0} inputMode="numeric" value={r.count} onChange={(e) => setLines(lines.map((l, k) => (k === idx ? { ...l, count: Math.max(0, Number(e.target.value) || 0) } : l)))} style={{ width: 90, textAlign: 'right' }} aria-label={`Real count for ${r.i?.name}`} /></td>
                <td className="num" style={{ color: r.delta < 0 ? 'var(--warn)' : r.delta > 0 ? '#1e7a45' : undefined }}>{r.delta > 0 ? '+' : ''}{r.delta}</td>
                <td><button type="button" className="btn sm" onClick={() => setLines(lines.filter((_, k) => k !== idx))} aria-label="Remove">✕</button></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {changed.length > 0 && <div className="small">Value change: <b>{money(valueChange)}</b></div>}
      <Field label="Reason" id="adj-reason"><textarea id="adj-reason" className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Recount after delivery mix-up" /></Field>
      <Field label="PIN" id="adj-pin">
        <div className="row" style={{ gap: 10 }}>
          <input id="adj-pin" className="inp mono" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} style={{ maxWidth: 180 }} />
          <button type="button" className="btn sm" onClick={() => setPinMode('change')}>Change PIN</button>
        </div>
      </Field>
      <ErrorMsg error={error} />
    </Sheet>
  );
}
