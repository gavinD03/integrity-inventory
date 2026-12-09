import { useEffect, useMemo, useState } from 'react';
import { must, supabase } from '../lib/supabase';
import { JOB_TYPES, jobConflicts, SLOT, SLOTS_FOR, systemCost, verifyDoubles } from '../lib/build';
import { useData } from '../lib/data';
import { money } from '../lib/format';
import { SECTIONS, type BuildComponent, type BuildSystem, type Conflict, type JobItemSlot, type JobType, type Section } from '../lib/types';
import ItemChooser from './ItemChooser';
import { ErrorMsg } from './ui';

export const blankSystem = (): BuildSystem => ({ id: '', code: '', name: '', notes: null, active: true, job_type: 'treatment', system_components: [], system_items: [] });

type SysItem = BuildSystem['system_items'][number];
const slotOf = (x: SysItem): JobItemSlot => x.slot ?? 'other';

/**
 * A complete system for one job type. Water treatment = build-book pages (head, tank, finish, brine);
 * water heater / well pump / bladder tank = the same part slots an order uses. Any type can add other stock items.
 */
export default function SystemEditor({ system, components, conflicts, onSaved }: {
  system: BuildSystem;
  components: BuildComponent[];
  conflicts: Conflict[];
  onSaved: (id: string, msg: string) => void;
}) {
  const [d, setD] = useState<BuildSystem>(system);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setD(structuredClone(system)); setError(null); }, [system]);

  const type: JobType = d.job_type ?? 'treatment';
  const treatment = type === 'treatment';
  const slots = SLOTS_FOR[type];
  const byId = useMemo(() => new Map(components.map((c) => [c.id, c])), [components]);
  const pickedFor = (s: Section) => d.system_components.find((c) => c.section === s)?.component_id ?? '';
  const pick = (s: Section, id: string) => setD({ ...d, system_components: [...d.system_components.filter((c) => c.section !== s), ...(id ? [{ section: s, component_id: id }] : [])] });
  const slotItem = (s: JobItemSlot) => d.system_items.find((x) => slotOf(x) === s);
  const setSlot = (s: JobItemSlot, itemId: string | null, qty: number) =>
    setD({ ...d, system_items: [...d.system_items.filter((x) => slotOf(x) !== s), ...(itemId ? [{ item_id: itemId, qty, slot: s }] : [])] });
  const others = d.system_items.map((x, k) => ({ x, k })).filter(({ x }) => slotOf(x) === 'other');
  const warn = treatment ? jobConflicts(d.system_components.map((c) => c.component_id), conflicts, byId) : [];
  const changed = JSON.stringify(d) !== JSON.stringify(system);
  const { itemById } = useData();
  const doubles = verifyDoubles({ system_components: treatment ? d.system_components : [], system_items: d.system_items }, byId);
  const cost = systemCost({ system_components: treatment ? d.system_components : [], system_items: d.system_items.filter((x) => x.item_id) }, byId, itemById);

  async function save() {
    const code = d.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(code)) { setError('Code: letters, numbers and dashes only (e.g. SYS-1054-STD).'); return; }
    if (!d.name.trim()) { setError('Give the system a name.'); return; }
    const comps = treatment ? d.system_components : [];
    const allowed = new Set<JobItemSlot>([...slots, 'other']);
    const items = d.system_items.filter((x) => x.item_id && x.qty > 0 && allowed.has(slotOf(x)));
    if (treatment && !comps.length) { setError('Pick at least one page (head, tank, finish or brine).'); return; }
    if (!treatment && !items.length) { setError('Pick at least one part for this system.'); return; }
    if (warn.length) { setError(warn.join('; ')); return; }
    if (doubles.length) { setError(`${doubles.map((x) => `${itemById(x.item_id)?.name ?? 'A part'} is Verify on ${x.page}`).join('; ')}. Verify parts come installed on the head, so take them out of the system's items.`); return; }
    setBusy(true); setError(null);
    try {
      const row = { code, name: d.name.trim(), notes: d.notes?.trim() || null, active: d.active, job_type: type };
      const id = (must(d.id
        ? await supabase.from('systems').update(row).eq('id', d.id).select('id').single()
        : await supabase.from('systems').insert(row).select('id').single()) as { id: string }).id;
      must(await supabase.from('system_components').delete().eq('system_id', id).select('system_id'));
      if (comps.length) must(await supabase.from('system_components').insert(comps.map((c) => ({ system_id: id, section: c.section, component_id: c.component_id }))).select('system_id'));
      must(await supabase.from('system_items').delete().eq('system_id', id).select('id'));
      if (items.length) must(await supabase.from('system_items').insert(items.map((x) => ({ system_id: id, item_id: x.item_id, qty: x.qty, slot: slotOf(x) }))).select('id'));
      onSaved(id, d.id ? `${code} saved.` : `${code} added.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field">
          <span className="slot-label" id="s-type-label">Job type</span>
          <div className="chips" role="group" aria-labelledby="s-type-label">
            {JOB_TYPES.map((t) => <button type="button" key={t.key} className="chip" aria-pressed={type === t.key} onClick={() => setD({ ...d, job_type: t.key })}>{t.label}</button>)}
          </div>
        </div>
        <div className="grid2">
          <div className="field"><label htmlFor="s-code">System code</label><input id="s-code" className="mono" value={d.code} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} placeholder={treatment ? 'SYS-1054-STD' : type === 'water_heater' ? 'WH-50-GAS' : type === 'well_pump' ? 'WP-1HP' : 'BT-20'} /></div>
          <div className="field"><label htmlFor="s-name">Name</label><input id="s-name" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder={treatment ? 'Standard softener, 10×54' : type === 'water_heater' ? '50 gal gas water heater' : type === 'well_pump' ? '1 HP submersible pump' : '20 gal bladder tank'} /></div>
        </div>
        <div className="field"><label htmlFor="s-notes">Notes</label><textarea id="s-notes" value={d.notes ?? ''} onChange={(e) => setD({ ...d, notes: e.target.value })} /></div>
      </div>

      {treatment ? (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>Head, tank, finish, brine</h2>
          <div className="grid2">
            {SECTIONS.map((s) => (
              <div key={s.key} className="field">
                <label htmlFor={`s-${s.key}`}>{s.label}</label>
                <select id={`s-${s.key}`} value={pickedFor(s.key)} onChange={(e) => pick(s.key, e.target.value)}>
                  <option value="">—</option>
                  {components.filter((c) => c.section === s.key && c.active).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                </select>
              </div>
            ))}
          </div>
          {warn.length > 0 && <div className="err">{warn.join(' · ')}</div>}
        </div>
      ) : null}

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h2>{treatment ? 'Install parts' : 'Parts'}</h2>
        <p className="small muted" style={{ margin: 0 }}>Picked from stock. When an order uses this system, these fill in the job and can still be changed there.</p>
        {slots.map((s) => {
          const cfg = SLOT[s as Exclude<JobItemSlot, 'other'>];
          const cur = slotItem(s);
          return (
            <div key={s} className="slot-row">
              <div className="slot-label">{cfg.label}</div>
              <ItemChooser title={cfg.label} categories={cfg.categories} value={cur?.item_id ?? null} onChange={(id) => setSlot(s, id, cur?.qty ?? cfg.qty)} />
              {cur && <input aria-label={`${cfg.label} quantity`} type="number" min={0} step="any" className="slot-qty" value={cur.qty} title={cfg.qtyHint} onChange={(e) => setSlot(s, cur.item_id, Number(e.target.value))} />}
            </div>
          );
        })}
        <div className="slot-label" style={{ marginTop: 6 }}>Other items</div>
        <p className="small muted" style={{ margin: 0 }}>Anything else this system always needs (bypass, fittings kit, salt…).</p>
        {others.map(({ x, k }) => (
          <div key={k} className="slot-row slot-other">
            <ItemChooser title="System item" value={x.item_id || null} onChange={(id) => setD({ ...d, system_items: id ? d.system_items.map((y, kk) => (kk === k ? { ...y, item_id: id } : y)) : d.system_items.filter((_, kk) => kk !== k) })} />
            <input aria-label="Quantity" type="number" min={0} step="any" className="slot-qty" value={x.qty} onChange={(e) => setD({ ...d, system_items: d.system_items.map((y, kk) => (kk === k ? { ...y, qty: Number(e.target.value) } : y)) })} />
          </div>
        ))}
        <div><button type="button" className="btn sm" onClick={() => setD({ ...d, system_items: [...d.system_items, { item_id: '', qty: 1, slot: 'other' }] })}>+ Item from stock</button></div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
          <h2>System cost</h2>
          <span className="mono" style={{ fontSize: 24, fontWeight: 700 }}>{money(cost.total, true)}</span>
        </div>
        <div className="small muted">Everything this system pulls from stock, at today’s prices. Verify parts come installed on the head and are never bought again, so they don’t count{cost.onHead > 0 ? ` (they’d be ${money(cost.onHead, true)} if bought separately)` : ''}.</div>
        {doubles.length > 0 && (
          <div className="err small"><b>Bought twice:</b> {doubles.map((x) => `${itemById(x.item_id)?.name ?? 'A part'} (Verify on ${x.page})`).join(', ')} {doubles.length === 1 ? 'is' : 'are'} also in this system’s items. Take {doubles.length === 1 ? 'it' : 'them'} out: Verify parts come installed on the head.</div>
        )}
        {cost.missing.length > 0 && (
          <div className="err small"><b>{cost.missing.length} part{cost.missing.length === 1 ? '' : 's'} with no price, so this cost is too low:</b> {cost.missing.map((id) => itemById(id)?.name ?? 'Unknown').join(', ')}</div>
        )}
      </div>

      <div className="card row" style={{ justifyContent: 'flex-end' }}>
        <ErrorMsg error={error} />
        <button className="btn primary" disabled={busy || !changed} onClick={save}>{busy ? 'Saving…' : 'Save system'}</button>
      </div>
    </>
  );
}
