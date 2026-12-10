import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useData } from '../../lib/data';
import { ErrorMsg, Field, Sheet } from '../../components/ui';

const BUCKET = 'training-videos';
const SIGN_SECONDS = 60 * 60 * 6;

interface Deck {
  id: string; title: string; code: string | null; notes: string | null;
  kind: 'slides' | 'video'; path: string; slides: string[] | null; size_bytes: number | null; created_at: string;
  audience: Audience; published: boolean;
}
type Audience = 'build' | 'install' | 'service' | 'basics';
const CATALOG: Record<Audience, { label: string; short: string; who: string; field: boolean }> = {
  build: { label: 'Build guides', short: 'build', who: 'the warehouse (shop role)', field: false },
  install: { label: 'Install guides', short: 'install', who: 'field techs (tech role)', field: true },
  service: { label: 'Service guides', short: 'service', who: 'field techs (tech role)', field: true },
  basics: { label: 'Back to Basics', short: 'basics', who: 'field techs (tech role)', field: true },
};
const ALL: Audience[] = ['build', 'install', 'service', 'basics'];
const VID = /\.(mp4|mov|m4v|webm)$/i;
const vidMime = (name: string) => (/\.webm$/i.test(name) ? 'video/webm' : /\.(mov)$/i.test(name) ? 'video/quicktime' : 'video/mp4');

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fileOf = (d: Deck, i: number) => `${d.path}/${d.slides![i]}`;
const IMG = /\.(jpe?g|png|webp)$/i;
const mime = (name: string) => (/\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg');
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Training/Build Data: build guides for the warehouse, install guides for the field. Managers see and edit everything; shop sees published
 *  build guides, techs see published install guides. The database and storage policies enforce this, not just the screen. */
export default function Training() {
  const { isManager, roles } = useData();
  const canBuild = isManager || roles.includes('shop');
  const canInstall = isManager || roles.includes('tech');
  const tabs = ALL.filter((a) => (CATALOG[a].field ? canInstall : canBuild));
  const [tab, setTab] = useState<Audience>(tabs[0] ?? 'install');
  const [decks, setDecks] = useState<Deck[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Deck | null>(null);
  const [viewing, setViewing] = useState<Deck | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('training_videos').select('*').order('code', { nullsFirst: false }).order('created_at', { ascending: false });
    if (error) { setError(error.message); setLoaded(true); return; }
    const rows = (data ?? []) as Deck[];
    setDecks(rows);
    const coverPaths = rows.map((d) => (d.kind === 'slides' && d.slides?.length ? fileOf(d, 0) : d.path));
    if (coverPaths.length) {
      const signed = await supabase.storage.from(BUCKET).createSignedUrls(coverPaths, SIGN_SECONDS);
      if (signed.error) setError(signed.error.message);
      else setCovers(Object.fromEntries((signed.data ?? []).filter((s) => s.signedUrl && s.path).map((s) => [s.path as string, s.signedUrl as string])));
    }
    setLoaded(true);
  }, []);
  useEffect(() => { load(); }, [load]);

  const codes = useMemo(() => [...new Set(decks.filter((v) => (v.audience ?? 'build') === tab).map((v) => v.code).filter(Boolean) as string[])].sort(byName), [decks, tab]);
  const inTab = decks.filter((v) => (v.audience ?? 'build') === tab);
  const shown = inTab
    .filter((v) => !code || v.code === code)
    .filter((v) => !search || `${v.title} ${v.code ?? ''} ${v.notes ?? ''}`.toLowerCase().includes(search.toLowerCase()));

  async function remove(d: Deck) {
    setError(null);
    const del = await supabase.from('training_videos').delete().eq('id', d.id);
    if (del.error) { setError(del.error.message); return; }
    const files = d.kind === 'slides' ? (d.slides ?? []).map((_, i) => fileOf(d, i)) : [d.path];
    if (files.length) await supabase.storage.from(BUCKET).remove(files);
    setConfirmDel(null);
    load();
  }

  async function setPublished(d: Deck, on: boolean) {
    setError(null);
    const { error } = await supabase.from('training_videos').update({ published: on }).eq('id', d.id);
    if (error) setError(error.message); else load();
  }

  return (
    <main className="page" style={{ maxWidth: 1100 }}>
      <div className="page-head">
        <div>
          {!isManager && roles.every((r) => r === 'tech') && <Link to="/" className="small">← Home</Link>}
          <h1>{isManager ? 'Training/Build Data' : CATALOG[tab].label}</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>{isManager
            ? <>{CATALOG[tab].label} are seen by {CATALOG[tab].who} once you publish them. Unpublished ones stay on your screen only.</>
            : 'Step-by-step slides. Tap one to open it.'}</p>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <input className="inp" type="search" placeholder="Search" aria-label="Search training" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 200 }} />
          {isManager && <button className="btn primary" onClick={() => setAdding(true)}>+ Add to {CATALOG[tab].label}</button>}
        </div>
      </div>
      {tabs.length > 1 && (
        <div className="chips" role="tablist" aria-label="Catalog" style={{ marginBottom: 6 }}>
          {tabs.map((a) => (
            <button key={a} role="tab" className="chip" aria-selected={tab === a} aria-pressed={tab === a} onClick={() => { setTab(a); setCode(''); }}>
              {CATALOG[a].label} <span className="muted">· {decks.filter((v) => (v.audience ?? 'build') === a).length}</span>
            </button>
          ))}
        </div>
      )}
      {codes.length > 0 && (
        <div className="chips chip-scroll" role="group" aria-label="Code">
          <button className="chip" aria-pressed={!code} onClick={() => setCode('')}>All</button>
          {codes.map((c) => <button key={c} className="chip" aria-pressed={code === c} onClick={() => setCode(c)}>{c}</button>)}
        </div>
      )}
      <ErrorMsg error={error} />
      {loaded && inTab.length === 0 && (
        <div className="card muted">{isManager
          ? <>No {CATALOG[tab].label.toLowerCase()} yet. Tap <b>+ Add</b> and pick a slide .zip (like <span className="mono">H4-build-slides.zip</span>), a video, or a set of images.</>
          : 'Nothing here yet.'}</div>
      )}
      {loaded && inTab.length > 0 && shown.length === 0 && <div className="card muted">Nothing matches.</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))', gap: 14 }}>
        {shown.map((d) => {
          const cover = covers[d.kind === 'slides' && d.slides?.length ? fileOf(d, 0) : d.path];
          return (
            <div key={d.id} className="card flush" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
              {d.kind === 'slides' ? (
                <button type="button" onClick={() => setViewing(d)} aria-label={`Open ${d.title}`} style={{ all: 'unset', cursor: 'pointer', display: 'block', position: 'relative', aspectRatio: '16 / 9', background: '#1d2226' }}>
                  {cover && <img src={cover} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
                  <span style={{ position: 'absolute', right: 10, bottom: 10, background: 'rgba(0,0,0,.72)', color: '#fff', fontSize: 13, fontWeight: 700, padding: '4px 10px', borderRadius: 999 }}>▶ {d.slides?.length ?? 0} slides</span>
                </button>
              ) : cover
                ? <video src={`${cover}#t=2`} controls playsInline preload="metadata" style={{ width: '100%', aspectRatio: '16 / 9', background: '#111', display: 'block' }} />
                : <div style={{ aspectRatio: '16 / 9', background: '#1d2226' }} />}
              <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                  {d.code && <span className="pill dark-pill mono">{d.code}</span>}
                  <b style={{ minWidth: 0 }}>{d.title}</b>
                  {isManager && <span className="pill" style={{ marginLeft: 'auto', background: d.published ? '#dcfce7' : '#f1f1ef', color: d.published ? '#166534' : '#6b746f' }}>{d.published ? 'Published' : 'Only you'}</span>}
                </div>
                {d.notes && <div className="small">{d.notes}</div>}
                <div className="small muted">{day(d.created_at)}{d.kind === 'video' ? ' · video' : ''}</div>
                <div className="row" style={{ gap: 8, marginTop: 'auto', paddingTop: 6 }}>
                  {d.kind === 'slides' && <button className="btn sm primary" onClick={() => setViewing(d)}>Open</button>}
                  {isManager && <>
                    <button className="btn sm" onClick={() => setPublished(d, !d.published)}>{d.published ? 'Unpublish' : 'Publish'}</button>
                    <button className="btn sm" onClick={() => setEditing(d)}>Edit</button>
                    {confirmDel === d.id
                      ? <><button className="btn sm danger" onClick={() => remove(d)}>Yes, delete</button><button className="btn sm" onClick={() => setConfirmDel(null)}>Cancel</button></>
                      : <button className="btn sm danger" onClick={() => setConfirmDel(d.id)}>Delete</button>}
                  </>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {adding && <DeckSheet audience={tab} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
      {editing && <DeckSheet deck={editing} audience={editing.audience ?? 'build'} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {viewing && <Viewer deck={viewing} onClose={() => setViewing(null)} />}
    </main>
  );
}

/** Full-screen slide viewer: Back/Next, arrow keys, tap sides, swipe, fullscreen. */
function Viewer({ deck, onClose }: { deck: Deck; onClose: () => void }) {
  const n = deck.slides?.length ?? 0;
  const [i, setI] = useState(0);
  const [urls, setUrls] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);

  useEffect(() => {
    supabase.storage.from(BUCKET).createSignedUrls(deck.slides!.map((_, k) => fileOf(deck, k)), SIGN_SECONDS).then(({ data, error }) => {
      if (error) setError(error.message);
      else setUrls((data ?? []).map((s) => s.signedUrl ?? ''));
    });
  }, [deck]);
  const go = useCallback((d: number) => setI((x) => Math.max(0, Math.min(n - 1, x + d))), [n]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); }
      else if (e.key === 'Escape' && !document.fullscreenElement) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);
  useEffect(() => { if (urls[i + 1]) { const im = new Image(); im.src = urls[i + 1]; } }, [i, urls]);

  const full = () => {
    const el = box.current; if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  return (
    <div ref={box} role="dialog" aria-modal="true" aria-label={deck.title}
      style={{ position: 'fixed', inset: 0, zIndex: 60, background: '#111518', color: '#fff', display: 'flex', flexDirection: 'column' }}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => { const s = touch.current; touch.current = null; if (s == null) return; const dx = e.changedTouches[0].clientX - s; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }}>
      <div className="row" style={{ justifyContent: 'space-between', padding: '10px 14px', gap: 10 }}>
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          {deck.code && <span className="pill mono" style={{ background: '#fff', color: '#111' }}>{deck.code}</span>}
          <b style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{deck.title}</b>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm" onClick={full}>Fullscreen</button>
          <button className="btn sm" onClick={onClose} aria-label="Close">Close</button>
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', padding: '0 10px' }} onClick={(e) => { const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect(); go(e.clientX - r.left > r.width / 3 ? 1 : -1); }}>
        {error ? <div>{error}</div> : urls[i]
          ? <img src={urls[i]} alt={`Slide ${i + 1} of ${n}`} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8, userSelect: 'none' }} draggable={false} />
          : <div style={{ opacity: .7 }}>Loading…</div>}
      </div>
      <div className="row" style={{ justifyContent: 'center', gap: 14, padding: '12px 14px 16px' }}>
        <button className="btn" onClick={() => go(-1)} disabled={i === 0} style={{ minWidth: 110 }}>◀ Back</button>
        <span style={{ minWidth: 90, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{i + 1} / {n}</span>
        <button className="btn primary" onClick={() => go(1)} disabled={i >= n - 1} style={{ minWidth: 110 }}>Next ▶</button>
      </div>
    </div>
  );
}

function DeckSheet({ deck, audience: startAudience, onClose, onSaved }: { deck?: Deck; audience: Audience; onClose: () => void; onSaved: () => void }) {
  const [audience, setAudience] = useState<Audience>(startAudience);
  const [title, setTitle] = useState(deck?.title ?? '');
  const [code, setCode] = useState(deck?.code ?? '');
  const [notes, setNotes] = useState(deck?.notes ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function pick(list: FileList | null) {
    const fs = [...(list ?? [])];
    setFiles(fs);
    const first = fs[0]?.name ?? '';
    const m = first.match(/(?:^|[^A-Za-z0-9])([HTFBS]\d{1,2})(?=[^0-9]|$)/i);
    if (m && !code) setCode(m[1].toUpperCase());
    if (fs.length === 1 && /\.zip$/i.test(first) && !title.trim()) setTitle(m ? `How to ${audience === 'build' ? 'build' : audience === 'install' ? 'install' : 'service'} ${m[1].toUpperCase()}` : first.replace(/\.zip$/i, '').replace(/[-_]+/g, ' '));
  }

  /** Turns the picked files (one .zip or several images) into ordered image blobs. */
  async function slidesFrom(fs: File[]): Promise<{ name: string; blob: Blob }[]> {
    if (fs.length === 1 && /\.zip$/i.test(fs[0].name)) {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(fs[0]);
      const entries = Object.values(zip.files).filter((f) => !f.dir && IMG.test(f.name) && !f.name.split('/').pop()!.startsWith('.') && !f.name.includes('__MACOSX'));
      entries.sort((a, b) => byName(a.name, b.name));
      return Promise.all(entries.map(async (f) => ({ name: f.name.split('/').pop()!, blob: new Blob([await f.async('arraybuffer')], { type: mime(f.name) }) })));
    }
    return fs.filter((f) => IMG.test(f.name)).sort((a, b) => byName(a.name, b.name)).map((f) => ({ name: f.name, blob: f }));
  }

  async function save() {
    setError(null);
    if (!title.trim()) { setError('Give it a title.'); return; }
    const fields = { title: title.trim(), code: code.trim().toUpperCase() || null, notes: notes.trim() || null, audience };
    if (deck) {
      setBusy('Saving…');
      const { error } = await supabase.from('training_videos').update(fields).eq('id', deck.id);
      setBusy(null);
      if (error) setError(error.message); else onSaved();
      return;
    }
    if (!files.length) { setError('Pick a slide .zip, a video, or some images.'); return; }
    if (files.length === 1 && VID.test(files[0].name)) {
      const f = files[0];
      const ext = (f.name.split('.').pop() || 'mp4').toLowerCase();
      const path = `videos/${crypto.randomUUID()}.${ext}`;
      try {
        setBusy(`Uploading video (${Math.round(f.size / 1048576)} MB)…`);
        const up = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type || vidMime(f.name), upsert: false, cacheControl: '31536000' });
        if (up.error) throw new Error(up.error.message);
        setBusy('Saving…');
        const ins = await supabase.from('training_videos').insert({ ...fields, kind: 'video', path, slides: null, size_bytes: f.size });
        if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw new Error(ins.error.message); }
        onSaved();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
      return;
    }
    const folder = `slides/${crypto.randomUUID()}`;
    const uploaded: string[] = [];
    try {
      setBusy('Reading slides…');
      const slides = await slidesFrom(files);
      if (!slides.length) throw new Error('No JPG, PNG or WebP images found in what you picked.');
      const names: string[] = [];
      for (let k = 0; k < slides.length; k++) {
        setBusy(`Uploading ${k + 1} of ${slides.length}…`);
        const ext = (slides[k].name.split('.').pop() || 'jpg').toLowerCase();
        const name = `${String(k + 1).padStart(3, '0')}.${ext}`;
        const up = await supabase.storage.from(BUCKET).upload(`${folder}/${name}`, slides[k].blob, { contentType: mime(name), upsert: false, cacheControl: '31536000' });
        if (up.error) throw new Error(up.error.message);
        uploaded.push(`${folder}/${name}`); names.push(name);
      }
      setBusy('Saving…');
      const ins = await supabase.from('training_videos').insert({ ...fields, kind: 'slides', path: folder, slides: names, size_bytes: slides.reduce((s, x) => s + x.blob.size, 0) });
      if (ins.error) throw new Error(ins.error.message);
      onSaved();
    } catch (e) {
      if (uploaded.length) await supabase.storage.from(BUCKET).remove(uploaded);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Sheet title={deck ? 'Edit' : `Add to ${CATALOG[audience].label}`} sub={deck ? undefined : 'One .zip of slides, one video, or several images (they go in file-name order)'} onClose={onClose}
      foot={<><button className="btn" onClick={onClose} disabled={!!busy}>Cancel</button><button className="btn primary" onClick={save} disabled={!!busy}>{busy ?? 'Save'}</button></>}>
      {!deck && (
        <Field label="Slides" hint={files.length ? `${files.length === 1 ? files[0].name : `${files.length} files`}` : undefined} id="tv-file">
          <input id="tv-file" className="inp" type="file" multiple accept=".zip,application/zip,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.mov,.m4v" onChange={(e) => pick(e.target.files)} />
        </Field>
      )}
      <Field label="Catalog" hint={audience === 'build' ? 'Warehouse only (shop role). Field techs never see it.' : 'Field techs (tech role). Seen in their field guides book; the warehouse does not see it.'} id="tv-aud">
        <div className="chips" role="radiogroup" id="tv-aud">
          {ALL.map((a) => <button key={a} type="button" role="radio" className="chip" aria-checked={audience === a} aria-pressed={audience === a} onClick={() => setAudience(a)}>{CATALOG[a].label}</button>)}
        </div>
      </Field>
      <Field label="Title" id="tv-title"><input id="tv-title" className="inp" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={{ build: 'How to build H4', install: 'How to install a peroxide system', service: 'Servicing a softener', basics: 'How to glue PVC' }[audience]} /></Field>
      <Field label="Code" hint="Optional. The head, tank or system it covers, e.g. H4. Used for the filter chips." id="tv-code">
        <input id="tv-code" className="inp mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="H4" style={{ maxWidth: 140 }} />
      </Field>
      <Field label="Notes" id="tv-notes"><textarea id="tv-notes" className="inp" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Standard backwash-only filter head" /></Field>
      <ErrorMsg error={error} />
    </Sheet>
  );
}
