// The overlay asset library: import, preview, organize, vary, replace, relink and remove artwork. Everything here is
// ordinary operator work; none of it needs a code change.
import { useEffect, useMemo, useRef, useState } from 'react';
import { SUGGESTED_CATEGORIES, type AssetVariation, type OverlayAsset } from '../lib/overlayAssets';
import { newOverlay, type OverlayItem } from '../lib/graphics';
import { ARTWORK_STATE_LABEL } from '../media/overlayMedia';
import type { CloudObject } from '../media/cloudStore';
import { Dialog, Icon, useShow } from './shared';
import { confirmAction } from './confirm';
import { PlacementMenu } from './PlacementMenu';

export const ARTWORK_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/apng,image/svg+xml,video/webm,video/mp4,video/quicktime,.png,.apng,.jpg,.jpeg,.webp,.gif,.svg,.webm,.mp4,.mov';
const KIND = { image: 'Picture', animation: 'Animation', video: 'Video' } as const;
const SOURCE = { copy: 'copy kept in this browser', folder: 'in the show folder', cloud: 'private cloud', legacy: 'kept in this browser' } as const;
const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);
const facts = (v: AssetVariation) => `${KIND[v.kind]} · ${v.width && v.height ? `${v.width}×${v.height} · ` : ''}${v.durationSec ? `${v.durationSec.toFixed(1)} s · ` : ''}${v.frames > 1 ? `${v.frames} frames · ` : ''}${size(v.bytes)}`;

export function Thumb({ url, label }: { url: string | undefined; label: string }) {
  return <span className="sc-ovthumb">{url ? <img src={url} alt="" /> : <span aria-hidden="true">{label.slice(0, 2).toUpperCase()}</span>}</span>;
}

function FilePicker({ children, multiple, testId, onFiles, className = 'sc-btn sc-btn--small' }: { children: React.ReactNode; multiple?: boolean; testId?: string; onFiles: (files: File[]) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => ref.current?.click()}>{children}</button>
      <input ref={ref} type="file" hidden multiple={multiple} data-testid={testId} accept={ARTWORK_ACCEPT} onChange={(e) => { const files = [...(e.target.files ?? [])]; if (files.length) onFiles(files); e.target.value = ''; }} />
    </>
  );
}

/** A name or category that saves when you leave the field or press Enter. */
function Editable({ label, value, onSave, list }: { label: string; value: string; onSave: (v: string) => void; list?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <input className="sc-input" aria-label={label} list={list} value={draft} maxLength={60} onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (draft.trim() && draft !== value) onSave(draft); else setDraft(value); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

function FolderDialog({ onClose, title, multiple, onPick }: { onClose: () => void; title: string; multiple: boolean; onPick: (paths: string[]) => void }) {
  const { c } = useShow();
  const [files, setFiles] = useState<{ path: string; size: number }[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => { void c.studio.folderFiles().then(setFiles); }, [c]);
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="sc-hint">These files stay in your show folder. Nothing is copied, changed or uploaded.</p>
      {files === null && <p role="status">Reading the show folder…</p>}
      {files?.length === 0 && <p className="sc-hint sc-hint--warn" data-testid="folder-empty">No artwork was found. Link or reconnect your show folder on the Library tab.</p>}
      <ul className="sc-ovpick">
        {files?.map((f) => (
          <li key={f.path}>
            <label><input type={multiple ? 'checkbox' : 'radio'} name="folder-file" checked={chosen.includes(f.path)} onChange={(e) => setChosen(multiple ? (e.target.checked ? [...chosen, f.path] : chosen.filter((p) => p !== f.path)) : [f.path])} /> {f.path}</label>
            <small>{size(f.size)}</small>
          </li>
        ))}
      </ul>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" disabled={!chosen.length} data-testid="folder-pick" onClick={() => { onClose(); onPick(chosen); }}>{multiple ? `Add ${chosen.length || ''}` : 'Use this file'}</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  );
}

function CloudDialog({ onClose }: { onClose: () => void }) {
  const { c, s } = useShow();
  const [presetId, setPresetId] = useState(s.focusedId);
  const [found, setFound] = useState<CloudObject[] | null>(null);
  const [problem, setProblem] = useState('');
  return (
    <Dialog title="Add from private cloud" onClose={onClose}>
      <p className="sc-hint">Lists pictures and videos already in the private performance bucket. Your sign-in decides what you can see; no public address is made. Offline, cloud artwork does not show: use a copy or the show folder for shows without a network.</p>
      <div className="sc-row">
        <label className="sc-field"><span>Cloud folder (preset number)</span><input className="sc-input" aria-label="Cloud preset folder" value={presetId} maxLength={3} onChange={(e) => setPresetId(e.target.value)} /></label>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => { setProblem(''); setFound(null); void c.studio.cloudObjects(presetId).then((r) => { if (r.ok) setFound(r.objects); else setProblem(r.error); }); }}>List</button>
      </div>
      {problem && <p className="sc-hint sc-hint--warn">{problem}</p>}
      {found?.length === 0 && <p className="sc-hint">Nothing usable is in that folder.</p>}
      <ul className="sc-ovpick">
        {found?.map((o) => <li key={o.path}><span>{o.path} <small>{size(o.bytes)}</small></span><button type="button" className="sc-btn sc-btn--small" onClick={() => { onClose(); void c.studio.addFromCloud(o.path); }}>Add</button></li>)}
      </ul>
    </Dialog>
  );
}

function VariationRow({ asset, variation, index }: { asset: OverlayAsset; variation: AssetVariation; index: number }) {
  const { c, s } = useShow();
  const [folder, setFolder] = useState(false);
  const problem = s.overlayLibrary.problems[variation.id];
  const chosen = asset.activeId === variation.id;
  const label = (what: string) => `${asset.name} ${variation.label} ${what}`;
  return (
    <li className={`sc-ovvar${chosen ? ' is-chosen' : ''}`} data-testid={`variation-${variation.id}`} data-state={problem?.state ?? 'ok'}>
      <Thumb url={s.overlayLibrary.thumbs[variation.id]} label={variation.label} />
      <div className="sc-ovvar__info">
        <Editable label={label('name')} value={variation.label} onSave={(v) => void c.studio.renameVariation(asset.id, variation.id, v)} />
        <small>{facts(variation)} · {SOURCE[variation.source.kind]}{variation.source.kind === 'folder' ? `: ${variation.source.path}` : ''}</small>
        {problem && <small className="sc-hint--warn" role="alert">{ARTWORK_STATE_LABEL[problem.state]}. {problem.error}</small>}
      </div>
      <div className="sc-ovvar__actions">
        {chosen ? <span className="sc-ovflag">Library choice</span> : <button type="button" className="sc-btn sc-btn--small" aria-label={label('use')} onClick={() => void c.studio.activate(asset.id, variation.id)}>Use</button>}
        <FilePicker testId={`replace-${variation.id}`} onFiles={([file]) => void c.studio.replace(asset.id, variation.id, { file })}>{problem ? 'Relink: choose file…' : 'Replace file…'}</FilePicker>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('relink from show folder')} onClick={() => setFolder(true)}>From show folder…</button>
        <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === 0} aria-label={label('move up')} onClick={() => void c.studio.moveVariation(asset.id, variation.id, -1)}><Icon name="up" size={12} /></button>
        <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === asset.variations.length - 1} aria-label={label('move down')} onClick={() => void c.studio.moveVariation(asset.id, variation.id, 1)}><Icon name="down" size={12} /></button>
        <button type="button" className="sc-btn sc-btn--icon sc-fx__order" aria-label={label('remove variation')} disabled={asset.variations.length === 1} onClick={() => { void confirmAction(`Remove the variation “${variation.label}”? Overlays that name it will show the library choice instead. Your original file is not touched.`, 'Remove').then((ok) => { if (ok) void c.studio.removeVariation(asset.id, variation.id); }); }}><Icon name="close" size={12} /></button>
      </div>
      {folder && <FolderDialog title={`Relink “${variation.label}”`} multiple={false} onClose={() => setFolder(false)} onPick={([path]) => void c.studio.replace(asset.id, variation.id, { folderPath: path })} />}
    </li>
  );
}

function AssetCard({ asset, shown, open, onToggle, onTry }: { asset: OverlayAsset; shown: string[]; open: boolean; onToggle: () => void; onTry: (items: OverlayItem[]) => void }) {
  const { c, s } = useShow();
  const active = asset.variations.find((v) => v.id === asset.activeId) ?? asset.variations[0];
  const broken = asset.variations.some((v) => s.overlayLibrary.problems[v.id]);
  const at = shown.indexOf(asset.id);
  const draft = () => newOverlay(active.kind === 'video' ? 'video' : 'image', `ov-${crypto.randomUUID().slice(0, 12)}`, { assetId: asset.id, name: asset.name, blend: 'normal', opacity: 1 });
  return (
    <li className={`sc-ovcard${open ? ' is-open' : ''}`} data-testid={`asset-${asset.id}`} data-name={asset.name}>
      <button type="button" className="sc-ovcard__face" aria-expanded={open} aria-label={`Manage ${asset.name}`} onClick={onToggle}>
        <Thumb url={s.overlayLibrary.thumbs[active.id]} label={asset.name} />
        <span className="sc-ovcard__name">{asset.name}</span>
        <small>{asset.category} · {KIND[active.kind]}{asset.variations.length > 1 ? ` · ${asset.variations.length} variations` : ''}{broken && <span className="sc-hint--warn"> · needs attention</span>}</small>
      </button>
      <div className="sc-ovcard__quick">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" aria-label={`Place ${asset.name} on the picture`} onClick={() => { c.placeAsset(asset.id); }}>Place</button>
        <button type="button" className="sc-btn sc-btn--small" aria-label={`Preview ${asset.name} off air`} onClick={() => onTry([draft()])}>Preview</button>
      </div>
      <PlacementMenu fingerprint={active.fingerprint} name={asset.name} testId={`asset-place-${asset.id}`} />
      {open && (
        <div className="sc-ovcard__detail">
          <label className="sc-fx__field"><span>Name</span><Editable label={`${asset.name} asset name`} value={asset.name} onSave={(v) => void c.studio.rename(asset.id, v)} /></label>
          <label className="sc-fx__field"><span>Category</span><Editable label={`${asset.name} category`} list="sc-ov-categories" value={asset.category} onSave={(v) => void c.studio.setCategory(asset.id, v)} /></label>
          <ul className="sc-ovvars">{asset.variations.map((v, i) => <VariationRow key={v.id} asset={asset} variation={v} index={i} />)}</ul>
          <div className="sc-row">
            <FilePicker testId={`add-variation-${asset.id}`} onFiles={(files) => void (async () => { for (const file of files) await c.studio.addVariation(asset.id, file); })()} multiple>Add variation…</FilePicker>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.studio.duplicate(asset.id)}>Duplicate</button>
            <button type="button" className="sc-btn sc-btn--small" disabled={at <= 0} aria-label={`${asset.name} move earlier`} onClick={() => void c.studio.move(asset.id, -1, shown)}>Move earlier</button>
            <button type="button" className="sc-btn sc-btn--small" disabled={at < 0 || at === shown.length - 1} aria-label={`${asset.name} move later`} onClick={() => void c.studio.move(asset.id, 1, shown)}>Move later</button>
            <button type="button" className="sc-btn sc-btn--small" aria-label={`Delete ${asset.name}`} onClick={() => { void confirmAction(`Delete “${asset.name}” from the overlay library, and every overlay that shows it (on air, in presets and in saved configurations)? Your original files are not touched.`, 'Delete').then((ok) => { if (ok) void c.studio.remove(asset.id); }); }}>Delete</button>
          </div>
        </div>
      )}
    </li>
  );
}

export function OverlayAssets({ onTry }: { onTry: (items: OverlayItem[]) => void }) {
  const { c, s } = useShow();
  const library = s.overlayLibrary;
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'folder' | 'cloud' | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const categories = useMemo(() => [...new Set([...SUGGESTED_CATEGORIES, ...library.assets.map((a) => a.category)])], [library.assets]);
  const shown = library.assets.filter((a) => (!category || a.category === category) && (!query || `${a.name} ${a.variations.map((v) => `${v.label} ${v.fileName}`).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase())));
  const ids = shown.map((a) => a.id);
  return (
    <div className="sc-fx" data-testid="overlay-assets">
      <datalist id="sc-ov-categories">{categories.map((x) => <option key={x} value={x} />)}</datalist>
      <div className="sc-row">
        <FilePicker multiple testId="overlay-lib-import" className="sc-btn sc-btn--small sc-btn--accent" onFiles={(files) => void c.studio.importFiles(files, category || 'Other')}>Import artwork…</FilePicker>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => setDialog('folder')} data-testid="overlay-from-folder">Add from show folder…</button>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => setDialog('cloud')}>Add from private cloud…</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-check" onClick={() => void c.studio.check((done, total) => setProgress(done < total ? `Checking ${done + 1}/${total}…` : null)).then((n) => c.notify(n ? `${n} overlay file(s) need attention: they are marked in the library.` : 'Every overlay file can be read and matches what was added.', n ? 'warn' : 'info'))}>Check files</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-relink-all" onClick={() => void c.studio.relinkFromFolder()}>Relink missing from show folder</button>
      </div>
      <p className="sc-hint">Transparent PNG, validated SVG, animated GIF, PNG or WebP, and WebM video (VP8/VP9 keeps transparency; MP4 and MOV have none in Chrome). Imported files are kept as copies in this browser and work offline. SVG with scripts, outside links or self-copying that could stall the show is refused.</p>
      {(library.busy || progress) && <p className="sc-hint" role="status" data-testid="overlay-busy">{library.busy ?? progress}</p>}
      {library.error && <p className="sc-hint sc-hint--warn" role="alert">{library.error}</p>}
      <div className="sc-row">
        <select className="sc-select" aria-label="Overlay category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">All categories</option>{categories.map((x) => <option key={x}>{x}</option>)}</select>
        <input className="sc-input sc-lib__search" type="search" placeholder="Search overlay artwork" aria-label="Search overlay artwork" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="sc-hint" data-testid="overlay-asset-count">{shown.length === library.assets.length ? `${library.assets.length} assets` : `${shown.length} of ${library.assets.length} assets`}</span>
      </div>
      {library.loaded && library.assets.length === 0 && <p className="sc-hint">No artwork yet. Import a logo or a graphic, or start with a generator.</p>}
      <ul className="sc-ovgrid">{shown.map((a) => <AssetCard key={a.id} asset={a} shown={ids} open={open === a.id} onToggle={() => setOpen(open === a.id ? null : a.id)} onTry={onTry} />)}</ul>
      {dialog === 'folder' && <FolderDialog title="Add from show folder" multiple onClose={() => setDialog(null)} onPick={(paths) => void c.studio.addFromFolder(paths, category || 'Other')} />}
      {dialog === 'cloud' && <CloudDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
