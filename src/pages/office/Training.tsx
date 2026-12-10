import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ErrorMsg, Field, Sheet } from '../../components/ui';

const BUCKET = 'training-videos';

interface Video { id: string; title: string; code: string | null; notes: string | null; path: string; size_bytes: number | null; created_at: string }

const mb = (n: number | null) => (n ? `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB` : '');
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** Training videos (managers only for now). Files live in a private bucket; playback uses short-lived signed links. */
export default function Training() {
  const [videos, setVideos] = useState<Video[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Video | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('training_videos').select('*').order('code', { nullsFirst: false }).order('created_at', { ascending: false });
    if (error) { setError(error.message); setLoaded(true); return; }
    const rows = (data ?? []) as Video[];
    setVideos(rows);
    if (rows.length) {
      const signed = await supabase.storage.from(BUCKET).createSignedUrls(rows.map((r) => r.path), 60 * 60 * 6);
      if (signed.error) setError(signed.error.message);
      else setUrls(Object.fromEntries((signed.data ?? []).filter((s) => s.signedUrl && s.path).map((s) => [s.path as string, s.signedUrl as string])));
    }
    setLoaded(true);
  }, []);
  useEffect(() => { load(); }, [load]);

  const codes = useMemo(() => [...new Set(videos.map((v) => v.code).filter(Boolean) as string[])].sort(), [videos]);
  const shown = videos
    .filter((v) => !code || v.code === code)
    .filter((v) => !search || `${v.title} ${v.code ?? ''} ${v.notes ?? ''}`.toLowerCase().includes(search.toLowerCase()));

  async function remove(v: Video) {
    setError(null);
    const del = await supabase.from('training_videos').delete().eq('id', v.id);
    if (del.error) { setError(del.error.message); return; }
    await supabase.storage.from(BUCKET).remove([v.path]);
    setConfirmDel(null);
    load();
  }

  return (
    <main className="page" style={{ maxWidth: 1100 }}>
      <div className="page-head">
        <div>
          <h1>Training</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>How-to videos for building heads and systems. Only managers can see this for now.</p>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <input className="inp" type="search" placeholder="Search videos" aria-label="Search videos" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 220 }} />
          <button className="btn primary" onClick={() => setAdding(true)}>+ Add video</button>
        </div>
      </div>
      {codes.length > 0 && (
        <div className="chips chip-scroll" role="group" aria-label="Code">
          <button className="chip" aria-pressed={!code} onClick={() => setCode('')}>All</button>
          {codes.map((c) => <button key={c} className="chip" aria-pressed={code === c} onClick={() => setCode(c)}>{c}</button>)}
        </div>
      )}
      <ErrorMsg error={error} />
      {loaded && videos.length === 0 && (
        <div className="card muted">No training videos yet. Tap <b>+ Add video</b> to upload one (MP4 from your phone or computer works).</div>
      )}
      {loaded && videos.length > 0 && shown.length === 0 && <div className="card muted">Nothing matches.</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: 14 }}>
        {shown.map((v) => (
          <div key={v.id} className="card flush" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            {urls[v.path]
              ? <video src={`${urls[v.path]}#t=2`} controls playsInline preload="metadata" style={{ width: '100%', aspectRatio: '16 / 9', background: '#111', display: 'block' }} />
              : <div style={{ aspectRatio: '16 / 9', background: '#1d2226', color: '#aab', display: 'grid', placeItems: 'center' }}>Loading…</div>}
            <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
              <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                {v.code && <span className="pill dark-pill mono">{v.code}</span>}
                <b style={{ minWidth: 0 }}>{v.title}</b>
              </div>
              {v.notes && <div className="small">{v.notes}</div>}
              <div className="small muted">{day(v.created_at)}{v.size_bytes ? ` · ${mb(v.size_bytes)}` : ''}</div>
              <div className="row" style={{ gap: 8, marginTop: 'auto', paddingTop: 6 }}>
                <button className="btn sm" onClick={() => setEditing(v)}>Edit</button>
                {confirmDel === v.id
                  ? <><button className="btn sm danger" onClick={() => remove(v)}>Yes, delete</button><button className="btn sm" onClick={() => setConfirmDel(null)}>Cancel</button></>
                  : <button className="btn sm danger" onClick={() => setConfirmDel(v.id)}>Delete</button>}
              </div>
            </div>
          </div>
        ))}
      </div>

      {adding && <VideoSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
      {editing && <VideoSheet video={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </main>
  );
}

function VideoSheet({ video, onClose, onSaved }: { video?: Video; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(video?.title ?? '');
  const [code, setCode] = useState(video?.code ?? '');
  const [notes, setNotes] = useState(video?.notes ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(f: File | null) {
    setFile(f);
    if (f && !title.trim()) setTitle(f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '));
    const m = f?.name.match(/\b([HTFBS]\d{1,2})\b/i);
    if (f && m && !code) setCode(m[1].toUpperCase());
  }

  async function save() {
    setError(null);
    if (!title.trim()) { setError('Give it a title.'); return; }
    if (!video && !file) { setError('Pick a video file.'); return; }
    setBusy(true);
    try {
      if (video) {
        const { error } = await supabase.from('training_videos').update({ title: title.trim(), code: code.trim().toUpperCase() || null, notes: notes.trim() || null }).eq('id', video.id);
        if (error) throw new Error(error.message);
      } else if (file) {
        const ext = (file.name.split('.').pop() || 'mp4').toLowerCase();
        const path = `${crypto.randomUUID()}.${ext}`;
        const type = file.type || (ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4');
        const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: type, upsert: false, cacheControl: '31536000' });
        if (up.error) throw new Error(up.error.message.includes('maximum allowed size') || up.error.message.includes('too large') ? `That file is too big for storage (${(file.size / 1048576).toFixed(0)} MB). Trim it or export a smaller copy.` : up.error.message);
        const ins = await supabase.from('training_videos').insert({ title: title.trim(), code: code.trim().toUpperCase() || null, notes: notes.trim() || null, path, size_bytes: file.size });
        if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw new Error(ins.error.message); }
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={video ? 'Edit video' : 'Add training video'} sub={video ? undefined : 'MP4, MOV or WebM'} onClose={onClose}
      foot={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button><button className="btn primary" onClick={save} disabled={busy}>{busy ? (video ? 'Saving…' : `Uploading${file ? ` ${(file.size / 1048576).toFixed(0)} MB` : ''}…`) : 'Save'}</button></>}>
      {!video && (
        <Field label="Video file" id="tv-file">
          <input id="tv-file" className="inp" type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        </Field>
      )}
      <Field label="Title" id="tv-title"><input id="tv-title" className="inp" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="How to build a head: H4" /></Field>
      <Field label="Code" hint="Optional. The head, tank or system it covers, e.g. H4. Used for the filter chips." id="tv-code">
        <input id="tv-code" className="inp mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="H4" style={{ maxWidth: 140 }} />
      </Field>
      <Field label="Notes" id="tv-notes"><textarea id="tv-notes" className="inp" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Standard backwash-only filter head" /></Field>
      <ErrorMsg error={error} />
    </Sheet>
  );
}
