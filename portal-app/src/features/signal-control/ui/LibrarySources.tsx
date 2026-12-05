// The videos of one preset: the automatic original, then the operator's variations in their own order.
import { useState } from 'react';
import { DEFAULT_LOOP, MAX_VARIATIONS, variationThumbKey, type LoopMode, type LoopSetting, type Variation } from '../lib/assetLibrary';
import { listCloudVideos, type CloudObject } from '../media/cloudStore';
import type { Pick } from '../engine/assetManager';
import type { Preset } from '../registry/registry';
import { formatClock } from '../lib/sequence';
import { Dialog, PresetArt, pad2, useShow } from './shared';
import { ORIGIN, SOURCE_TEXT, STATE_TEXT, VIDEO_ACCEPT, canReferenceFiles, megabytes, pickVideos } from './libraryShared';
import type { PreviewTarget } from './AssetPreview';
import { confirmAction } from './confirm';
import { MediaSyncControls } from './MediaSyncControls';

function LoopFields({ label, value, onChange }: { label: string; value: LoopSetting; onChange: (next: LoopSetting) => void }) {
  return (
    <span className="sc-var__loop">
      <label>Loop
        <select className="sc-select" aria-label={`Loop for ${label}`} value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as LoopMode })}>
          <option value="default">Preset default</option><option value="crossfade">Own crossfade</option><option value="native">Straight cut</option><option value="once">Play once</option>
        </select>
      </label>
      {value.mode === 'crossfade' && (
        <label>Seconds
          <input className="sc-input" type="number" min={0} max={10} step={0.1} aria-label={`Loop overlap seconds for ${label}`} value={value.overlapSec} onChange={(e) => { if (e.target.value !== '') onChange({ ...value, overlapSec: Number(e.target.value) }); }} />
        </label>
      )}
    </span>
  );
}

function VariationRow({ preset, variation, index, count, onAir, onPreview }: { preset: Preset; variation: Variation; index: number; count: number; onAir: boolean; onPreview: () => void }) {
  const { c, s } = useShow();
  const state = STATE_TEXT[s.library.variationStates[variation.id] ?? 'unchecked'];
  const broken = state.tone === 'error';
  const [label, setLabel] = useState<string | null>(null);
  const [replace, setReplace] = useState<{ picked: Pick; reason: string } | null>(null);
  const thumb = s.library.thumbnails[variationThumbKey(variation.id)];
  const relink = async (picked: Pick | undefined) => {
    if (!picked) return;
    const result = await c.assets.relink(preset.id, variation.id, picked);
    setReplace(result.needsConfirmation ? { picked, reason: result.needsConfirmation } : null);
  };
  const commit = () => { if (label !== null) void c.assets.renameVariation(preset.id, variation.id, label); setLabel(null); };

  return (
    <li className={`sc-var${onAir ? ' is-on-air' : ''}`} data-testid="variation" data-variation={variation.id} data-state={s.library.variationStates[variation.id] ?? 'unchecked'}>
      <div className="sc-var__thumb">{thumb ? <img src={thumb} alt="" loading="lazy" /> : <span />}</div>
      <div className="sc-var__info">
        <div className="sc-var__head">
          <input className="sc-input sc-var__label" aria-label={`Label of variation ${index + 1}`} value={label ?? variation.label} maxLength={60} onChange={(e) => setLabel(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          {onAir && <span className="sc-tag sc-tag--air">in use</span>}
          <span className={`sc-lib__status sc-lib__status--${state.tone}`}>{state.text}</span>
        </div>
        <p className="sc-lib__meta">{variation.source.kind === 'folder' ? variation.source.path : variation.fileName} · {formatClock(variation.durationSec)} · {variation.width}×{variation.height} · {megabytes(variation.bytes)} · {SOURCE_TEXT[variation.source.kind]}{variation.verification === 'verified' ? ' · verified master' : ''}</p>
        <LoopFields label={variation.label} value={variation.loop} onChange={(loop) => void c.assets.setLoop(preset.id, variation.id, loop)} />
        {variation.notes.map((note) => <p key={note} className="sc-hint sc-hint--warn">{note}</p>)}
        {/* Tempo-synchronised playback for this variation: overrides the preset's and the workstation's (kept in this browser, beside the library). */}
        <MediaSyncControls key={s.mediaSyncRevision} scope="variation" level={c.variationSync(preset.id, variation.id)} above={[{ name: 'the workstation', level: s.program.mediaSync }, { name: 'this preset', level: c.presetSync(preset.id) }]} onChange={(next) => c.setVariationSync(preset.id, variation.id, next)} kind="video" testId={`variation-sync-${variation.id}`} view={onAir && s.program.presetId === preset.id ? s.mediaSyncView : null} />
        {replace && (
          <div className="sc-lib__confirm" role="alert">
            <p>{replace.reason}{onAir && s.program.presetId === preset.id ? ' It is on the program now: replacing it crossfades to the new file.' : ''}</p>
            <button type="button" className="sc-btn sc-btn--small sc-btn--warn" onClick={() => { void c.assets.relink(preset.id, variation.id, replace.picked, true); setReplace(null); }}>Replace with this file</button>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => setReplace(null)}>Cancel</button>
          </div>
        )}
      </div>
      <div className="sc-var__actions">
        <button type="button" className="sc-btn sc-btn--small" onClick={onPreview} disabled={broken}>Preview</button>
        {!onAir && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.assets.activate(preset.id, variation.id)} disabled={broken}>Use</button>}
        {canReferenceFiles() && <button type="button" className={`sc-btn sc-btn--small${broken ? ' sc-btn--warn' : ''}`} title="Keeps this variation’s name, place and loop setting" onClick={() => void pickVideos(false).then((p) => relink(p[0]))}>{broken ? 'Relink…' : 'Replace file…'}</button>}
        {(broken || !canReferenceFiles()) && (
          <label className="sc-btn sc-btn--small sc-file" title={canReferenceFiles() ? 'Relinks for this session only' : 'Lasts until this tab closes'}>{canReferenceFiles() ? 'Relink for now' : broken ? 'Relink…' : 'Replace for now'}
            <input type="file" accept={VIDEO_ACCEPT} data-testid="variation-relink-input" onChange={(e) => { const file = e.target.files?.[0]; if (file) void relink({ file }); e.target.value = ''; }} />
          </label>
        )}
        <label className="sc-btn sc-btn--small sc-file" title="Your own picture for this video (JPEG, PNG or WebP under 5 MB)">Thumbnail…
          <input type="file" accept="image/png,image/jpeg,image/webp" data-testid="variation-thumbnail-input" onChange={(e) => { const file = e.target.files?.[0]; if (file) void c.assignThumbnail(variationThumbKey(variation.id), file); e.target.value = ''; }} />
        </label>
        <span className="sc-var__order">
          <button type="button" className="sc-btn sc-btn--small" aria-label={`Move ${variation.label} up`} disabled={index === 0} onClick={() => void c.assets.reorder(preset.id, variation.id, -1)}>↑</button>
          <button type="button" className="sc-btn sc-btn--small" aria-label={`Move ${variation.label} down`} disabled={index === count - 1} onClick={() => void c.assets.reorder(preset.id, variation.id, 1)}>↓</button>
        </span>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction(`Remove “${variation.label}” from ${preset.name}? Your original file is not touched.`, 'Remove').then((ok) => { if (ok) void c.assets.removeVariation(preset.id, variation.id); }); }}>Remove</button>
      </div>
    </li>
  );
}

function CloudDialog({ preset, onClose }: { preset: Preset; onClose: () => void }) {
  const { c } = useShow();
  const [folder, setFolder] = useState(preset.id);
  const [result, setResult] = useState<{ objects: CloudObject[] } | { error: string } | null>(null);
  const list = async () => {
    setResult(null);
    const listed = await listCloudVideos(folder.trim().padStart(3, '0'));
    setResult(listed.ok ? { objects: listed.objects } : { error: listed.error });
  };
  return (
    <Dialog title={`Register cloud video · ${pad2(preset.id)} ${preset.name}`} onClose={onClose}>
      <p>Videos in your private cloud library, and any an administrator has shared with you. Registering adds a reference: nothing is uploaded, and playback uses short-lived signed addresses. Cloud video needs the network; local files are the safe choice for a show.</p>
      <form className="sc-row" onSubmit={(e) => { e.preventDefault(); void list(); }}>
        <label>Cloud folder (preset number) <input className="sc-input" aria-label="Cloud folder preset number" value={folder} maxLength={3} inputMode="numeric" onChange={(e) => setFolder(e.target.value.replace(/\D/g, ''))} /></label>
        <button type="submit" className="sc-btn sc-btn--small">List videos</button>
      </form>
      {result && 'error' in result && <p className="sc-hint sc-hint--warn">{result.error}</p>}
      {result && 'objects' in result && !result.objects.length && <p className="sc-hint">No video in that cloud folder.</p>}
      {result && 'objects' in result && result.objects.length > 0 && (
        <ul className="sc-cloud">
          {result.objects.map((object) => (
            <li key={object.path}><span>{object.own ? 'Yours' : 'Shared or another library'} · {object.path.replace(/^u\/[^/]+\//, '')} · {megabytes(object.bytes)}</span>
              <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.assets.addCloud(preset.id, object).then((ok) => { if (ok) onClose(); })}>Register</button></li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function LibrarySources({ preset, onPreview, originalActions }: { preset: Preset; onPreview: (target: PreviewTarget) => void; originalActions: React.ReactNode }) {
  const { c, s } = useShow();
  const entry = s.library.entries[preset.id];
  const variations = entry?.variations ?? [];
  const original = s.library.originals[preset.id];
  const originalReady = original?.kind === 'ready';
  const originalOnAir = !entry?.activeId;
  const [folderFiles, setFolderFiles] = useState<string[] | null>(null);
  const [cloud, setCloud] = useState(false);
  const full = variations.length >= MAX_VARIATIONS;

  const addPicked = async () => { const picks = await pickVideos(true); if (picks.length) await c.assets.addFiles(preset.id, picks, 'reference'); };
  const addInput = (files: FileList | null, mode: 'copy' | 'session') => { const picks = [...(files ?? [])].map((file) => ({ file })); if (picks.length) void c.assets.addFiles(preset.id, picks, mode); };
  const loadFolder = () => void c.library.folder.videoFiles().then((files) => setFolderFiles(files.map((f) => f.path)));

  return (
    <section className="sc-sources" aria-label={`Videos for ${preset.name}`}>
      <h4>Videos for this preset</h4>
      <ul className="sc-vars">
        <li className={`sc-var sc-var--original${originalOnAir && originalReady ? ' is-on-air' : ''}`} data-testid="original-source">
          <div className="sc-var__thumb"><PresetArt presetId={preset.id} /></div>
          <div className="sc-var__info">
            <div className="sc-var__head"><strong>{preset.masterLabel ? `Variation 001 · ${preset.masterLabel}` : 'Original (automatic)'}</strong>{originalOnAir && originalReady && <span className="sc-tag sc-tag--air">in use</span>}</div>
            <p className="sc-lib__meta">{original?.kind === 'ready' ? `${original.path ?? original.fileName ?? 'cloud video'} · ${formatClock(original.durationSec)} · ${original.width}×${original.height} · ${ORIGIN[original.origin]}` : 'None yet: linked folder, a chosen file, a browser copy or the preset’s cloud video.'}</p>
            {originalReady && <LoopFields label="the original" value={entry?.loop ?? DEFAULT_LOOP} onChange={(loop) => void c.assets.setLoop(preset.id, null, loop)} />}
          </div>
          <div className="sc-var__actions">
            {originalReady && <button type="button" className="sc-btn sc-btn--small" onClick={() => onPreview({ presetId: preset.id, variationId: null })}>Preview</button>}
            {!originalOnAir && originalReady && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.assets.activate(preset.id, null)}>Use</button>}
            {originalActions}
          </div>
        </li>
        {variations.map((variation, index) => (
          <VariationRow key={variation.id} preset={preset} variation={variation} index={index} count={variations.length} onAir={entry?.activeId === variation.id} onPreview={() => onPreview({ presetId: preset.id, variationId: variation.id })} />
        ))}
      </ul>
      <div className="sc-row sc-sources__add">
        <span className="sc-hint">Add variations ({variations.length}/{MAX_VARIATIONS}):</span>
        {canReferenceFiles() && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={full} data-testid={`add-videos-${preset.id}`} title="Played from the original files; nothing is copied or uploaded" onClick={() => void addPicked()}>Add videos (kept in place)</button>}
        <label className="sc-btn sc-btn--small sc-file" title="Stores a second copy inside this browser">Add as browser copies
          <input type="file" multiple accept={VIDEO_ACCEPT} disabled={full} data-testid={`add-copy-${preset.id}`} onChange={(e) => { addInput(e.target.files, 'copy'); e.target.value = ''; }} />
        </label>
        <label className="sc-btn sc-btn--small sc-file" title="Plays the files where they are until the tab closes">Add for this session
          <input type="file" multiple accept={VIDEO_ACCEPT} disabled={full} data-testid={`add-session-${preset.id}`} onChange={(e) => { addInput(e.target.files, 'session'); e.target.value = ''; }} />
        </label>
        {s.library.folder.kind === 'ready' && (
          <select className="sc-select" aria-label={`Add a video from the linked folder to ${preset.name}`} value="" disabled={full} onFocus={loadFolder} onPointerDown={loadFolder}
            onChange={(e) => { if (e.target.value) void c.assets.addFromFolder(preset.id, e.target.value); }}>
            <option value="">From linked folder…</option>
            {folderFiles?.map((path) => <option key={path} value={path}>{path}</option>)}
          </select>
        )}
        <button type="button" className="sc-btn sc-btn--small" disabled={full} onClick={() => setCloud(true)}>Register cloud video…</button>
      </div>
      {cloud && <CloudDialog preset={preset} onClose={() => setCloud(false)} />}
    </section>
  );
}
