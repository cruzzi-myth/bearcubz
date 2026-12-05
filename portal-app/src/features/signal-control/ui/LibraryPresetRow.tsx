// One preset in the Library: a compact line, and everything about it when opened.
import { memo, useState } from 'react';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { officialName, type Preset } from '../registry/registry';
import { CLOUD_OBJECT_LIMIT_BYTES, uploadCloudAsset } from '../media/cloudStore';
import { inspectVideo } from '../media/probe';
import { MAX_NAME } from '../lib/assetLibrary';
import { formatClock } from '../lib/sequence';
import { PresetArt, pad2, useController, useShow, useShowSelector } from './shared';
import { VIDEO_ACCEPT, describe } from './libraryShared';
import { LibrarySources } from './LibrarySources';
import { MediaSyncControls } from './MediaSyncControls';
import type { PreviewTarget } from './AssetPreview';
import { confirmAction } from './confirm';
import { MAX_CATEGORY } from '../lib/assetLibrary';
import { categoriesOf } from '../lib/presetFilter';

const PARTS = [['fx', 'effect chain and audio links'], ['overlays', 'overlays'], ['palette', 'colour palette'], ['intensity', 'default intensity'], ['branding', 'branding']] as const;

function PresetDetail({ preset, onPreview }: { preset: Preset; onPreview: (target: PreviewTarget) => void }) {
  const { c, s } = useShow();
  const { isAdmin } = usePortalAuth();
  const original = s.library.originals[preset.id];
  const [replacement, setReplacement] = useState<{ file: File; reason: string; copy: boolean } | null>(null);
  const [cloudNote, setCloudNote] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const local = original?.kind === 'ready' && (original.origin === 'local' || original.origin === 'session');
  const profile = c.profileFor(preset.id);
  const transition = profile?.transition;
  const owned = [profile?.reactive && 'reactive settings', ...PARTS.map(([part, label]) => profile?.[part] !== undefined && label)].filter(Boolean);
  const official = officialName(preset.id);

  const choose = async (file: File | undefined, copy: boolean) => {
    if (!file) return;
    setReplacement(null);
    const result = copy ? await c.importMedia(preset.id, file) : await c.playFromFile(preset.id, file);
    if (!result.ok && 'needsConfirmation' in result && result.needsConfirmation) setReplacement({ file, reason: result.error, copy });
  };
  const upload = async (file: File | undefined, kind: 'video' | 'thumbnail') => {
    if (!file) return;
    setCloudNote('Checking…');
    let meta = {};
    if (kind === 'video' && file.size <= CLOUD_OBJECT_LIMIT_BYTES) {
      try { meta = await inspectVideo(file); } catch (error) { setCloudNote(error instanceof Error ? error.message : 'Unreadable video.'); return; }
    }
    const result = await uploadCloudAsset(preset.id, file, kind, meta);
    setCloudNote(result.ok ? `Uploaded to private storage as version ${result.version}.` : result.error);
    if (result.ok) await c.refreshLibrary();
  };
  const rename = () => { if (name !== null && name.trim() !== preset.name) void c.assets.rename(preset.id, name); setName(null); };

  return (
    <div className="sc-lib__detail">
      <div className="sc-row">
        <label className="sc-lib__rename">Name
          <input className="sc-input" aria-label={`Name of preset ${preset.id}`} data-testid={`rename-${preset.id}`} value={name ?? preset.name} maxLength={MAX_NAME} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <label className="sc-lib__rename">Category
          <input className="sc-input" aria-label={`Category of preset ${preset.id}`} data-testid={`category-${preset.id}`} key={preset.category} defaultValue={preset.category} maxLength={MAX_CATEGORY} list="sc-categories-all" onBlur={(e) => { if (e.target.value.trim() !== preset.category) void c.assets.setCategory(preset.id, e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <datalist id="sc-categories-all">{categoriesOf(s.presets).map((value) => <option key={value} value={value} />)}</datalist>
        {preset.custom && ([[-1, 'Move up'], [1, 'Move down']] as const).map(([delta, label]) => {
          const added = s.presets.filter((p) => p.custom);
          const at = added.findIndex((p) => p.id === preset.id);
          return <button key={delta} type="button" className="sc-btn sc-btn--small" data-testid={`move-${delta < 0 ? 'up' : 'down'}-${preset.id}`} disabled={at + delta < 0 || at + delta >= added.length} onClick={() => void c.assets.move(preset.id, delta)}>{label}</button>;
        })}
        {official && official !== preset.name && <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.assets.rename(preset.id, official)}>Restore official name</button>}
        <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.assets.duplicate(preset.id)}>Duplicate preset</button>
        {preset.custom && (
          <button type="button" className="sc-btn sc-btn--small" onClick={() => {
            const cues = s.set.cues.filter((cue) => cue.presetId === preset.id).length;
            void confirmAction(`Delete the added preset ${preset.name} from this machine?${cues ? ` ${cues} cue(s) in the open set use it.` : ''} Your video files are not touched.`, 'Delete preset').then((ok) => { if (ok) void c.assets.delete(preset.id); });
          }}>Delete preset</button>
        )}
      </div>

      {/* Tempo-synchronised playback for this preset (revision is read so the controls redraw when it changes). */}
      <MediaSyncControls key={s.mediaSyncRevision} scope="preset" level={c.presetSync(preset.id)} above={[{ name: 'the workstation', level: s.program.mediaSync }]} onChange={(next) => c.setPresetSync(preset.id, next)} kind="video" testId={`preset-sync-${preset.id}`} view={s.program.presetId === preset.id ? s.mediaSyncView : null} />

      <LibrarySources preset={preset} onPreview={onPreview} originalActions={(
        <>
          <label className="sc-btn sc-btn--small sc-file" title="Plays the file where it is; you choose it again after closing the tab">Play from file
            <input type="file" accept={VIDEO_ACCEPT} data-testid={`play-file-${preset.id}`} onChange={(e) => { void choose(e.target.files?.[0], false); e.target.value = ''; }} />
          </label>
          <label className="sc-btn sc-btn--small sc-file" title="Makes a second copy inside this browser; survives restarts without prompts">Copy into browser
            <input type="file" accept={VIDEO_ACCEPT} data-testid={`import-${preset.id}`} onChange={(e) => { void choose(e.target.files?.[0], true); e.target.value = ''; }} />
          </label>
          {local && <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction(`Remove the local copy of ${preset.name}? Your original file is not touched.`, 'Remove copy').then((ok) => { if (ok) void c.removeLocalMedia(preset.id); }); }}>Remove local copy</button>}
          {isAdmin && !preset.custom && (
            <label className="sc-btn sc-btn--small sc-file" title={`Administrators only. Files up to ${CLOUD_OBJECT_LIMIT_BYTES / 1e6} MB.`}>Upload to private cloud
              <input type="file" accept="video/mp4,video/webm,image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0]; void upload(f, f?.type.startsWith('image/') ? 'thumbnail' : 'video'); e.target.value = ''; }} />
            </label>
          )}
        </>
      )} />
      {original?.kind === 'ready' && original.notes.map((note) => <p key={note} className="sc-hint sc-hint--warn">{note}</p>)}
      {replacement && (
        <div className="sc-lib__confirm" role="alert">
          <p>{replacement.reason}</p>
          <button type="button" className="sc-btn sc-btn--small sc-btn--warn" onClick={() => { void (replacement.copy ? c.importMedia(preset.id, replacement.file, true) : c.playFromFile(preset.id, replacement.file, true)); setReplacement(null); }}>Use it anyway as a replacement</button>
          <button type="button" className="sc-btn sc-btn--small" onClick={() => setReplacement(null)}>Cancel</button>
        </div>
      )}
      {preset.video?.source && original?.kind !== 'ready' && <p className="sc-hint">Its master is <code>{preset.video.source.fileName}</code> ({(preset.video.source.bytes / 1e6).toFixed(0)} MB). It plays directly; no conversion is needed.</p>}
      {cloudNote && <p className="sc-hint" role="status">{cloudNote}</p>}

      <div className="sc-row">
        <label className="sc-btn sc-btn--small sc-file">Set thumbnail
          <input type="file" accept="image/png,image/jpeg,image/webp" data-testid={`thumbnail-${preset.id}`} onChange={(e) => { const f = e.target.files?.[0]; if (f) void c.assignThumbnail(preset.id, f); e.target.value = ''; }} />
        </label>
        {s.library.thumbnails[preset.id] && <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.resetThumbnail(preset.id)}>Default thumbnail</button>}
        <p className="sc-lib__palette" aria-label="Colour palette">{preset.palette.map((colour) => <span key={colour} style={{ background: colour }} title={colour} />)}</p>
        <span className="sc-lib__meta">{preset.video ? `Master on record: ${formatClock(preset.video.durationSec)} · ${preset.video.width}×${preset.video.height} · ${preset.video.frameRate} fps · ` : ''}energy {preset.energy}{preset.mood ? ` · ${preset.mood}` : ''}</span>
      </div>

      <div className="sc-lib__settings">
        <label>Transition into this preset
          <select className="sc-select" aria-label={`Transition into ${preset.name}`} value={transition?.type ?? 'global'}
            onChange={(e) => c.setPresetTransition(preset.id, e.target.value === 'global' ? null : { type: e.target.value as 'crossfade', durationSec: transition?.durationSec ?? s.crossfadeSec })}>
            <option value="global">Global crossfade</option><option value="crossfade">Own crossfade</option><option value="cut">Cut</option><option value="dip">Fade through background</option>
          </select>
        </label>
        {transition && transition.type !== 'cut' && (
          <label>Seconds
            <input className="sc-input" type="number" min={0} max={20} step={0.5} aria-label={`Transition seconds for ${preset.name}`} value={transition.durationSec}
              onChange={(e) => { if (e.target.value !== '') c.setPresetTransition(preset.id, { type: transition.type, durationSec: Number(e.target.value) }); }} />
          </label>
        )}
      </div>
      <details className="sc-lib__look">
        <summary>This preset’s own look{owned.length ? `: ${owned.join(', ')}` : ' (uses the global look)'}</summary>
        <div className="sc-lib__settings">
          <label className="sc-lib__own"><input type="checkbox" className="sc-switch" aria-label={`${preset.name} uses its own reactive settings`} checked={Boolean(profile?.reactive)} onChange={(e) => c.setPresetOwnReactive(preset.id, e.target.checked)} /> Own reactive settings</label>
          {PARTS.map(([part, label]) => (
            <label key={part} className="sc-lib__own"><input type="checkbox" className="sc-switch" aria-label={`${preset.name} uses its own ${label}`} checked={profile?.[part] !== undefined} onChange={(e) => c.setPresetOwn(preset.id, part, e.target.checked)} /> Own {label}</label>
          ))}
        </div>
        {profile?.palette && (
          <p className="sc-lib__settings">Palette
            {profile.palette.map((colour, i) => <input key={i} type="color" value={colour} aria-label={`${preset.name} palette colour ${i + 1}`} onChange={(e) => c.updatePresetLook(preset.id, { palette: profile.palette!.map((x, j) => (j === i ? e.target.value : x)) })} />)}
          </p>
        )}
        {profile?.intensity !== undefined && (
          <label className="sc-lib__settings">Default intensity {Math.round(profile.intensity * 100)}%
            <input type="range" min={0} max={1} step={0.01} value={profile.intensity} aria-label={`${preset.name} default intensity`} onChange={(e) => c.updatePresetLook(preset.id, { intensity: Number(e.target.value) })} />
          </label>
        )}
        <p className="sc-hint">Each switch starts from what the preset shows now. While this preset is live, edit its chain and overlays on the Engine tab and its branding on layer L5. Stored in this browser, never in the video file.</p>
      </details>
    </div>
  );
}

type RowProps = { preset: Preset; open: boolean; onToggle: (id: string) => void; onPreview: (target: PreviewTarget) => void };

export const LibraryPresetRow = memo(function LibraryPresetRow({ preset, open, onToggle, onPreview }: RowProps) {
  // The closed row watches only what it shows: with a large library, playhead updates must not redraw every row.
  const c = useController();
  const availability = useShowSelector((s) => s.library.availability[preset.id]);
  const count = useShowSelector((s) => s.library.entries[preset.id]?.variations.length ?? 0);
  const progress = useShowSelector((s) => (s.importProgress?.presetId === preset.id ? s.importProgress.fraction : null));
  const status = describe(preset, availability);
  const cued = useShowSelector((s) => s.upNext?.target.source === 'operator' && s.upNext.target.presetId === preset.id);
  return (
    <li className={`sc-lib__row${open ? ' is-open' : ''}`} data-testid={`library-${preset.id}`} data-open={open ? 'yes' : 'no'}>
      <div className="sc-lib__top">
        <div className="sc-lib__thumb"><PresetArt presetId={preset.id} /></div>
        <div className="sc-lib__info">
          <h3>{pad2(preset.id)} — {preset.name}{preset.custom && <span className="sc-tag">added here</span>}</h3>
          <p className={`sc-lib__status sc-lib__status--${status.tone}`} data-testid={`library-status-${preset.id}`}>{status.text}</p>
          <p className="sc-lib__meta">
            {availability?.kind === 'ready' ? `${formatClock(availability.durationSec)} · ${availability.width}×${availability.height}` : preset.video ? `Master: ${formatClock(preset.video.durationSec)} · ${preset.video.width}×${preset.video.height}` : 'Length and resolution unknown'}
            {availability?.kind === 'ready' && availability.path ? ` · ${availability.path}` : availability?.kind === 'ready' && availability.fileName ? ` · ${availability.fileName}` : ''}
            {count ? ` · ${count} variation${count === 1 ? '' : 's'}` : ''}
          </p>
          {progress !== null && <progress value={progress} max={1} aria-label="Copying video">{Math.round(progress * 100)}%</progress>}
        </div>
        <div className="sc-lib__actions">
          <button type="button" className="sc-btn sc-btn--small" aria-expanded={open} aria-label={`${open ? 'Close' : 'Manage'} ${preset.name}`} onClick={() => onToggle(preset.id)}>{open ? 'Close' : 'Manage'}</button>
          {availability?.kind === 'ready' && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => c.selectPreset(preset.id)}>Send to program</button>}
          {availability?.kind === 'ready' && <button type="button" className="sc-btn sc-btn--small" aria-pressed={cued} onClick={() => c.cueNext(preset.id)}>{cued ? 'Cued next ✓' : 'Cue next'}</button>}
        </div>
      </div>
      {open && <PresetDetail preset={preset} onPreview={onPreview} />}
    </li>
  );
});
