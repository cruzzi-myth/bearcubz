// The Overlay Studio (Engine → Overlays): the look on air, the artwork library, the generators and saved
// configurations. The performance controls at the top are reachable from every section.
import { useEffect, useRef, useState } from 'react';
import { previewBus } from './previewBus';
import { MAX_OVERLAYS, type OverlayItem, type OverlayKind } from '../lib/graphics';
import { heldByLimits } from '../lib/overlayResolve';
import { Slider, useShow } from './shared';
import { OverlayStackList, type StackActions } from './OverlayStack';
import { OverlayAssets, ARTWORK_ACCEPT } from './OverlayAssets';
import { OverlayGenerators } from './OverlayGenerators';
import { ActiveAnimations } from './ActiveAnimations';
import { AnimationBrowser } from './AnimationBrowser';
import { OverlayLooks } from './OverlayLooks';
import { OverlayEditorDialog, type EditorTarget } from './OverlayEditorDialog';

const SECTIONS = [['stack', 'On air'], ['active', 'Active animations'], ['assets', 'Assets'], ['animations', 'Animation browser'], ['generators', 'Generators'], ['looks', 'Looks']] as const;
type Section = (typeof SECTIONS)[number][0];

function Controls() {
  const { c, s } = useShow();
  const control = s.program.overlayControl;
  const report = s.overlayStatus;
  const projector = s.output.state === 'connected' ? s.output.status?.overlays : null;
  return (
    <div className="sc-ovcontrols">
      <div className="sc-row">
        <button type="button" className={`sc-btn sc-btn--small sc-fx__bypass${control.bypass ? ' sc-btn--warn' : ''}`} aria-pressed={control.bypass} data-testid="overlay-bypass" onClick={() => c.toggleOverlayBypass()} title="Overlay bypass (O)">{control.bypass ? 'OVERLAYS OFF — restore (O)' : 'Bypass all overlays (O)'}</button>
        {s.quickActive.length > 0 && <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-clear-quick" onClick={() => c.clearQuick()}>Switch off {s.quickActive.length} quick overlay(s)</button>}
        <span className="sc-hint" data-testid="overlay-status">Preview: {report.shown} showing · {report.generators} generator(s) · {report.videos} video(s){report.generatorMs !== null ? ` · ${report.generatorMs} ms drawing` : ''}{projector ? ` | Projector: ${projector.shown} showing` : ''}</span>
      </div>
      <div className="sc-engine__sliders">
        <Slider label="Overlay intensity" min={0} max={1} step={0.01} value={control.intensity} onChange={(intensity) => c.setOverlayControl({ intensity })} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="Manual control fader" min={0} max={1} step={0.01} value={s.overlayManual} onChange={(v) => c.setOverlayManual(v)} format={(v) => `${Math.round(v * 100)}%`} />
      </div>
      <details className="sc-ovlimits">
        <summary>Performance limits</summary>
        <div className="sc-row">
          <label className="sc-field"><span>Generators at once</span><select className="sc-select" aria-label="Overlay generator limit" value={control.maxGenerators} onChange={(e) => c.setOverlayControl({ maxGenerators: Number(e.target.value) })}>{[0, 2, 4, 6, 8, 10, 12].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="sc-field"><span>Overlay videos at once</span><select className="sc-select" aria-label="Overlay video limit" value={control.maxVideos} onChange={(e) => c.setOverlayControl({ maxVideos: Number(e.target.value) })}>{[0, 1, 2, 3].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="sc-field"><span>Overlay redraw rate</span><select className="sc-select" aria-label="Overlay redraw rate" value={control.fps} onChange={(e) => c.setOverlayControl({ fps: Number(e.target.value) === 60 ? 60 : 30 })}><option value={30}>30 fps</option><option value={60}>60 fps</option></select></label>
        </div>
        <p className="sc-hint">Each overlay video is another video decoder beside the program video’s. When a window misses its frame-rate target, the performance budget (Engine → FX Rack) also draws generators smaller and slower, and at its last step pauses them; pictures and text stay.</p>
      </details>
    </div>
  );
}

function Stack({ open, setOpen }: { open: string | null; setOpen: (id: string | null) => void }) {
  const { c, s } = useShow();
  const file = useRef<HTMLInputElement>(null);
  const items = c.liveOverlays();
  const live = c.preset(s.program.presetId);
  const own = Boolean(c.profileFor(s.program.presetId)?.overlays);
  const add = (kind: OverlayKind, patch?: Partial<OverlayItem>) => { const id = c.addOverlay(kind, patch); if (id) setOpen(id); };
  const actions: StackActions = {
    update: (id, patch) => c.updateOverlay(id, patch),
    remove: (id) => c.removeOverlay(id),
    move: (id, delta) => c.moveOverlay(id, delta),
    duplicate: (id) => { const copy = c.duplicateOverlay(id); if (copy) setOpen(copy); },
  };
  const quick = s.program.overlays.filter((o) => !items.some((x) => x.id === o.id));
  const note = (item: OverlayItem) => {
    if (s.program.layers.find((l) => l.id === item.layer)?.visible === false) return { warn: `not showing: ${item.layer} is hidden` };
    if (s.overlayStatus.failed[item.id]) return { warn: 'switched off after a drawing error' };
    if (item.assetId && s.overlayLibrary.loaded) { const art = c.overlayArtwork(item.assetId, item.variationId); if (art.state !== 'ready' && art.state !== 'loading') return { warn: art.error || 'artwork unavailable' }; }
    const definitionNeedsAudio = item.kind === 'generator' && ['spectrum', 'radial', 'waveform'].includes(item.generator ?? '');
    return definitionNeedsAudio && s.audio.state !== 'on' ? { warn: 'draws nothing without an audio input (Engine → Audio)' } : null;
  };
  return (
    <>
      <div className="sc-engine__scope-for">
        <p><strong>{own ? `${live?.name} has its own overlays` : 'Global overlays'}</strong>{own ? ' — saved with this preset.' : ' — shown on every preset without its own.'}</p>
        <label className="sc-field"><span>{live ? `Own overlays for ${live.shortName}` : 'Own overlays (no preset live)'}</span>
          <input type="checkbox" className="sc-switch" aria-label="Live preset uses its own overlays" checked={own} disabled={!live} onChange={(e) => { if (live) c.setPresetOwn(live.id, 'overlays', e.target.checked); }} />
        </label>
      </div>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => file.current?.click()}>Import artwork or logo</button>
        <input ref={file} type="file" hidden multiple data-testid="overlay-import" accept={ARTWORK_ACCEPT} onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void c.importAndPlace(files).then((id) => { if (id) setOpen(id); }); }} />
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-add-text" onClick={() => add('text', { name: 'Title' })}>Typography</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-add-shape" onClick={() => add('shape', { name: 'Geometry' })}>Geometric</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-add-hud" onClick={() => add('hud', { name: 'HUD' })}>HUD element</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="overlay-add-atmosphere" onClick={() => add('atmosphere', { name: 'Atmosphere' })}>Atmosphere</button>
      </div>
      {items.length === 0 && <p className="sc-hint" data-testid="overlay-empty">No overlays. The picture is the video, the layers and the branding line.</p>}
      <OverlayStackList items={items} assets={s.overlayLibrary.assets} open={open} onOpen={setOpen} actions={actions} held={heldByLimits(s.program.overlays, s.program.overlayControl)} note={note} />
      <p className="sc-hint">{items.length} of {MAX_OVERLAYS}. Items lower in this list are drawn on top within their layer. Hiding the layer hides its overlays.</p>
      {quick.length > 0 && <p className="sc-hint" data-testid="overlay-quick-note">Also on the picture from quick overlays: {quick.map((o) => o.name).join(', ')}. Change them under Looks.</p>}
    </>
  );
}

export function OverlayPanel() {
  const [section, setSection] = useState<Section>(() => { const kept = window.sessionStorage.getItem('sc5.overlay-section'); return SECTIONS.some(([id]) => id === kept) ? (kept as Section) : 'stack'; });
  const choose = (next: Section) => { setSection(next); try { window.sessionStorage.setItem('sc5.overlay-section', next); } catch { /* a convenience only */ } };
  const [open, setOpen] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const tryOffAir = (items: OverlayItem[]) => setEditor({ items, configId: null });
  // While this page is open, the edge and border controls can open the same off-air preview.
  useEffect(() => { previewBus.open = tryOffAir; return () => { if (previewBus.open === tryOffAir) previewBus.open = null; }; });
  return (
    <div className="sc-fx" data-testid="overlay-panel">
      <Controls />
      <div className="sc-tabs sc-tabs--sub" role="tablist" aria-label="Overlay Studio sections">
        {SECTIONS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={section === id} className="sc-tabs__tab" data-testid={`overlay-tab-${id}`} onClick={() => choose(id)}>{label}</button>)}
      </div>
      {section === 'stack' && <Stack open={open} setOpen={setOpen} />}
      {section === 'active' && <ActiveAnimations />}
      {section === 'assets' && <OverlayAssets onTry={tryOffAir} />}
      {section === 'animations' && <AnimationBrowser initial="overlays" testId="anim-browser-overlays" />}
      {section === 'generators' && <OverlayGenerators onTry={tryOffAir} onAdded={(id) => { setOpen(id); choose('stack'); }} />}
      {section === 'looks' && <OverlayLooks onEdit={(items, configId) => setEditor({ items, configId })} />}
      {editor && <OverlayEditorDialog target={editor} onClose={() => setEditor(null)} />}
    </div>
  );
}
