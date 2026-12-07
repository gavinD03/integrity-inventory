import { useEffect, useState } from 'react';
import { must, supabase } from '../../lib/supabase';
import { ACTION_LABEL, compLabel, conflictBetween, jobTypeLabel, useBuildBook } from '../../lib/build';
import { SECTIONS, type BuildComponent, type ComponentPart, type PartAction, type Section } from '../../lib/types';
import { ErrorMsg } from '../../components/ui';
import SystemEditor, { blankSystem } from '../../components/SystemEditor';
import ItemChooser from '../../components/ItemChooser';
import type { BuildSystem } from '../../lib/types';

const nextRev = (r: string) => (/^[A-Y]$/.test(r) ? String.fromCharCode(r.charCodeAt(0) + 1) : /^\d+$/.test(r) ? String(Number(r) + 1) : `${r}+`);
const blank = (section: Section): BuildComponent => ({ id: '', code: '', section, name: '', revision: 'A', revised_on: new Date().toISOString().slice(0, 10), notes: null, is_none: false, active: true, base_item_id: null, base_qty: 1, component_parts: [] });

/** The laminated build pages as data: one component per page, with its parts chart. */
export default function BuildBook() {
  const book = useBuildBook();
  const [selId, setSelId] = useState<string | null>(null);
  const [sys, setSys] = useState<BuildSystem | null>(null);
  const [draft, setDraft] = useState<BuildComponent | null>(null);
  const [conf, setConf] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [bump, setBump] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const sel = book.components.find((c) => c.id === selId) ?? null;
  // After a save/reload, point the open system at its fresh copy so the editor shows saved state.
  useEffect(() => { setSys((cur) => (cur?.id ? book.systems.find((x) => x.id === cur.id) ?? cur : cur)); }, [book.systems]);
  useEffect(() => {
    if (sel) {
      setDraft(structuredClone(sel));
      setConf(new Set(book.conflicts.flatMap((c) => (c.component_a === sel.id ? [c.component_b] : c.component_b === sel.id ? [c.component_a] : []))));
    }
  }, [selId, book.components, book.conflicts]); // eslint-disable-line react-hooks/exhaustive-deps


  const matches = (t: string) => !search || t.toLowerCase().includes(search.toLowerCase());
  const shown = book.components.filter((c) => (showArchived || c.active || c.id === selId) && matches(`${c.code} ${c.name}`));
  const archivedCount = book.components.filter((c) => !c.active).length + book.systems.filter((x) => !x.active).length;

  // Archive hides it from orders, the lookbook and new systems but keeps it for past jobs. Delete removes it for good (only if nothing uses it).
  async function setArchived(kind: 'page' | 'system', id: string, code: string, archived: boolean) {
    setError(null); setMsg(null);
    try {
      must(await supabase.from(kind === 'page' ? 'components' : 'systems').update({ active: !archived }).eq('id', id).select('id'));
      await book.reload();
      setMsg(archived ? `${code} archived. It's hidden from orders and the lookbook; past jobs keep it.` : `${code} restored.`);
    } catch (e) { setError((e as Error).message); }
  }
  async function remove(kind: 'page' | 'system', id: string, code: string) {
    if (!confirm(`Delete ${code} for good? This can't be undone.`)) return;
    setError(null); setMsg(null);
    try {
      must(await supabase.rpc(kind === 'page' ? 'delete_component' : 'delete_system', { p_id: id }));
      if (kind === 'page') { setSelId(null); setDraft(null); } else setSys(null);
      await book.reload();
      setMsg(`${code} deleted.`);
    } catch (e) { setError((e as Error).message); }
  }
  const actionBar = (kind: 'page' | 'system', id: string, code: string, active: boolean) => (
    <div className="card row" style={{ justifyContent: 'space-between', gap: 10, padding: '10px 14px' }}>
      <span className="small">{active ? <span className="pill ok">Active</span> : <span className="pill grey">Archived</span>}</span>
      <span className="row" style={{ gap: 8 }}>
        <button type="button" className="btn sm" onClick={() => setArchived(kind, id, code, active)}>{active ? 'Archive' : 'Restore'}</button>
        <button type="button" className="btn sm danger" onClick={() => remove(kind, id, code)}>Delete</button>
      </span>
    </div>
  );

  const setPart = (idx: number, patch: Partial<ComponentPart>) =>
    setDraft((d) => d && ({ ...d, component_parts: (d.component_parts ?? []).map((p, i) => (i === idx ? { ...p, ...patch } : p)) }));
  const addPart = () => setDraft((d) => d && ({
    ...d,
    component_parts: [...(d.component_parts ?? []), { line_no: (d.component_parts?.length ?? 0) + 1, action: 'verify' as PartAction, label: '', item_id: null, returns_item_id: null, spec: null, qty: 1 }],
  }));
  const removePart = (idx: number) => setDraft((d) => d && ({ ...d, component_parts: (d.component_parts ?? []).filter((_, i) => i !== idx).map((p, i) => ({ ...p, line_no: i + 1 })) }));
  const movePart = (idx: number, dir: -1 | 1) => setDraft((d) => {
    if (!d) return d;
    const ps = [...(d.component_parts ?? [])];
    const k = idx + dir;
    if (k < 0 || k >= ps.length) return d;
    [ps[idx], ps[k]] = [ps[k], ps[idx]];
    return { ...d, component_parts: ps.map((p, i) => ({ ...p, line_no: i + 1 })) };
  });

  const origConf = sel ? book.conflicts.flatMap((c) => (c.component_a === sel.id ? [c.component_b] : c.component_b === sel.id ? [c.component_a] : [])).sort().join() : '';
  const pageChanged = !!draft && (!sel || JSON.stringify({ ...sel, component_parts: sel.component_parts?.map(strip) }) !== JSON.stringify({ ...draft, component_parts: draft.component_parts?.map(strip) }));
  const changed = pageChanged || (!!draft && [...conf].sort().join() !== origConf);

  async function save() {
    if (!draft) return;
    const code = draft.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(code)) { setError('Code: letters, numbers and dashes only (e.g. H1-10).'); return; }
    if (!draft.name.trim()) { setError('Give it a name.'); return; }
    for (const p of draft.component_parts ?? []) {
      if (p.action === 'verify' && !p.item_id && !p.label?.trim()) { setError(`Line ${p.line_no}: pick the part to verify.`); return; }
      if ((p.action === 'add' || p.action === 'remove' || p.action === 'swap') && !p.item_id) { setError(`Line ${p.line_no}: pick the part from stock.`); return; }
      if (p.action === 'swap' && !p.returns_item_id) { setError(`Line ${p.line_no}: a swap needs the part that goes back to stock.`); return; }
      if (!(p.qty > 0)) { setError(`Line ${p.line_no}: quantity must be more than 0.`); return; }
    }
    setBusy(true); setError(null); setMsg(null);
    try {
      const isNew = !draft.id;
      const rev = !isNew && pageChanged && bump ? nextRev(draft.revision) : draft.revision;
      const row = { base_item_id: draft.base_item_id || null, base_qty: Number(draft.base_qty) > 0 ? Number(draft.base_qty) : 1, code, section: draft.section, name: draft.name.trim(), revision: rev, revised_on: !isNew && pageChanged && bump ? new Date().toISOString().slice(0, 10) : draft.revised_on, notes: draft.notes?.trim() || null, is_none: draft.is_none, active: draft.active };
      const saved = must(isNew
        ? await supabase.from('components').insert(row).select('id').single()
        : await supabase.from('components').update(row).eq('id', draft.id).select('id').single()) as { id: string };
      const id = saved.id;
      must(await supabase.from('component_parts').delete().eq('component_id', id).select('id'));
      const parts = (draft.component_parts ?? []).map((p, i) => ({
        component_id: id, line_no: i + 1, action: p.action, label: p.action === 'verify' ? (p.label?.trim() || null) : null,
        item_id: p.item_id || null, returns_item_id: p.action === 'swap' ? p.returns_item_id : null,
        spec: p.spec?.trim() || null, qty: p.qty,
      }));
      if (parts.length) must(await supabase.from('component_parts').insert(parts).select('id'));
      must(await supabase.from('component_conflicts').delete().or(`component_a.eq.${id},component_b.eq.${id}`).select('component_a'));
      const pairs = [...conf].map((o) => (id < o ? { component_a: id, component_b: o } : { component_a: o, component_b: id }));
      if (pairs.length) must(await supabase.from('component_conflicts').insert(pairs).select('component_a'));
      await book.reload();
      setSelId(id);
      setMsg(isNew ? `${code} added.` : rev !== draft.revision ? `${code} saved as revision ${rev}. Reprint its page.` : `${code} saved.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Build book</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>Edit the laminated pages here; sales sees them read-only in the Lookbook. Add and swap lines take parts from stock when a job is built; swap and remove lines put parts back.</p>
        </div>
        <div className="row">
          <button className="btn primary" onClick={() => { setSelId(null); setDraft(null); setSys(blankSystem()); setMsg(null); setError(null); }}>+ System</button>
          {SECTIONS.map((s) => <button key={s.key} className="btn" onClick={() => { setSys(null); setSelId(null); setDraft(blank(s.key)); setConf(new Set()); setMsg(null); setError(null); }}>+ {s.label}</button>)}
        </div>
      </div>
      <ErrorMsg error={book.error} />

      <div className="split">
        <aside className="side" style={{ order: -1 }}>
          <section className="card flush">
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input className="inp" type="search" placeholder="Search code or name" aria-label="Search components" value={search} onChange={(e) => setSearch(e.target.value)} />
              <label className="check small"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived ({archivedCount})</label>
            </div>
            {(() => {
              const list = book.systems.filter((x) => (showArchived || x.active || x.id === sys?.id) && matches(`${x.code} ${x.name}`));
              return (
                <div>
                  <div className="small muted" style={{ padding: '8px 12px', fontWeight: 700, borderTop: '1px solid var(--line-2)' }}>Systems ({list.length})</div>
                  {list.map((x) => (
                    <button key={x.id} type="button" className="pick-row tap-row" style={{ padding: '8px 12px', minHeight: 44, background: sys?.id === x.id ? 'var(--accent-soft)' : undefined, opacity: x.active ? 1 : 0.5 }} onClick={() => { setSelId(null); setDraft(null); setSys(x); setMsg(null); setError(null); }}>
                      <span className="grow" style={{ textAlign: 'left' }}><b className="mono">{x.code}</b>{x.name ? ` · ${x.name}` : ''}</span>
                      <span className="small muted">{!x.active ? 'Archived · ' : ''}{jobTypeLabel(x.job_type ?? 'treatment')}</span>
                    </button>
                  ))}
                </div>
              );
            })()}
            {SECTIONS.map((s) => {
              const list = shown.filter((c) => c.section === s.key);
              return (
                <div key={s.key}>
                  <div className="small muted" style={{ padding: '8px 12px', fontWeight: 700, borderTop: '1px solid var(--line-2)' }}>{s.label} ({list.length})</div>
                  {list.map((c) => (
                    <button key={c.id} type="button" className="pick-row tap-row" style={{ padding: '8px 12px', minHeight: 44, background: c.id === selId ? 'var(--accent-soft)' : undefined, opacity: c.active ? 1 : 0.5 }} onClick={() => { setSys(null); setSelId(c.id); setMsg(null); setError(null); }}>
                      <span className="grow" style={{ textAlign: 'left' }}><b className="mono">{c.code}</b>{c.name ? ` · ${c.name}` : ''}</span>
                      <span className="small muted">{!c.active ? 'Archived · ' : ''}rev {c.revision}</span>
                    </button>
                  ))}
                </div>
              );
            })}
            {book.loaded && book.components.length === 0 && <div className="small muted" style={{ padding: 12 }}>No pages yet. Start with + Head, + Tank, + Finish or + Brine.</div>}
          </section>
        </aside>

        <section className="main" style={{ gap: 16 }}>
          {msg && <div className="ok-msg">{msg}</div>}
          <ErrorMsg error={error} />
          {sys?.id ? actionBar('system', sys.id, sys.code, sys.active) : null}
          {!sys && draft?.id ? actionBar('page', draft.id, draft.code, sel?.active ?? draft.active) : null}
          {sys ? (
            <SystemEditor system={sys} components={book.components} conflicts={book.conflicts}
              onSaved={async (id, m) => { await book.reload(); setMsg(m); setSys((cur) => cur && { ...cur, id }); }} />
          ) : !draft ? (
            <div className="card muted">Pick a page on the left, or add one.</div>
          ) : (
            <>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="grid2">
                  <div className="field"><label htmlFor="c-code">Code (page barcode)</label><input id="c-code" className="mono" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })} placeholder="H1-10" /></div>
                  <div className="field"><label htmlFor="c-sec">Section</label>
                    <select id="c-sec" value={draft.section} onChange={(e) => setDraft({ ...draft, section: e.target.value as Section })}>
                      {SECTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </select></div>
                </div>
                <div className="field"><label htmlFor="c-name">Name</label><input id="c-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Standard softener head" /></div>
                <div className="field"><label htmlFor="c-notes">Footer notes (shows SEE NOTE on labels)</label><textarea id="c-notes" value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></div>
                <div className="row">
                  <label className="check"><input type="checkbox" checked={draft.is_none} onChange={(e) => setDraft({ ...draft, is_none: e.target.checked })} /> “None” code (F0 / B0)</label>
                  <span className="small muted">Revision {draft.revision} · {draft.revised_on}</span>
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <h2>Built on</h2>
                <p className="small muted" style={{ margin: 0 }}>The prebuilt unit this starts from, e.g. a complete WS1 valve. It comes out of stock as one item; the parts already inside it are only verified, never counted.</p>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <div style={{ flex: 1, minWidth: 0 }}><ItemChooser title="Built on (base unit)" value={draft.base_item_id ?? null} onChange={(id) => setDraft({ ...draft, base_item_id: id })} placeholder="No base (parts only). Search stock…" /></div>
                  {draft.base_item_id && <input aria-label="Base quantity" type="number" min={1} step="any" value={draft.base_qty ?? 1} onChange={(e) => setDraft({ ...draft, base_qty: Number(e.target.value) })} style={{ maxWidth: 80, textAlign: 'right' }} />}
                </div>
              </div>

              <div className="card flush">
                <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', justifyContent: 'space-between' }}>
                  <h2>Parts chart</h2>
                  <button className="btn sm" onClick={addPart}>+ Line</button>
                </div>
                <div className="tbl">
                  <table>
                    <thead><tr><th style={{ width: 40 }}>#</th><th style={{ width: 110 }}>Action</th><th>Part</th><th style={{ width: 150 }}>Spec</th><th style={{ width: 72 }} className="num">Qty</th><th style={{ width: 110 }}></th></tr></thead>
                    <tbody>
                      {(draft.component_parts ?? []).length === 0 && <tr><td colSpan={6} className="muted" style={{ padding: 16 }}>No lines yet.</td></tr>}
                      {(draft.component_parts ?? []).map((p, idx) => (
                        <tr key={idx}>
                          <td className="mono">{idx + 1}</td>
                          <td>
                            <select aria-label={`Line ${idx + 1} action`} value={p.action} onChange={(e) => setPart(idx, { action: e.target.value as PartAction })}>
                              {(Object.keys(ACTION_LABEL) as PartAction[]).map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
                            </select>
                          </td>
                          <td>
                            {p.action === 'verify' ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <ItemChooser title={`Line ${idx + 1}: part to verify`} value={p.item_id} onChange={(id) => setPart(idx, { item_id: id })} placeholder="Search stock for the part to verify…" />
                                <span className="small muted">Check only. Never changes stock.</span>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <ItemChooser title={`Line ${idx + 1} part`} value={p.item_id} onChange={(id) => setPart(idx, { item_id: id })} placeholder={p.action === 'remove' ? 'Part that goes back to stock…' : 'Search stock…'} />
                                {p.action === 'swap' && (
                                  <>
                                    <span className="small muted">Takes out and puts back on the shelf:</span>
                                    <ItemChooser title={`Line ${idx + 1}: part that goes back to stock`} value={p.returns_item_id} onChange={(id) => setPart(idx, { returns_item_id: id })} placeholder="Search stock…" />
                                  </>
                                )}
                              </div>
                            )}
                          </td>
                          <td><input aria-label={`Line ${idx + 1} spec`} value={p.spec ?? ''} onChange={(e) => setPart(idx, { spec: e.target.value })} placeholder="optional" style={{ width: '100%', minWidth: 0 }} /></td>
                          <td><input aria-label={`Line ${idx + 1} quantity`} type="number" min={0} step="any" value={p.qty} onChange={(e) => setPart(idx, { qty: Number(e.target.value) })} style={{ textAlign: 'right', width: 64 }} /></td>
                          <td className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            <button className="btn sm" aria-label="Move up" disabled={idx === 0} onClick={() => movePart(idx, -1)}>↑</button>
                            <button className="btn sm" aria-label="Move down" disabled={idx === (draft.component_parts?.length ?? 0) - 1} onClick={() => movePart(idx, 1)}>↓</button>
                            <button className="btn sm" aria-label="Remove line" onClick={() => removePart(idx)}>✕</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="small muted" style={{ padding: '10px 16px' }}>Verify: a part already inside the base; shown to the shop with its part number, but never changes stock. Add: takes the part from your supplies. Swap: takes the part and puts the one you took out back on the shelf. Remove: puts the part back.</div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <h2>Can’t be used with</h2>
                <p className="small muted" style={{ margin: 0 }}>Everything is allowed together unless you tick it here (e.g. an 8" head with a 10" tank). Sales sees a warning when they pick a conflicting combination.</p>
                <div className="chips">
                  {book.components.filter((c) => c.id !== draft.id && c.section !== draft.section && c.active).map((c) => (
                    <button key={c.id} type="button" className="chip" aria-pressed={conf.has(c.id)} onClick={() => { const n = new Set(conf); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); setConf(n); }}>
                      {compLabel(c)}{draft.id && conflictBetween(book.conflicts, draft.id, c.id)?.note ? ' *' : ''}
                    </button>
                  ))}
                </div>
              </div>

              <div className="card row" style={{ justifyContent: 'space-between' }}>
                {draft.id ? <label className="check"><input type="checkbox" checked={bump} onChange={(e) => setBump(e.target.checked)} /> Bump revision when saving changes ({draft.revision} → {nextRev(draft.revision)})</label> : <span />}
                <div className="row">
                  {error && <span className="small" style={{ color: '#b42318' }}>Couldn't save. See the message at the top.</span>}
                  <button className="btn primary" disabled={busy || !changed} onClick={save}>{busy ? 'Saving…' : 'Save page'}</button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function strip(p: ComponentPart) {
  return { line_no: p.line_no, action: p.action, label: p.label ?? null, item_id: p.item_id, returns_item_id: p.returns_item_id, spec: p.spec, qty: p.qty };
}
