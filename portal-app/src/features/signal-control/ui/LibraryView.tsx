// The Dynamic Cinematic Asset Manager: every preset and its videos, media health, and the library's backup file.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { LibraryFile } from '../lib/assetLibrary';
import type { ImportPreview } from '../engine/assetManager';
import type { LibrarySnapshot } from '../media/mediaLibrary';
import type { Preset } from '../registry/registry';
import { Dialog, useShow } from './shared';
import { LocalMediaPanel } from './LocalMediaPanel';
import { LibraryPresetRow } from './LibraryPresetRow';
import { AssetPreview, type PreviewTarget } from './AssetPreview';
import { canReferenceFiles, pickSearchFolder } from './libraryShared';
import { PicturesPanel, picksFromDrop } from './PicturesPanel';
import { UniversalPanel } from './UniversalPanel';
import { PortablePanel } from './PortablePanel';
import { download } from './FxRack';
import { confirmAction } from './confirm';
import { AddPresetDialog } from './AddPresetDialog';
import { categoriesOf } from '../lib/presetFilter';

type Filter = 'all' | 'ready' | 'attention' | 'empty' | 'added';
const BROKEN = ['missing', 'changed', 'session-ended', 'needs-permission'];
const HARMLESS_REASONS = ['not-produced', 'not-imported'];

export function needsAttention(preset: Preset, library: LibrarySnapshot): boolean {
  const found = library.availability[preset.id];
  if (found?.kind === 'missing' && !HARMLESS_REASONS.includes(found.reason)) return true;
  return Boolean(library.entries[preset.id]?.variations.some((v) => BROKEN.includes(library.variationStates[v.id])));
}

type PendingImport = { text: string; mode: 'merge' | 'replace'; file: LibraryFile; preview: ImportPreview };

function LibraryFilePanel() {
  const { c, s } = useShow();
  const [artwork, setArtwork] = useState(true);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [undoAt, setUndoAt] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const looks = useRef<HTMLInputElement>(null);
  useEffect(() => { void c.assets.lastImportAt().then(setUndoAt); }, [c]);

  const inspect = (text: string, mode: 'merge' | 'replace') => {
    const result = c.assets.inspectImport(text, mode);
    if (!result.ok) { c.notify(result.error, 'error'); setPending(null); return; }
    setPending({ text, mode, file: result.file, preview: result.preview });
  };
  const apply = async () => {
    if (!pending) return;
    const { file: library, mode } = pending;
    setPending(null);
    if (await c.assets.importLibrary(library, mode)) c.notify('Library imported. Videos that this machine cannot find are shown as missing: use “Relink missing from a folder”.', 'info');
    setUndoAt(await c.assets.lastImportAt());
  };

  return (
    <section className="sc-libfile" aria-label="Library backup">
      <div className="sc-row">
        <span className="sc-hint">Library backup:</span>
        <button type="button" className="sc-btn sc-btn--small" data-testid="library-export" onClick={() => void c.assets.exportLibrary(artwork).then((text) => download(`signal-control-library-${new Date().toISOString().slice(0, 10)}.json`, text))}>Export library</button>
        <label className="sc-lib__own"><input type="checkbox" checked={artwork} onChange={(e) => setArtwork(e.target.checked)} /> with thumbnails</label>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => file.current?.click()}>Import library…</button>
        <input ref={file} type="file" accept="application/json,.json" hidden data-testid="library-import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((text) => inspect(text, 'merge')); e.target.value = ''; }} />
        {undoAt && <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction('Put the library back to how it was before the last import?', 'Undo import').then((ok) => { if (ok) void c.assets.undoImport().then(() => c.assets.lastImportAt()).then(setUndoAt); }); }}>Undo last import</button>}
      </div>
      <p className="sc-hint">The file lists presets, names, videos by relative path or fingerprint, loop settings, looks{artwork ? ' and thumbnails' : ''}. It holds no video, no full paths and no overlay artwork. Thumbnails are your artwork: keep the file private. Cue sets are saved from the Sets tab.</p>
      <div className="sc-row">
        <span className="sc-hint">Preset looks and transitions only:</span>
        <button type="button" className="sc-btn sc-btn--small" data-testid="profiles-export" onClick={() => download('signal-control-preset-settings.json', c.exportProfiles())}>Export</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => looks.current?.click()}>Import</button>
        <input ref={looks} type="file" accept="application/json,.json" hidden data-testid="profiles-import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => c.importProfiles(t)); e.target.value = ''; }} />
      </div>
      {pending && (
        <Dialog title="Import library" onClose={() => setPending(null)}>
          <fieldset className="sc-libfile__mode">
            <legend>How to import</legend>
            <label><input type="radio" name="import-mode" checked={pending.mode === 'merge'} onChange={() => inspect(pending.text, 'merge')} /> Merge: presets in the file are updated, the others stay</label>
            <label><input type="radio" name="import-mode" checked={pending.mode === 'replace'} onChange={() => inspect(pending.text, 'replace')} /> Replace: the library becomes exactly what is in the file</label>
          </fieldset>
          <p data-testid="import-preview">{pending.preview.adds} preset(s) added, {pending.preview.replaces} updated{pending.mode === 'replace' ? `, ${pending.preview.removes} removed` : ''}. The file lists {pending.preview.variations} added video(s) and {pending.preview.artwork} thumbnail(s).</p>
          {pending.preview.skipped.length > 0 && <p className="sc-hint sc-hint--warn">Will be skipped: {pending.preview.skipped.slice(0, 4).join('; ')}{pending.preview.skipped.length > 4 ? '…' : ''}</p>}
          {s.program.presetId && <p className="sc-hint sc-hint--warn">A preset is on the program output. Import between sets: it can change what is on air.</p>}
          <p className="sc-hint">You can undo this import. Your video files are never changed.</p>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="import-apply" onClick={() => void apply()}>Import</button>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function LibraryView() {
  const { c, s } = useShow();
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [category, setCategory] = useState('');
  const categories = useMemo(() => categoriesOf(s.presets), [s.presets]);
  const chosenCategory = categories.includes(category) ? category : '';
  const [open, setOpen] = useState<string | null>(s.focusedId);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const followed = useRef(s.focusedId);

  // Choosing a preset anywhere (or adding one) opens its row here.
  useEffect(() => {
    if (followed.current === s.focusedId) return;
    followed.current = s.focusedId;
    setOpen(s.focusedId);
    window.requestAnimationFrame(() => listRef.current?.querySelector(`[data-testid="library-${s.focusedId}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [s.focusedId]);

  const toggle = useCallback((id: string) => setOpen((current) => (current === id ? null : id)), []);

  const counts = useMemo(() => ({
    ready: s.presets.filter((p) => s.library.availability[p.id]?.kind === 'ready').length,
    attention: s.presets.filter((p) => needsAttention(p, s.library)).length,
    videos: Object.values(s.library.entries).reduce((n, e) => n + e.variations.length, 0),
  }), [s.presets, s.library]);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return s.presets.filter((p) => {
      const ready = s.library.availability[p.id]?.kind === 'ready';
      if (filter === 'ready' && !ready) return false;
      if (filter === 'attention' && !needsAttention(p, s.library)) return false;
      if (filter === 'empty' && (ready || needsAttention(p, s.library))) return false;
      if (filter === 'added' && !p.custom) return false;
      if (chosenCategory && p.category !== chosenCategory) return false;
      return !text || `${p.id} ${Number(p.id)} ${p.name} ${s.library.entries[p.id]?.variations.map((v) => v.label).join(' ') ?? ''}`.toLowerCase().includes(text);
    });
  }, [s.presets, s.library, query, filter, chosenCategory]);

  const tracked = (label: string) => (done: number, total: number) => setProgress(done < total ? `${label} ${done}/${total}…` : null);

  // Files or a folder dropped anywhere on this page are imported as presets, like “Import many as presets”.
  const [dropping, setDropping] = useState(false);
  const dropHandlers = {
    onDragOver: (e: DragEvent<HTMLElement>) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } },
    onDragLeave: (e: DragEvent<HTMLElement>) => { if (e.currentTarget === e.target) setDropping(false); },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      setDropping(false);
      void picksFromDrop(e.dataTransfer).then((picks) => {
        if (!picks.length) { c.notify('Nothing that can be added was dropped (GIF, WebP, PNG, JPEG, MP4, MOV, WebM).', 'warn'); return; }
        const withHandles = picks.every((p) => p.handle);
        c.pictures.start(picks, { mode: withHandles && canReferenceFiles() ? 'reference' : 'copy' });
      });
    },
  };

  return (
    <section className={`sc-panel sc-view${dropping ? ' sc-view--drop' : ''}`} aria-labelledby="sc-lib-h" data-testid="library-view" {...dropHandlers}>
      <div className="sc-row sc-lib__bar">
        <h2 id="sc-lib-h" className="sc-panel__title">Asset Library</h2>
        <button type="button" className="sc-btn sc-btn--accent sc-addbutton" data-testid="add-preset" onClick={() => setAdding(true)}>+ Add preset</button>
      </div>
      <p className="sc-hint">Local video is the source for live shows. Nothing is uploaded unless an administrator chooses “Upload to private cloud”, and cloud storage is never needed to perform. These files do not go through the portal’s artist upload and scanning pipeline.</p>
      <LocalMediaPanel />
      {s.library.localError && <p className="sc-hint sc-hint--warn">{s.library.localError}</p>}
      {s.library.cloudError && <p className="sc-hint sc-hint--warn">{s.library.cloudError}</p>}

      <div className="sc-row sc-health" data-testid="media-health">
        <span>{s.presets.length} presets · {counts.ready} playable · <span className={counts.attention ? 'sc-health__bad' : undefined}>{counts.attention} need attention</span> · {counts.videos} added video{counts.videos === 1 ? '' : 's'}</span>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => { setProgress('Checking videos…'); void c.refreshLibrary().then(() => c.assets.recheck(tracked('Checking'))).finally(() => setProgress(null)); }}>Re-check assets</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="relink-folder" title="Finds moved videos by size and fingerprint" onClick={() => void pickSearchFolder().then((folder) => { if (folder) void c.assets.relinkFromFolder(folder); })}>Relink missing from a folder…</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="make-thumbnails" onClick={() => { void c.assets.generateMissingThumbnails(tracked('Thumbnails')).finally(() => setProgress(null)); }}>Make missing thumbnails</button>
        {s.library.filesNeedingPermission > 0 && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.reconnectFolder()}>Reconnect local media ({s.library.filesNeedingPermission} file{s.library.filesNeedingPermission === 1 ? '' : 's'})</button>}
        {progress && <span className="sc-hint" role="status">{progress}</span>}
      </div>

      <LibraryFilePanel />
      <PicturesPanel categories={categories} />
      <UniversalPanel categories={categories} />
      <PortablePanel />

      <div className="sc-row">
        <input className="sc-input sc-lib__search" type="search" placeholder="Search presets and videos" aria-label="Search presets" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="sc-select" aria-label="Show presets" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="all">All</option><option value="ready">Playable</option><option value="attention">Need attention</option><option value="empty">Awaiting media</option><option value="added">Added here</option>
        </select>
        {categories.length > 0 && (
          <select className="sc-select" aria-label="Show category" value={chosenCategory} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>{categories.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        )}
        {shown.length !== s.presets.length && <span className="sc-hint">{shown.length} shown</span>}
      </div>
      {adding && <AddPresetDialog categories={categories} onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); setQuery(''); setFilter('all'); setCategory(''); setOpen(id); }} />}
      <ul className="sc-lib" ref={listRef} data-testid="library-list">
        {shown.map((p) => <LibraryPresetRow key={p.id} preset={p} open={open === p.id} onToggle={toggle} onPreview={setPreview} />)}
      </ul>
      {!shown.length && <p className="sc-hint">No preset matches.</p>}
      {preview && <AssetPreview key={`${preview.presetId}:${preview.variationId}`} target={preview} onClose={() => setPreview(null)} />}
    </section>
  );
}
