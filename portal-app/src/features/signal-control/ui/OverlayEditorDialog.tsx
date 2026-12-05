// The off-air editor: build or change a combination of overlays and see it before anyone else does. The program and
// the projector are untouched until "Put on the picture" is pressed.
import { useState } from 'react';
import { GENERATORS } from '../lib/generators';
import { MAX_OVERLAYS, newOverlay, normalizeOverlay, normalizeOverlays, type OverlayItem, type OverlayKind } from '../lib/graphics';
import { variationFor } from '../lib/overlayAssets';
import { moveItem } from '../lib/sequence';
import { Dialog, useShow } from './shared';
import { OverlayPreview } from './OverlayPreview';
import { OverlayStackList, type StackActions } from './OverlayStack';
import { confirmAction } from './confirm';

export type EditorTarget = { items: OverlayItem[]; configId: string | null };

const BACKDROPS = [
  { id: 'checker', label: 'Transparency grid', css: 'repeating-conic-gradient(#30344e 0 25%, #1b1e32 0 50%) 0 0 / 26px 26px' },
  { id: 'black', label: 'Black', css: '#000' },
  { id: 'white', label: 'White', css: '#fff' },
] as const;

const newId = () => `ov-${crypto.randomUUID().slice(0, 12)}`;

export function OverlayEditorDialog({ target, onClose }: { target: EditorTarget; onClose: () => void }) {
  const { c, s } = useShow();
  const [items, setItems] = useState<OverlayItem[]>(() => structuredClone(target.items));
  const [saved, setSaved] = useState(() => JSON.stringify(target.items));
  const [configId, setConfigId] = useState(target.configId);
  const config = s.overlayLibrary.configs.find((x) => x.id === configId);
  const [name, setName] = useState(config?.name ?? target.items[0]?.name ?? 'New overlay look');
  const [open, setOpen] = useState<string | null>(target.items[0]?.id ?? null);
  const [backdrop, setBackdrop] = useState<string>(() => (s.program.presetId && s.library.thumbnails[s.program.presetId] ? `preset:${s.program.presetId}` : 'checker'));
  const [testing, setTesting] = useState(s.audio.state !== 'on');
  const dirty = configId ? JSON.stringify(items) !== saved : items.length > 0 && JSON.stringify(items) !== saved;

  const art = backdrop.startsWith('preset:') ? c.artworkUrl(backdrop.slice(7)) : null;
  const css = art ? `#000 url("${art}") center / cover no-repeat` : BACKDROPS.find((b) => b.id === backdrop)?.css ?? '#000';

  const actions: StackActions = {
    update: (id, patch) => setItems((all) => all.map((o) => (o.id === id ? normalizeOverlay({ ...o, ...patch, id: o.id, kind: o.kind }) ?? o : o))),
    remove: (id) => setItems((all) => all.filter((o) => o.id !== id)),
    move: (id, delta) => setItems((all) => { const from = all.findIndex((o) => o.id === id); return from < 0 ? all : moveItem(all, from, Math.min(all.length - 1, Math.max(0, from + delta))); }),
    duplicate: (id) => setItems((all) => { const source = all.find((o) => o.id === id); return source ? normalizeOverlays([...all, { ...structuredClone(source), id: newId(), name: `${source.name} copy` }]) : all; }),
  };
  const add = (kind: OverlayKind, patch: Partial<OverlayItem> = {}) => {
    if (items.length >= MAX_OVERLAYS) { c.notify(`A look can hold ${MAX_OVERLAYS} overlays.`, 'warn'); return; }
    const item = newOverlay(kind, newId(), patch);
    setItems((all) => normalizeOverlays([...all, item]));
    setOpen(item.id);
  };

  const saveAsNew = () => void c.studio.saveConfig(name, items, config?.category).then((id) => { if (!id) return; setConfigId(id); setSaved(JSON.stringify(items)); setName(c.studio.config(id)?.name ?? name); c.notify(`Saved the configuration “${c.studio.config(id)?.name ?? name}”.`); });
  const update = () => { if (config) void c.studio.updateConfig(config.id, { items, name }).then(() => { setSaved(JSON.stringify(items)); c.notify(`Updated “${name}”.`); }); };
  const close = () => {
    if (!dirty) { onClose(); return; }
    void confirmAction('Close the off-air editor and discard the changes that are not saved?', 'Discard').then((ok) => { if (ok) onClose(); });
  };

  return (
    <Dialog title={config ? `Edit off air: ${config.name}` : 'Off-air editor'} onClose={close} wide stayOpen={dirty}>
      <div className="sc-oveditor" data-testid="overlay-editor">
        <div className="sc-oveditor__view">
          <OverlayPreview items={items} background={css} useTestSignal={testing} />
          <div className="sc-row">
            <label className="sc-field"><span>Background</span>
              <select className="sc-select" aria-label="Preview background" value={backdrop} onChange={(e) => setBackdrop(e.target.value)}>
                {BACKDROPS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                <optgroup label="Preset artwork (still)">{s.presets.filter((p) => s.library.thumbnails[p.id]).map((p) => <option key={p.id} value={`preset:${p.id}`}>{p.shortName}</option>)}</optgroup>
              </select>
            </label>
            <label className="sc-lib__own"><input type="checkbox" aria-label="Preview with a test signal" checked={testing} onChange={(e) => setTesting(e.target.checked)} /> Test signal (preview only)</label>
          </div>
          <p className="sc-hint">Nothing here is on air. Resource limits and overlay bypass do not apply to this preview; flash safety does.</p>
        </div>
        <div className="sc-oveditor__list">
          <div className="sc-row">
            <select className="sc-select" aria-label="Add a generator" value="" onChange={(e) => { if (e.target.value) add('generator', { generator: e.target.value as OverlayItem['generator'] }); }}>
              <option value="">Add generator…</option>{GENERATORS.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            <select className="sc-select" aria-label="Add artwork" value="" onChange={(e) => { const asset = s.overlayLibrary.assets.find((a) => a.id === e.target.value); const variation = variationFor(asset); if (asset && variation) add(variation.kind === 'video' ? 'video' : 'image', { assetId: asset.id, name: asset.name, opacity: 1 }); }}>
              <option value="">Add artwork…</option>{s.overlayLibrary.assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <select className="sc-select" aria-label="Add other overlay" value="" onChange={(e) => { if (e.target.value) add(e.target.value as OverlayKind, { name: e.target.options[e.target.selectedIndex].text }); }}>
              <option value="">Add other…</option><option value="text">Title</option><option value="shape">Geometry</option><option value="hud">HUD</option><option value="atmosphere">Atmosphere</option>
            </select>
          </div>
          <div className="sc-oveditor__scroll">
            {items.length === 0 && <p className="sc-hint">Add generators or artwork to build a look.</p>}
            <OverlayStackList items={items} assets={s.overlayLibrary.assets} open={open} onOpen={setOpen} actions={actions} held={{}} note={(item) => { if (!item.assetId) return null; const found = c.overlayArtwork(item.assetId, item.variationId); return found.state === 'ready' || found.state === 'loading' ? null : { warn: found.error }; }} />
          </div>
          <div className="sc-oveditor__save">
            <label className="sc-field"><span>Configuration name</span><input className="sc-input" aria-label="Configuration name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
            <div className="sc-row">
              {config && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="editor-update" disabled={!items.length} onClick={update}>Update “{config.name}”</button>}
              <button type="button" className={`sc-btn sc-btn--small${config ? '' : ' sc-btn--accent'}`} data-testid="editor-save-new" disabled={!items.length || !name.trim()} onClick={saveAsNew}>Save as new configuration</button>
              <button type="button" className="sc-btn sc-btn--small" data-testid="editor-add-live" disabled={!items.length} title="Adds these above what is on the picture now" onClick={() => { c.applyOverlays(items, 'add'); c.notify('Added to the picture.'); }}>Put on the picture</button>
              <button type="button" className="sc-btn sc-btn--small" onClick={close}>Close</button>
            </div>
            {dirty && <p className="sc-hint sc-hint--warn">Not saved as a configuration.</p>}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
