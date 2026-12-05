import { BLEND_MODES, type BlendMode, type Layer, type LayerConfig } from '../lib/layers';
import { Icon, pad2, useShow } from './shared';
import { OverlayQuick } from './OverlayQuick';

const BLEND_LABEL: Record<BlendMode, string> = { normal: 'Normal', screen: 'Screen', add: 'Add', overlay: 'Overlay', lighten: 'Lighten', multiply: 'Multiply' };

const EFFECT_SETS: { value: string; label: string; config: LayerConfig }[] = [
  { value: 'pg', label: 'Pulse + Glow', config: { beatPulse: true, bassGlow: true, scanlines: false } },
  { value: 'p', label: 'Beat pulse', config: { beatPulse: true, bassGlow: false, scanlines: false } },
  { value: 'g', label: 'Bass glow', config: { beatPulse: false, bassGlow: true, scanlines: false } },
  { value: 's', label: 'Scanlines', config: { beatPulse: false, bassGlow: false, scanlines: true } },
  { value: 'pgs', label: 'All three', config: { beatPulse: true, bassGlow: true, scanlines: true } },
  { value: 'none', label: 'Routed only', config: { beatPulse: false, bassGlow: false, scanlines: false } },
];
const effectValue = (config: LayerConfig) => EFFECT_SETS.find((e) => Boolean(e.config.beatPulse) === Boolean(config.beatPulse) && Boolean(e.config.bassGlow) === Boolean(config.bassGlow) && Boolean(e.config.scanlines) === Boolean(config.scanlines))?.value ?? 'none';

const SWATCHES: Record<string, string> = {
  black: '#000', midnight: 'radial-gradient(circle, #101638, #05050b)', violet: 'radial-gradient(circle at 50% 70%, #4a1d95, #05050b)',
  spectrum: 'repeating-linear-gradient(90deg, #00bfff 0 3px, transparent 3px 6px), linear-gradient(90deg, #12063a, #3b0764)',
  waveform: 'repeating-radial-gradient(ellipse at 50% 140%, #d946ef 0 1px, transparent 1px 7px), #0b0d19',
  ring: 'radial-gradient(circle, transparent 26%, #00bfff 30%, transparent 36%, #d946ef 46%, transparent 54%), #07081a',
  particles: 'radial-gradient(#00bfff 1px, transparent 2px) 0 0 / 11px 9px, radial-gradient(#d946ef 1px, transparent 2px) 5px 4px / 13px 11px, #07081a',
  effects: 'linear-gradient(100deg, #12063a, #7928ff 45%, #d946ef 55%, #12063a)',
  brand: 'linear-gradient(110deg, #0b0d19, #2a0f55)',
};

/** What the layer is showing now, drawn as the small preview the reference design has on every layer row. */
function useLayerPreview(layer: Layer): { background: string; caption: string } {
  const { c, s } = useShow();
  const art = (id: string | null) => { const url = id ? c.artworkUrl(id) : null; return url ? `url("${url}") center / cover no-repeat` : '#000'; };
  switch (layer.id) {
    case 'L1': {
      const backdrop = layer.config.backdrop ?? 'black';
      return backdrop.startsWith('still:') ? { background: art(backdrop.slice(6)), caption: `${c.preset(backdrop.slice(6))?.shortName ?? ''} (still)` } : { background: SWATCHES[backdrop], caption: backdrop === 'violet' ? 'Violet haze' : backdrop === 'midnight' ? 'Midnight' : 'Black' };
    }
    case 'L2': return { background: art(s.program.presetId), caption: c.preset(s.program.presetId)?.shortName ?? 'No video' };
    case 'L3': { const style = layer.config.reactiveStyle ?? 'spectrum'; return { background: SWATCHES[style], caption: style[0].toUpperCase() + style.slice(1) }; }
    case 'L4': return { background: SWATCHES.effects, caption: EFFECT_SETS.find((e) => e.value === effectValue(layer.config))?.label ?? 'Effects' };
    default: return { background: layer.config.logo && s.logoUrl ? `url("${s.logoUrl}") center / contain no-repeat #07081a` : SWATCHES.brand, caption: layer.config.logo ? (layer.config.text ? 'Logo + title' : 'Logo') : 'Title text' };
  }
}

/** The asset chooser means something different on each layer; every choice changes the rendered picture. */
function AssetPicker({ layer }: { layer: Layer }) {
  const preview = useLayerPreview(layer);
  return (
    <span className="sc-layer__pick" style={{ background: preview.background }}>
      <span aria-hidden="true">{preview.caption}</span>
      <AssetSelect layer={layer} />
    </span>
  );
}

function AssetSelect({ layer }: { layer: Layer }) {
  const { c, s } = useShow();
  const props = { className: 'sc-layer__asset', 'aria-label': `${layer.id} ${layer.name} asset` };
  switch (layer.id) {
    case 'L1':
      return (
        <select {...props} value={layer.config.backdrop ?? 'black'} onChange={(e) => c.setLayerConfig('L1', { backdrop: e.target.value })}>
          <option value="black">Black</option><option value="midnight">Midnight</option><option value="violet">Violet haze</option>
          <optgroup label="Still artwork">{s.presets.map((p) => <option key={p.id} value={`still:${p.id}`}>{pad2(p.id)} {p.shortName} (still)</option>)}</optgroup>
        </select>
      );
    case 'L2':
      return (
        <select {...props} value={s.program.presetId ?? ''} onChange={(e) => c.selectPreset(e.target.value)}>
          {!s.program.presetId && <option value="">No video</option>}
          {s.presets.map((p) => <option key={p.id} value={p.id} disabled={s.library.availability[p.id]?.kind !== 'ready'}>{pad2(p.id)} {p.shortName}{s.library.availability[p.id]?.kind === 'ready' ? '' : ' (pending)'}</option>)}
        </select>
      );
    case 'L3':
      return (
        <select {...props} value={layer.config.reactiveStyle ?? 'spectrum'} onChange={(e) => c.setLayerConfig('L3', { reactiveStyle: e.target.value as LayerConfig['reactiveStyle'] })}>
          <option value="spectrum">Spectrum</option><option value="waveform">Waveform</option><option value="ring">Ring</option><option value="particles">Particles</option>
        </select>
      );
    case 'L4':
      return (
        <select {...props} value={effectValue(layer.config)} onChange={(e) => c.setLayerConfig('L4', EFFECT_SETS.find((x) => x.value === e.target.value)?.config ?? {})}>
          {EFFECT_SETS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
        </select>
      );
    default:
      return (
        <select {...props} value={layer.config.logo ? (layer.config.text ? 'both' : 'logo') : 'text'}
          onChange={(e) => c.setLayerConfig('L5', { logo: e.target.value !== 'text', text: e.target.value === 'logo' ? '' : layer.config.text || 'BEλR CUBZ // THE COLLECTIVE' })}>
          <option value="text">Title text</option>
          <option value="logo" disabled={!s.logoUrl}>Logo{s.logoUrl ? '' : ' (add in Settings)'}</option>
          <option value="both" disabled={!s.logoUrl}>Logo + title</option>
        </select>
      );
  }
}

export function Compositor() {
  const { c, s } = useShow();
  return (
    <section className="sc-panel sc-compositor" aria-labelledby="sc-layers-h">
      <div className="sc-compositor__head">
        <h2 id="sc-layers-h" className="sc-panel__title">Layer Compositor</h2>
        <OverlayQuick />
      </div>
      <ul className="sc-layers">
        {s.program.layers.map((layer) => (
          <li key={layer.id} className={`sc-layer${layer.visible ? '' : ' is-hidden'}`} data-testid={`layer-${layer.id}`}>
            <button type="button" className="sc-layer__eye" aria-pressed={layer.visible} aria-label={`${layer.id} ${layer.name} visible`} onClick={() => c.setLayer(layer.id, { visible: !layer.visible })}>
              <Icon name={layer.visible ? 'eye' : 'eyeOff'} size={15} />
            </button>
            <span className="sc-layer__name">{layer.id} {layer.name}</span>
            <AssetPicker layer={layer} />
            <select className="sc-select sc-layer__blend" value={layer.blend} aria-label={`${layer.id} blend mode`} onChange={(e) => c.setLayer(layer.id, { blend: e.target.value as BlendMode })}>
              {BLEND_MODES.map((mode) => <option key={mode} value={mode}>{BLEND_LABEL[mode]}</option>)}
            </select>
            <output className="sc-layer__value">{Math.round(layer.opacity * 100)}%</output>
            <input type="range" className="sc-layer__opacity" min={0} max={1} step={0.01} value={layer.opacity} aria-label={`${layer.id} opacity`}
              style={{ '--fill': `${layer.opacity * 100}%` } as React.CSSProperties} onChange={(e) => c.setLayer(layer.id, { opacity: Number(e.target.value) })} />
          </li>
        ))}
      </ul>
    </section>
  );
}
