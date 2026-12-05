import { useRef, useState } from 'react';
import { LIBRARY_FOLDERS } from '../lib/portable';
import type { BackupKind } from '../lib/portable';
import type { Progress } from '../engine/portableLibrary';
import { confirmAction } from './confirm';
import { megabytes } from './libraryShared';
import { useShow } from './shared';

function save(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

/** Backup, restore and reconnection: move the whole visual library to another computer, or take it back from a drive. */
export function PortablePanel() {
  const { c } = useShow();
  const portable = c.portable;
  const [open, setOpen] = useState(() => { try { return window.sessionStorage.getItem('sc5.portable-open') === '1'; } catch { return false; } });
  const [progress, setProgress] = useState<Progress>(null);
  const [message, setMessage] = useState('');
  const [estimate, setEstimate] = useState<{ kind: BackupKind; files: number; bytes: number; free: number | null } | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof portable.inspect>> | null>(null);
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [folder, setFolder] = useState<string>('');
  const restoreInput = useRef<HTMLInputElement>(null);
  const verifyInput = useRef<HTMLInputElement>(null);
  const toggle = () => { const next = !open; setOpen(next); try { window.sessionStorage.setItem('sc5.portable-open', next ? '1' : '0'); } catch { /* a convenience */ } };
  const busy = progress !== null;

  const plan = async (kind: BackupKind) => {
    const e = await portable.estimate(kind);
    setEstimate({ kind, files: e.files, bytes: e.bytes + e.manifestBytes, free: e.browserFree });
  };
  const run = async (kind: BackupKind) => {
    setEstimate(null); setMessage('');
    const out = await portable.backup(kind, {}, setProgress);
    setProgress(null);
    if (!out.ok) { setMessage(out.error); return; }
    save(`signal-control-${kind === 'configuration' ? 'configuration' : 'complete'}-backup-${stamp()}.scbackup`, out.file);
    setMessage(`${kind === 'configuration' ? 'Configuration backup' : `Complete backup with ${out.files} media file${out.files === 1 ? '' : 's'}`} saved to your downloads (${megabytes(out.file.size)}).${out.missing.length ? ` Not included, because they could not be read: ${out.missing.slice(0, 4).join(', ')}${out.missing.length > 4 ? ', …' : ''}.` : ''}`);
  };
  const check = async (file: File, verify: boolean) => {
    setMessage(''); setPreview(null); setBackupFile(file);
    const out = await portable.inspect(file, verify, setProgress);
    setProgress(null);
    if (!out.ok) { setMessage(out.error); setBackupFile(null); return; }
    setPreview(out);
    if (verify) setMessage(out.bad.length ? `Integrity check: ${out.bad.length} file${out.bad.length === 1 ? '' : 's'} do not match what was recorded: ${out.bad.slice(0, 4).join(', ')}.` : `Integrity check passed: ${out.checked} file${out.checked === 1 ? '' : 's'} match their recorded digests.`);
  };
  const restore = async () => {
    if (!preview || !preview.ok || !backupFile) return;
    const p = preview.preview;
    const ok = await confirmAction(`Merge this backup into the library? It adds ${p.assets.added} media file${p.assets.added === 1 ? '' : 's'}, ${p.looks.added} look${p.looks.added === 1 ? '' : 's'}, ${p.banks.added} bank${p.banks.added === 1 ? '' : 's'} and ${p.savedChains.added} saved chain${p.savedChains.added === 1 ? '' : 's'}. Nothing you have is replaced: clashing names get a number.`, 'Merge');
    if (!ok) return;
    const done = await portable.restore(backupFile, preview.backup, setProgress);
    setProgress(null); setPreview(null); setBackupFile(null);
    setMessage(`Merged: ${done.assets} media file${done.assets === 1 ? '' : 's'}, ${done.presets} cinematic${done.presets === 1 ? '' : 's'}, ${done.looks} look${done.looks === 1 ? '' : 's'}, ${done.banks} bank${done.banks === 1 ? '' : 's'}, ${done.chains} chain${done.chains === 1 ? '' : 's'}, ${done.atmospheres} atmosphere${done.atmospheres === 1 ? '' : 's'}, ${done.overlayConfigs} overlay configuration${done.overlayConfigs === 1 ? '' : 's'}${done.cueSets ? `, ${done.cueSets} cue set${done.cueSets === 1 ? '' : 's'}` : ''}${done.settings ? `, ${done.settings} setting${done.settings === 1 ? '' : 's'} (profiles, performance, timing, Director, MIDI mappings: reload the page to apply)` : ''}.${done.overlayItemsLost ? ` ${done.overlayItemsLost} overlay item${done.overlayItemsLost === 1 ? '' : 's'} could not be restored because their artwork is not in this library.` : ''}${done.skippedBad.length ? ` Skipped because they failed their check: ${done.skippedBad.join(', ')}.` : ''} Not restored automatically: ${done.notRestored.join('; ')}.`);
  };
  const reconnect = async () => {
    setMessage(''); setFolder('');
    const out = await portable.reconnectFolder(setProgress);
    setProgress(null);
    if ('error' in out) { setMessage(out.error); return; }
    const { result } = out;
    for (const m of result.matched) { const known = c.universal.snapshot.assets.find((a) => a.id === m.assetId); if (known && (known.source.origin !== 'folder' || known.source.path !== m.path)) await c.universal.relink(m.assetId, m.path); }
    setFolder(`${out.summary}${result.missing.length ? ` Missing: ${result.missing.slice(0, 5).join(', ')}${result.missing.length > 5 ? ', …' : ''}.` : ''}${result.unresolved.length ? ' Some need you to choose by hand.' : ''}`);
  };

  return (
    <section className="sc-portable" aria-label="Portable library and backup" data-testid="portable-panel">
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-expanded={open} data-testid="portable-toggle" onClick={toggle}>{open ? 'Hide' : 'Open'} portable library, backup and restore</button>
        <span className="sc-hint">Move your visual library to another computer or a drive without relinking anything by hand.</span>
      </div>
      {open && (
        <div className="sc-portable__body">
          <h3 className="sc-view__sub">Back up</h3>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" disabled={busy} data-testid="backup-config" onClick={() => void plan('configuration')}>Configuration only…</button>
            <button type="button" className="sc-btn sc-btn--small" disabled={busy} data-testid="backup-complete" onClick={() => void plan('complete')}>Complete, with media…</button>
          </div>
          {estimate && (
            <div className="sc-row" data-testid="backup-estimate">
              <span>{estimate.kind === 'configuration' ? 'Presets, media references, FX chains, atmospheres, looks, banks and overlay settings' : `${estimate.files} media file${estimate.files === 1 ? '' : 's'}`} · about {megabytes(estimate.bytes)}{estimate.free !== null ? ` · ${megabytes(estimate.free)} free in this browser (the backup is saved to your downloads folder)` : ''}.</span>
              <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="backup-start" onClick={() => void run(estimate.kind)}>Make the backup</button>
              <button type="button" className="sc-btn sc-btn--small" onClick={() => setEstimate(null)}>Cancel</button>
            </div>
          )}
          {progress && (
            <div className="sc-row" data-testid="portable-progress">
              <progress max={Math.max(1, progress.total)} value={progress.done} aria-label="Progress" />
              <span>{progress.phase} ({progress.done} of {progress.total})</span>
              <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid="portable-cancel" onClick={() => portable.cancel()}>Cancel</button>
            </div>
          )}
          <h3 className="sc-view__sub">Restore or check a backup</h3>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" disabled={busy} data-testid="restore-choose" onClick={() => restoreInput.current?.click()}>Choose a backup to restore…</button>
            <button type="button" className="sc-btn sc-btn--small" disabled={busy} data-testid="verify-choose" onClick={() => verifyInput.current?.click()}>Check a backup’s integrity…</button>
            <input ref={restoreInput} type="file" hidden accept=".scbackup,application/octet-stream" data-testid="restore-input" onChange={(e) => { const f = e.target.files?.[0]; if (f) void check(f, false); e.target.value = ''; }} />
            <input ref={verifyInput} type="file" hidden accept=".scbackup,application/octet-stream" data-testid="verify-input" onChange={(e) => { const f = e.target.files?.[0]; if (f) void check(f, true); e.target.value = ''; }} />
          </div>
          {preview && preview.ok && (
            <div className="sc-portable__preview" data-testid="restore-preview">
              <p><strong>{backupFile?.name}</strong> · {preview.backup.kind} backup from {preview.backup.manifest.device} · {megabytes(preview.preview.mediaBytes)} of media</p>
              <ul>
                <li>Media: {preview.preview.assets.added} to add, {preview.preview.assets.same} already here{preview.preview.assets.withoutMedia ? `, ${preview.preview.assets.withoutMedia} without media in this backup` : ''}</li>
                <li data-testid="restore-masters">Preset media kept in the other browser (masters, added videos, converted pictures): {preview.preview.masters.added} to add, {preview.preview.masters.same} already here</li>
                <li>Cinematic presets: {preview.preview.presets.added} to make, {preview.preview.presets.sameMedia} already here</li>
                <li>Looks {preview.preview.looks.added} ({preview.preview.looks.renamed} will be renamed) · banks {preview.preview.banks.added} ({preview.preview.banks.renamed} renamed) · saved chains {preview.preview.savedChains.added} ({preview.preview.savedChains.renamed} renamed)</li>
              </ul>
              {preview.backup.skipped.length > 0 && <p className="sc-hint--warn">Parts that could not be read: {preview.backup.skipped.slice(0, 3).join('; ')}.</p>}
              <p className="sc-hint">This merges. Nothing in this library is replaced or deleted.</p>
              <div className="sc-row"><button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={busy} data-testid="restore-merge" onClick={() => void restore()}>Merge into this library</button><button type="button" className="sc-btn sc-btn--small" onClick={() => { setPreview(null); setBackupFile(null); }}>Cancel</button></div>
            </div>
          )}
          <h3 className="sc-view__sub">Reconnect a library folder or drive</h3>
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small" disabled={busy} data-testid="reconnect-folder" onClick={() => void reconnect()}>Reconnect from the linked folder</button>
            <span className="sc-hint">Finds each asset by its path, its id, its content and its name, and tells you what is missing, changed or ambiguous.</span>
          </div>
          {folder && <p className="sc-hint" role="status" data-testid="reconnect-result">{folder}</p>}
          <details className="sc-portable__layout"><summary>Suggested folder layout for a portable library</summary>
            <p className="sc-hint">Your existing folders are never moved or renamed. A new drive can use: {LIBRARY_FOLDERS.join(' · ')}.</p>
          </details>
          {message && <p className="sc-hint" role="status" data-testid="portable-message">{message}</p>}
        </div>
      )}
    </section>
  );
}
