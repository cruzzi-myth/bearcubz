import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { listDerived } from '../media/derivedMedia';
import { storageEstimate } from '../media/localStore';
import { MAX_CATEGORY } from '../lib/assetLibrary';
import { PICKER_EXTENSIONS } from '../lib/mediaManifest';
import { pickerId } from '../lib/accountScope';
import type { AddMode, Pick } from '../engine/assetManager';
import { MAX_BATCH, type BatchItem } from '../engine/pictureBatch';
import { MEDIA_PICKER_TYPES, VIDEO_ACCEPT, canReferenceFiles, megabytes } from './libraryShared';
import { useShow } from './shared';

type DirectoryLike = { entries(): AsyncIterable<[string, FileSystemHandle]> };
const MAX_FOLDER_FILES = 2000;

/** Every file in a folder (three levels down) that can be added, each with the handle that lets it stay where it is. */
async function collectFolder(dir: FileSystemDirectoryHandle, out: Pick[], depth = 0): Promise<void> {
  for await (const [name, handle] of (dir as unknown as DirectoryLike).entries()) {
    if (out.length >= MAX_FOLDER_FILES || name.startsWith('.')) continue;
    if (handle.kind === 'file' && PICKER_EXTENSIONS.test(name)) out.push({ file: await (handle as FileSystemFileHandle).getFile(), handle: handle as FileSystemFileHandle });
    else if (handle.kind === 'directory' && depth < 3) await collectFolder(handle as FileSystemDirectoryHandle, out, depth + 1);
  }
}

/** What was dropped: files, and folders, with handles where Chrome gives them (so nothing has to be copied). */
export async function picksFromDrop(data: DataTransfer): Promise<Pick[]> {
  const out: Pick[] = [];
  const items = [...data.items].filter((i) => i.kind === 'file');
  // Handles must be asked for in the drop event itself, before anything is awaited.
  const handles = items.map((item) => (item as unknown as { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.() ?? null);
  const files = items.map((item) => item.getAsFile());
  for (let i = 0; i < items.length; i += 1) {
    const handle = handles[i] ? await handles[i] : null;
    if (handle?.kind === 'directory') await collectFolder(handle as FileSystemDirectoryHandle, out);
    else if (handle?.kind === 'file') { const file = await (handle as FileSystemFileHandle).getFile(); if (PICKER_EXTENSIONS.test(file.name)) out.push({ file, handle: handle as FileSystemFileHandle }); }
    else if (files[i] && PICKER_EXTENSIONS.test(files[i]!.name)) out.push({ file: files[i]! });
  }
  return out;
}

type Usage = { copies: number; copyBytes: number; used: number | null; quota: number | null };

/** What the converted videos and this browser's storage hold. It is read again when an import finishes, never polled. */
function StorageLine({ refresh }: { refresh: unknown }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [list, space] = await Promise.all([listDerived().catch(() => []), storageEstimate().catch(() => null)]);
      if (!alive) return;
      const kept = list.filter((r) => r.storageName);
      setUsage({ copies: kept.length, copyBytes: kept.reduce((n, r) => n + r.bytes, 0), used: space?.usedBytes ?? null, quota: space?.quotaBytes ?? null });
    })();
    return () => { alive = false; };
  }, [refresh]);
  if (!usage) return null;
  const share = usage.used !== null && usage.quota ? usage.used / usage.quota : null;
  const level = share === null ? 'ok' : share >= 0.9 ? 'full' : share >= 0.7 ? 'high' : 'ok';
  return (
    <p className={`sc-hint sc-pictures__storage is-${level}`} data-testid="pictures-storage" data-level={level}>
      Converted videos kept in this browser: {usage.copies} ({megabytes(usage.copyBytes)}).
      {share !== null && usage.used !== null && usage.quota ? ` Browser storage: ${megabytes(usage.used)} used of about ${megabytes(usage.quota)} (${Math.round(share * 100)}%).` : ' This browser cannot say how much storage is left.'}
      {level === 'high' && ' Storage is getting full: remove presets you no longer need before a large import.'}
      {level === 'full' && ' Storage is almost full: new imports may be refused. Remove presets you no longer need.'}
      {' '}Original files are never counted here or changed.
    </p>
  );
}

const LABEL: Record<BatchItem['status'], string> = { waiting: 'Waiting', working: 'Converting', done: 'Added', skipped: 'Already there', failed: 'Not added', cancelled: 'Cancelled' };

export function PicturesPanel({ categories }: { categories: string[] }) {
  const { c } = useShow();
  const batch = c.pictures;
  const state = useSyncExternalStore(batch.subscribe, batch.snapshot);
  const [category, setCategory] = useState('Animations');
  const [mode, setMode] = useState<AddMode>(canReferenceFiles() ? 'reference' : 'copy');
  const input = useRef<HTMLInputElement>(null);

  const begin = (picks: Pick[]) => {
    if (!picks.length) { c.notify('No GIF, WebP, PNG, JPEG, MP4, MOV or WebM files were found there.', 'warn'); return; }
    // Without a remembered handle a file cannot stay where it is; it is copied instead, so that it survives the tab.
    const withHandles = picks.every((p) => p.handle);
    const chosen: AddMode = mode === 'reference' && !withHandles ? 'copy' : mode;
    const { refused } = batch.start(picks, { mode: chosen, category });
    if (refused) c.notify(`${refused} file${refused === 1 ? '' : 's'} left out: at most ${MAX_BATCH} at a time.`, 'warn');
  };
  const chooseFiles = async () => {
    const picker = (window as unknown as { showOpenFilePicker?: (o: unknown) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker;
    if (!picker) { input.current?.click(); return; }
    try {
      const handles = await picker({ multiple: true, id: pickerId('video'), types: MEDIA_PICKER_TYPES });
      begin(await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle }))));
    } catch { /* cancelled */ }
  };
  const chooseFolder = async () => {
    const picker = (window as unknown as { showDirectoryPicker?: (o: unknown) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (!picker) { c.notify('This browser cannot pick a folder. Choose the files instead.', 'warn'); return; }
    try {
      const dir = await picker({ mode: 'read', id: pickerId('media') });
      const picks: Pick[] = [];
      await collectFolder(dir, picks);
      begin(picks);
    } catch { /* cancelled */ }
  };

  const done = state.items.filter((i) => i.status === 'done' || i.status === 'skipped' || i.status === 'failed' || i.status === 'cancelled').length;
  const working = state.items.find((i) => i.status === 'working');
  const unfinished = state.items.filter((i) => i.status === 'failed' || i.status === 'cancelled').length;
  const persistent = mode !== 'session';

  return (
    <section className="sc-pictures" aria-label="Import pictures and animations" data-testid="pictures-panel">
      <div className="sc-row">
        <strong>Animated pictures and videos</strong>
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="pictures-files" onClick={() => void chooseFiles()}>Import many as presets…</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="pictures-folder" onClick={() => void chooseFolder()}>Import a folder…</button>
        <input ref={input} type="file" multiple hidden accept={VIDEO_ACCEPT} data-testid="pictures-input" onChange={(e) => { begin([...(e.target.files ?? [])].map((file) => ({ file }))); e.target.value = ''; }} />
        <label className="sc-field"><span>Category</span>
          <input className="sc-input" aria-label="Category for imported presets" value={category} maxLength={MAX_CATEGORY} list="sc-pictures-categories" onChange={(e) => setCategory(e.target.value)} />
          <datalist id="sc-pictures-categories">{categories.map((value) => <option key={value} value={value} />)}</datalist>
        </label>
        <label className="sc-field"><span>Keep</span>
          <select className="sc-select" aria-label="How imported files are kept" data-testid="pictures-mode" value={mode} onChange={(e) => setMode(e.target.value as AddMode)}>
            {canReferenceFiles() && <option value="reference">Originals stay where they are (recommended)</option>}
            <option value="copy">Copy originals into this browser</option>
            <option value="session">This session only</option>
          </select>
        </label>
      </div>
      <p className="sc-hint">
        GIF, WebP, PNG and JPEG are converted to video here, on this Mac, one at a time. Nothing is uploaded and the original files are never changed. You can also drop files or a folder anywhere on this page.
        {persistent ? ' The converted videos stay in this browser after Chrome is closed.' : ' This session only: the presets are gone when this tab closes.'}
      </p>
      <StorageLine refresh={`${state.running}:${state.items.filter((i) => i.status === 'done').length}`} />
      {state.items.length > 0 && (
        <div className="sc-pictures__queue" data-testid="pictures-queue">
          <div className="sc-row">
            <progress max={state.items.length} value={done} aria-label="Import progress" />
            <span data-testid="pictures-summary">{done} of {state.items.length}{working ? ` · converting “${working.name}” ${Math.round(working.fraction * 100)}%` : state.running ? '' : ' · finished'}</span>
            {state.running && <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid="pictures-cancel" disabled={state.cancelling} onClick={() => batch.cancel()}>{state.cancelling ? 'Cancelling…' : 'Cancel'}</button>}
            {!state.running && unfinished > 0 && <button type="button" className="sc-btn sc-btn--small" data-testid="pictures-retry" onClick={() => batch.retryUnfinished()}>Retry {unfinished} not added</button>}
            {!state.running && <button type="button" className="sc-btn sc-btn--small" data-testid="pictures-clear" onClick={() => batch.clearFinished()}>Clear list</button>}
          </div>
          <ol className="sc-pictures__list" aria-label="Files in this import">
            {state.items.map((i) => (
              <li key={i.key} data-status={i.status} data-testid="pictures-item">
                <span className="sc-pictures__state">{LABEL[i.status]}{i.status === 'working' ? ` ${Math.round(i.fraction * 100)}%` : ''}</span>
                <span className="sc-pictures__name" title={i.name}>{i.name}</span>
                <span className="sc-hint">{megabytes(i.bytes)}{i.presetId ? ` · SC-${i.presetId}` : ''}{i.note ? ` · ${i.note}` : ''}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
