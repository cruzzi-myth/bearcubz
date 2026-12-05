// Graphic overlays. Imported artwork is only ever shown through <img>, <video> or a canvas fed by the browser's image
// decoder (an SVG shown as an image cannot run scripts or load anything); shapes, HUD elements, atmospheres and the
// generators are drawn by this app's own code, never from imported markup. Placement and opacity change every frame,
// so they are set by the overlay runtime, not by React.
import { useCallback, useEffect, useId, useMemo, useRef, type CSSProperties } from 'react';
import { OVERLAY_BLEND_CSS, type OverlayHost, type OverlayItem, type Tint } from '../lib/graphics';
import { generatorById } from '../lib/generators';
import { heldByLimits, type OverlayControl, type OverlayFrame } from '../lib/overlayResolve';
import type { Artwork } from '../media/overlayMedia';
import type { OverlayRuntime } from './overlayRuntime';

export type ArtworkLookup = (assetId: string | undefined, variationId?: string) => Artwork;

/**
 * The overlays that need an element right now: those in the look that are visible or still fading, and those fading
 * out. An overlay held back by a resource limit gets none, so it costs no decoder and no canvas.
 */
export function overlaysToMount(items: readonly OverlayItem[], control: OverlayControl, frame: OverlayFrame): OverlayItem[] {
  const held = heldByLimits(items, control);
  const here = items.filter((o) => !held[o.id] && (o.visible || (frame.live[o.id]?.alpha ?? 0) > 0.001));
  const ids = new Set(items.map((o) => o.id));
  return [...frame.leaving.filter((o) => !ids.has(o.id)), ...here];
}

const polygon = (sides: number, r: number, turn = -Math.PI / 2) => Array.from({ length: sides }, (_, i) => `${(50 + r * Math.cos(turn + (i / sides) * Math.PI * 2)).toFixed(2)},${(50 + r * Math.sin(turn + (i / sides) * Math.PI * 2)).toFixed(2)}`).join(' ');

/** Decorative line art. No numbers or readouts: nothing here may look like a measurement it is not. */
function Vector({ item }: { item: OverlayItem }) {
  const stroke = item.color ?? '#4ae3ff';
  const line = { fill: 'none', stroke, strokeWidth: 0.7, vectorEffect: 'non-scaling-stroke' as const };
  const art = () => {
    switch (item.variant) {
      case 'double ring': return <><circle cx="50" cy="50" r="48" {...line} /><circle cx="50" cy="50" r="41" {...line} strokeDasharray="3 2" /></>;
      case 'triangle': return <polygon points={polygon(3, 48)} {...line} />;
      case 'hexagon': return <><polygon points={polygon(6, 48)} {...line} /><polygon points={polygon(6, 38, 0)} {...line} /></>;
      case 'grid': return <>{Array.from({ length: 11 }, (_, i) => <path key={i} d={`M${i * 10} 0V100M0 ${i * 10}H100`} {...line} />)}</>;
      case 'frame': return <><rect x="2" y="2" width="96" height="96" {...line} /><rect x="5" y="5" width="90" height="90" {...line} strokeDasharray="1 3" /></>;
      case 'lines': return <>{Array.from({ length: 9 }, (_, i) => <path key={i} d={`M0 ${10 + i * 10}H${40 + ((i * 37) % 60)}`} {...line} />)}</>;
      case 'reticle': return <><circle cx="50" cy="50" r="30" {...line} /><circle cx="50" cy="50" r="3" {...line} /><path d="M50 4V28M50 72V96M4 50H28M72 50H96" {...line} /><g className="sc-ov__spin"><circle cx="50" cy="50" r="40" {...line} strokeDasharray="18 45" /></g></>;
      case 'corner brackets': return <path d="M4 20V4H24M76 4H96V20M96 80V96H76M24 96H4V80" {...line} strokeWidth={1.2} />;
      case 'radar sweep': return <><circle cx="50" cy="50" r="46" {...line} /><circle cx="50" cy="50" r="30" {...line} opacity={0.6} /><circle cx="50" cy="50" r="14" {...line} opacity={0.4} /><g className="sc-ov__spin"><path d="M50 50L50 4A46 46 0 0 1 82.5 17.5Z" fill={stroke} opacity={0.22} /><path d="M50 50L50 4" {...line} /></g></>;
      case 'tick arc': return <g className="sc-ov__spin sc-ov__spin--slow">{Array.from({ length: 60 }, (_, i) => <path key={i} d={`M50 4V${i % 5 ? 7 : 11}`} transform={`rotate(${i * 6} 50 50)`} {...line} />)}</g>;
      default: return <circle cx="50" cy="50" r="48" {...line} />;
    }
  };
  return <svg viewBox="0 0 100 100" aria-hidden="true" style={{ filter: item.glow ? `drop-shadow(0 0 0.5cqw ${stroke})` : undefined }}>{art()}</svg>;
}

/** A colour matrix for the tint: "colorize" moves toward the colour, "multiply" filters through it. Alpha is kept. */
export function tintMatrix(tint: Tint): string {
  const a = tint.amount;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(tint.color.slice(i, i + 2), 16) / 255);
  const row = (index: number, value: number) => {
    const cells = [0, 0, 0, 0, 0];
    cells[index] = tint.mode === 'multiply' ? 1 - a + a * value : 1 - a;
    if (tint.mode === 'colorize') cells[4] = a * value;
    return cells.map((c) => c.toFixed(4)).join(' ');
  };
  return `${row(0, r)} ${row(1, g)} ${row(2, b)} 0 0 0 1 0`;
}

/** An overlay video lets go of its file and its decoder the moment it leaves, rather than whenever memory is next tidied. */
function OverlayVideo({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return undefined;
    video.src = src;
    return () => { video.pause(); video.removeAttribute('src'); video.load(); };
  }, [src]);
  return <video ref={ref} muted loop playsInline preload="auto" />;
}

function Content({ item, artwork }: { item: OverlayItem; artwork: Artwork | null }) {
  if (item.kind === 'image' || item.kind === 'video') {
    if (!artwork?.url) return null;
    if (artwork.variation?.kind === 'video') return <OverlayVideo src={artwork.url} />;
    if (artwork.variation?.kind === 'animation') return <canvas className="sc-ov__frames" />;
    return <img src={artwork.url} alt="" draggable={false} />;
  }
  if (item.kind === 'generator') return <canvas className="sc-ov__canvas" />;
  if (item.kind === 'text') {
    return <span className={`sc-ov__text sc-ov__text--${item.font ?? 'display'}`} style={{ fontSize: `${item.scale / 8}cqw`, color: item.color, letterSpacing: `${(item.tracking ?? 0) / 100}em`, textShadow: item.glow ? `0 0 0.8cqw ${item.color}` : 'none' }}>{item.text}</span>;
  }
  if (item.kind === 'atmosphere') return <div className={`sc-ov__air sc-ov__air--${(item.variant ?? 'haze').replace(' ', '-')}`} style={{ '--tint': item.color } as CSSProperties} />;
  return <Vector item={item} />;
}

function sizeOf(item: OverlayItem): CSSProperties {
  if (item.kind === 'text') return { width: 'max-content' };
  if (item.kind === 'atmosphere') return { width: `${item.scale}%`, height: `${item.scale}%` };
  if (item.fit && (item.kind === 'image' || item.kind === 'video')) return { width: `${item.scale}%`, height: `${item.scale}%` };
  const shape = item.kind === 'generator' ? generatorById(item.generator)?.shape : undefined;
  if (shape === 'frame') return { width: `${item.scale}%`, height: `${item.scale}%` };
  if (shape) return { width: `${item.scale}%`, aspectRatio: shape === 'square' ? '1' : '4.5' };
  return { width: `${item.scale}%` };
}

type OverlayNodeProps = { item: OverlayItem; artwork: Artwork | null; zIndex: number; runtime: OverlayRuntime };

function OverlayNode({ item, artwork, zIndex, runtime }: OverlayNodeProps) {
  const filterId = `sc-tint-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const tinted = item.tint.amount > 0;
  const picture = item.kind === 'image' || item.kind === 'video';
  const url = artwork?.url ?? null;
  const blob = artwork?.variation?.kind === 'animation' ? artwork.blob : null;
  const mime = artwork?.variation?.mime ?? '';
  // The element (and what is inside it) is handed to the runtime whenever its content changes.
  const attach = useCallback((root: HTMLDivElement | null) => {
    if (!root) return undefined;
    runtime.set(item.id, { root, canvas: root.querySelector('canvas:not(.sc-ov__border)'), video: root.querySelector('video'), animation: blob ? { blob, mime } : null });
    return () => runtime.set(item.id, null);
  }, [runtime, item.id, item.kind, url, blob, mime]); // eslint-disable-line react-hooks/exhaustive-deps
  // Tiling repeats a still picture across the box; an animation or video cannot be tiled, so it is filled instead.
  const tiled = item.fit === 'tile' && artwork?.variation?.kind === 'image' && url;
  const fit = item.fit === 'tile' && !tiled ? 'cover' : item.fit;
  const style: CSSProperties = { ...sizeOf(item), zIndex, mixBlendMode: OVERLAY_BLEND_CSS[item.blend] as 'normal', opacity: 0, ...(tinted && !picture ? { filter: `url(#${filterId})` } : {}), ...(tiled ? { backgroundImage: `url(${url})`, backgroundRepeat: 'repeat', backgroundSize: 'auto 25%' } : {}) };
  return (
    <div ref={attach} className={`sc-ov sc-ov--${item.kind}`} data-fit={tiled ? 'tile' : fit} data-overlay={item.id} data-kind={item.kind} data-generator={item.generator} data-state={artwork ? artwork.state : 'ready'} style={style}>
      {tinted && <svg className="sc-ov__tint" width="0" height="0" aria-hidden="true"><filter id={filterId} colorInterpolationFilters="sRGB" x="0%" y="0%" width="100%" height="100%"><feColorMatrix type="matrix" values={tintMatrix(item.tint)} /></filter></svg>}
      {picture
        // Pictures and videos sit in two wrappers: the outer one carries the tint, the inner one the edge filter (made by the
        // runtime). The border is drawn outside both, so neither the tint nor the feather changes it.
        ? <div className="sc-ov__media" style={tinted ? { filter: `url(#${filterId})` } : undefined}><div className="sc-ov__edge"><Content item={item} artwork={artwork} /></div></div>
        : <Content item={item} artwork={artwork} />}
    </div>
  );
}

type HostProps = {
  /** From overlaysToMount. */
  mounted: readonly OverlayItem[];
  host: OverlayHost;
  layerHidden: boolean;
  runtime: OverlayRuntime;
  artwork?: ArtworkLookup;
};

export function GraphicOverlays({ mounted, host, layerHidden, runtime, artwork }: HostProps) {
  const here = useMemo(() => mounted.filter((o) => o.layer === host), [mounted, host]);
  // A hidden host layer renders none of its overlays at all.
  if (layerHidden) return null;
  // Same level as the host layer; document order puts them above it, and later overlays above earlier ones.
  // L1 (the background) sits behind the cinematic: above the backdrop, below the video.
  const zIndex = host === 'L1' ? 0 : host === 'L3' ? 2 : host === 'L4' ? 3 : 4;
  return (
    <>
      {here.map((item) => (
        <OverlayNode key={`${item.id}:${item.kind}`} item={item} artwork={item.assetId ? artwork?.(item.assetId, item.variationId) ?? null : null} zIndex={zIndex} runtime={runtime} />
      ))}
    </>
  );
}
