// Saved overlay configurations: reuse them, give them quick keys, assign them to presets, and move them between
// machines as bundle files.
import { useRef, useState } from 'react';
import { QUICK_SLOTS } from '../lib/overlayResolve';
import type { OverlayConfig, ParsedBundle } from '../lib/overlayAssets';
import type { OverlayItem } from '../lib/graphics';
import type { BundlePreview } from '../engine/overlayStudio';
import { Dialog, Icon, pad2, useShow } from './shared';
import { confirmAction } from './confirm';

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e6 ? 2 : 1)} MB`;

function save(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function ConfigRow({ config, onEdit, onExport }: { config: OverlayConfig; onEdit: () => void; onExport: () => void }) {
  const { c, s } = useShow();
  const [name, setName] = useState<string | null>(null);
  const [preset, setPreset] = useState('');
  const active = s.quickActive.includes(config.id);
  const label = (what: string) => `${config.name} ${what}`;
  const assigned = s.presets.filter((p) => s.profiles[p.id]?.overlays && s.profiles[p.id]?.overlaySet === config.name);
  return (
    <li className={`sc-ovconfig${active ? ' is-on' : ''}`} data-testid={`config-${config.id}`} data-name={config.name}>
      <div className="sc-ovconfig__head">
        <input className="sc-input" aria-label={label('configuration name')} value={name ?? config.name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name?.trim() && name !== config.name) void c.studio.updateConfig(config.id, { name }); setName(null); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <small>{config.items.length} overlay{config.items.length === 1 ? '' : 's'}: {config.items.map((o) => o.name).join(', ').slice(0, 90)}{assigned.length ? ` · assigned to ${assigned.map((p) => p.shortName).join(', ')}` : ''}</small>
      </div>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--toggle" aria-pressed={active} aria-label={label('quick overlay')} onClick={() => c.toggleQuick(config.id)}>{active ? 'On above the look' : 'Switch on'}</button>
        <label className="sc-field"><span>Key</span>
          <select className="sc-select" aria-label={label('quick key')} value={config.quickSlot ?? ''} onChange={(e) => void c.studio.setQuickSlot(config.id, e.target.value ? Number(e.target.value) : null)}>
            <option value="">none</option>{Array.from({ length: QUICK_SLOTS }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
          </select>
        </label>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('replace the look on air')} onClick={() => { c.applyOverlays(config.items, 'replace'); c.notify(`“${config.name}” replaced the overlays on the picture.`); }}>Replace on air</button>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('add to the look on air')} onClick={() => c.applyOverlays(config.items, 'add')}>Add on air</button>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('edit off air')} onClick={onEdit}>Edit off air</button>
      </div>
      <div className="sc-row">
        <select className="sc-select" aria-label={label('preset to assign to')} value={preset} onChange={(e) => setPreset(e.target.value)}>
          <option value="">Assign to preset…</option>{s.presets.map((p) => <option key={p.id} value={p.id}>{pad2(p.id)} {p.shortName}</option>)}
        </select>
        <button type="button" className="sc-btn sc-btn--small" disabled={!preset} aria-label={label('assign')} onClick={() => {
          const target = c.preset(preset);
          const apply = () => { c.setPresetOverlays(preset, config.items, config.name); setPreset(''); c.notify(`${target?.name}: now uses its own copy of “${config.name}”.`); };
          if (!s.profiles[preset]?.overlays) apply(); else void confirmAction(`${target?.name} already has its own overlays. Replace them with a copy of “${config.name}”?`, 'Replace').then((ok) => { if (ok) apply(); });
        }}>Assign</button>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('duplicate')} onClick={() => void c.studio.duplicateConfig(config.id)}>Duplicate</button>
        <button type="button" className="sc-btn sc-btn--small" aria-label={label('export')} onClick={onExport}>Export</button>
        <button type="button" className="sc-btn sc-btn--icon sc-fx__order" aria-label={label('delete')} onClick={() => { void confirmAction(`Delete the configuration “${config.name}”? Presets keep the copies assigned to them.`, 'Delete').then((ok) => { if (ok) void c.studio.deleteConfig(config.id); }); }}><Icon name="close" size={12} /></button>
      </div>
    </li>
  );
}

type Pending = { file: Blob; bundle: ParsedBundle; preview: BundlePreview };

export function OverlayLooks({ onEdit }: { onEdit: (items: OverlayItem[], configId: string | null) => void }) {
  const { c, s } = useShow();
  const { configs, busy } = s.overlayLibrary;
  const [name, setName] = useState('');
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeAssignments, setIncludeAssignments] = useState(true);
  const [pending, setPending] = useState<Pending | null>(null);
  const [apply, setApply] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const live = c.liveOverlays();
  const assignments = s.presets.filter((p) => s.profiles[p.id]?.overlays);

  const exportBundle = (configIds: string[] | 'all', fileName: string) => void c.studio.exportBundle({ configIds, includeFiles, includeAssignments: configIds === 'all' && includeAssignments }).then((result) => {
    if (!result.ok) { c.notify(result.error, 'error'); return; }
    save(result.file, `${fileName.replace(/[^\w-]+/g, '-').slice(0, 40) || 'overlays'}.sc-overlays`);
    c.notify(result.missing.length ? `Exported, but these could not be read and are listed without their files: ${result.missing.slice(0, 3).join(', ')}` : `Exported ${mb(result.file.size)}.`, result.missing.length ? 'warn' : 'info');
  });

  return (
    <div className="sc-fx" data-testid="overlay-looks">
      <form className="sc-row" onSubmit={(e) => { e.preventDefault(); void c.studio.saveConfig(name, live).then((id) => { if (id) { setName(''); c.notify('Saved the overlays on the picture as a configuration.'); } }); }}>
        <input className="sc-input" placeholder="Name for the overlays on the picture" aria-label="New configuration name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="sc-btn sc-btn--small sc-btn--accent" data-testid="config-save" disabled={!name.trim() || !live.length}>Save configuration</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="config-new" onClick={() => onEdit([], null)}>New, off air</button>
      </form>
      {configs.length === 0 && <p className="sc-hint">No saved configurations yet. Save the overlays on the picture, or build one off air.</p>}
      <ul className="sc-ovconfigs">{configs.map((config) => <ConfigRow key={config.id} config={config} onEdit={() => onEdit(config.items, config.id)} onExport={() => exportBundle([config.id], config.name)} />)}</ul>
      <p className="sc-hint">Quick keys 1–{QUICK_SLOTS} switch a configuration on and off above whatever is on air, from any tab. Assigning gives the preset its own copy: later changes to the configuration reach it only when you assign it again.</p>

      <h3 className="sc-view__sub">Presets with their own overlays</h3>
      {assignments.length === 0 && <p className="sc-hint">None: every preset shows the global overlays.</p>}
      <ul className="sc-fx__assets" data-testid="overlay-assignments">
        {assignments.map((p) => (
          <li key={p.id} data-testid={`assignment-${p.id}`}>
            <span>{pad2(p.id)} {p.shortName} <small>{s.profiles[p.id]!.overlays!.length} overlay(s){s.profiles[p.id]!.overlaySet ? ` · from “${s.profiles[p.id]!.overlaySet}”` : ''}</small></span>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => { void confirmAction(`Remove ${p.name}’s own overlays? It will show the global overlays.`, 'Remove').then((ok) => { if (ok) c.setPresetOverlays(p.id, null); }); }}>Use global overlays</button>
          </li>
        ))}
      </ul>

      <h3 className="sc-view__sub">Move between machines</h3>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="bundle-export" disabled={!configs.length && !s.overlayLibrary.assets.length} onClick={() => exportBundle('all', `signal-control-overlays-${new Date().toISOString().slice(0, 10)}`)}>Export everything</button>
        <label className="sc-lib__own"><input type="checkbox" checked={includeFiles} onChange={(e) => setIncludeFiles(e.target.checked)} /> with artwork files</label>
        <label className="sc-lib__own"><input type="checkbox" checked={includeAssignments} onChange={(e) => setIncludeAssignments(e.target.checked)} /> with preset assignments</label>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => input.current?.click()}>Import bundle…</button>
        <input ref={input} type="file" hidden data-testid="bundle-import" accept=".sc-overlays" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; void c.studio.inspectBundle(file).then((r) => { if (r.ok) { setApply(false); setPending({ file, bundle: r.bundle, preview: r.preview }); } else c.notify(r.error, 'error'); }); }} />
      </div>
      <p className="sc-hint">A bundle holds configurations, artwork records and, if chosen, the artwork itself and preset assignments. It holds no cinematic video and no full file paths. It contains your artwork: keep it private. Importing only adds: nothing here is overwritten.</p>
      {busy && <p className="sc-hint" role="status">{busy}</p>}
      {pending && (
        <Dialog title="Import overlay bundle" onClose={() => setPending(null)}>
          <p data-testid="bundle-preview">{pending.preview.assets} asset(s) and {pending.preview.configs} configuration(s) will be added ({mb(pending.preview.embeddedBytes)} of artwork).{pending.preview.reusedAssets + pending.preview.reusedConfigs > 0 ? ` ${pending.preview.reusedAssets} asset(s) and ${pending.preview.reusedConfigs} configuration(s) are already here.` : ''}</p>
          {pending.preview.withoutFiles.length > 0 && <p className="sc-hint sc-hint--warn">These come without their files and will need relinking: {pending.preview.withoutFiles.slice(0, 5).join(', ')}{pending.preview.withoutFiles.length > 5 ? '…' : ''}</p>}
          {pending.preview.skipped.length > 0 && <p className="sc-hint sc-hint--warn">Will be skipped: {pending.preview.skipped.slice(0, 4).join('; ')}</p>}
          {pending.preview.presets.length > 0 && <label className="sc-lib__own"><input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} /> Also give presets {pending.preview.presets.join(', ')} the bundle’s overlays (replaces their own overlays here)</label>}
          <div className="sc-row">
            <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="bundle-apply" onClick={() => { const job = pending; setPending(null); void c.studio.importBundle(job.file, job.bundle, apply).then((r) => c.notify(r.refused.length ? `Imported ${r.assets} asset(s) and ${r.configs} configuration(s). Refused: ${r.refused.slice(0, 3).join(' · ')}` : `Imported ${r.assets} asset(s) and ${r.configs} configuration(s).`, r.refused.length ? 'warn' : 'info')); }}>Import</button>
            <button type="button" className="sc-btn sc-btn--small" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
