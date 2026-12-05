// The rendered program picture: L1 background, L2 video (through the FX chain), L3 reactive canvas, L4 effects canvas,
// L5 branding, graphic overlays above their host layer, and blackout above everything. The workstation preview and the
// projector window use this same component and draw the same resolved FX frame.
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { BLEND_CSS, type Layer } from '../lib/layers';
import { modulationFrom, slewLimit, type AudioLevels } from '../lib/analysis';
import { holdSafely, type FxFrame } from '../fx/resolve';
import { LEVELS, newBudgetState, observeFrame } from '../fx/budget';
import { FxPipeline } from '../fx/pipeline';
import { isBlack, type ProgramState } from '../lib/syncProtocol';
import { drawEffects, drawReactive, newOverlayMemory } from './overlays';
import { GraphicOverlays, overlaysToMount, type ArtworkLookup } from './GraphicOverlays';
import { OverlayRuntime, type OverlayReport } from './overlayRuntime';
import type { OverlayFrame } from '../lib/overlayResolve';
import type { OverlayItem } from '../lib/graphics';

/** The GPU pass stays on this long after the last effect, so it never flickers on and off and the limiter can settle. */
const FX_HOLD_MS = 1500;

/** What this window's pipeline is doing. All of it measured here; none of it assumed. */
export type FxReport = { active: boolean; passes: number; level: number; frameMs: number | null; external: boolean; shed: string[]; failed: Record<string, string>; contextLosses: number; unavailable: boolean; unstable: boolean };
export const NO_FX_REPORT: FxReport = { active: false, passes: 0, level: 0, frameMs: null, external: false, shed: [], failed: {}, contextLosses: 0, unavailable: false, unstable: false };

const BACKGROUNDS: Record<string, string> = {
  black: '#000000',
  midnight: 'radial-gradient(circle at 50% 40%, #101638 0%, #05050B 70%)',
  violet: 'radial-gradient(circle at 50% 60%, #2a0f55 0%, #05050B 72%)',
};

type Props = {
  program: ProgramState;
  levelsRef: MutableRefObject<AudioLevels | null>;
  /** The latest resolved effect frame (from the controller, or from the workstation over the channel). */
  fxRef: MutableRefObject<FxFrame>;
  /** The latest resolved overlay frame, from the same source as the effect frame. */
  overlayRef: MutableRefObject<OverlayFrame>;
  /** This window's own copy of the overlay artwork. */
  overlayArtwork?: ArtworkLookup;
  overlayReportRef?: MutableRefObject<OverlayReport>;
  /** Tallest the effect chain renders in this window, below the operator's budget setting. */
  maxHeight?: number;
  fxReportRef?: MutableRefObject<FxReport>;
  /** Receives the element the video deck mounts into. */
  videoHostRef: (element: HTMLDivElement | null) => void;
  /** Still artwork by preset id (for a 'still:NNN' backdrop) and the operator's logo image, if any. */
  artwork?: (presetId: string) => string | null;
  logoUrl?: string | null;
  children?: ReactNode;
};

/** Changes whenever an overlay needs to gain or lose its element, independently of the program itself changing. */
const mountKey = (items: readonly OverlayItem[]) => items.map((o) => o.id).join(' ');

export function ProgramStage({ program, levelsRef, fxRef, overlayRef, overlayArtwork, overlayReportRef, maxHeight = 1080, fxReportRef, videoHostRef, artwork, logoUrl, children }: Props) {
  const runtime = useMemo(() => new OverlayRuntime(), []);
  const [, setMountedKey] = useState('');
  const mounted = overlaysToMount(program.overlays, program.overlayControl, overlayRef.current);
  const mountedRef = useRef({ key: '', items: new Map<string, OverlayItem>() });
  mountedRef.current = { key: mountKey(mounted), items: new Map(mounted.map((o) => [o.id, o])) };
  const videoLayerRef = useRef<HTMLDivElement | null>(null);
  const videosRef = useRef<HTMLDivElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement>(null);
  const reactiveRef = useRef<HTMLCanvasElement>(null);
  const effectsRef = useRef<HTMLCanvasElement>(null);
  const programRef = useRef(program);
  programRef.current = program;

  const attachVideos = useCallback((element: HTMLDivElement | null) => {
    videosRef.current = element;
    videoHostRef(element);
  }, [videoHostRef]);

  // The picture height ceiling changes with the rendering profile. It is read each frame through a ref: it must NOT restart the draw loop, which would destroy the
  // WebGL2 context of a canvas that stays on screen (a lost context cannot be recreated on the same canvas) and leave effects "unavailable" until a reload.
  const maxHeightRef = useRef(maxHeight); maxHeightRef.current = maxHeight;
  useEffect(() => {
    let frame = 0;
    const applied = { opacity: 0, atMs: 0 };
    const memory = newOverlayMemory();
    const budget = newBudgetState();
    let pipeline: FxPipeline | null = null;
    let pipelineFailed = false;
    // A failed WebGL2 start is NOT final: the GPU may have been resetting, or another window held too many contexts. It is tried again after 1, 2, 4 s, then every 5 s.
    let pipelineFailures = 0; let pipelineRetryAt = 0;
    let fxUntil = 0;
    let wasDrawn = false;
    let lastTick = 0;
    let passes = 0;
    /** The strongest wet/dry mix among the passes drawn this frame (0..1): how far on the effects are, for tests. */
    let strongest = 0;
    let shed: string[] = [];
    let generatorsDrawn = 0;
    const draw = (stamp: number) => {
      frame = window.requestAnimationFrame(draw);
      const current = programRef.current;
      const levels = levelsRef.current;
      const nowMs = Date.now();
      const interval = lastTick ? stamp - lastTick : 0;
      lastTick = stamp;
      // Generators are optional load like the effects: when frames are slow, they are scaled down with them.
      observeFrame(budget, document.visibilityState === 'visible' ? interval : 0, nowMs, current.budget, (wasDrawn && passes > 0) || generatorsDrawn > 0);
      const quality = LEVELS[budget.level];
      const fx = holdSafely(fxRef.current, nowMs);
      const dt = applied.atMs ? nowMs - applied.atMs : 16;
      applied.atMs = nowMs;
      const videoLayer = videoLayerRef.current;
      const videosHost = videosRef.current;
      const l2 = current.layers.find((l) => l.id === 'L2');
      const modulation = modulationFrom(current.routing, levels, current.reactive.intensity);
      applied.opacity = slewLimit(applied.opacity, modulation.opacity, dt, current.reactive.flashSafety);
      if (videoLayer) videoLayer.style.opacity = String(l2?.visible ? l2.opacity * (1 - applied.opacity * 0.35) : 0);
      const videos = videosHost ? [...videosHost.querySelectorAll('video')].sort((x, y) => Number(x.style.zIndex || 0) - Number(y.style.zIndex || 0)) : [];

      // The FX chain. Bypass and the budget's last step show the plain video at once.
      const off = current.fxBypass || quality.bypass;
      if (fx.passes.length && !off) fxUntil = nowMs + FX_HOLD_MS;
      const canvas = fxCanvasRef.current;
      if (canvas && videosHost) {
        let drawn = false;
        const wantsDraw = !off && nowMs < fxUntil && Boolean(l2?.visible) && !isBlack(current) && Boolean(canvas.clientWidth);
        // Effects that are switched on (drawing or not) are prepared before they are needed, one small step per frame.
        if (!pipeline && (!pipelineFailed || nowMs >= pipelineRetryAt) && canvas.clientWidth && (wantsDraw || (!off && fx.warm?.length))) {
          pipeline = FxPipeline.create(canvas); pipelineFailed = pipeline === null;
          if (pipeline) pipelineFailures = 0; else { pipelineFailures += 1; pipelineRetryAt = nowMs + Math.min(5000, 1000 * 2 ** Math.min(pipelineFailures - 1, 3)); }
        }
        if (pipeline && fx.warm?.length) pipeline.prewarm(fx.warm);
        if (wantsDraw && l2) {
          if (pipeline) {
            const tallest = Math.min(maxHeightRef.current, current.budget.maxHeight);
            const ratio = Math.min(window.devicePixelRatio || 1, tallest / canvas.clientHeight, 2);
            const width = Math.round(canvas.clientWidth * ratio);
            const height = Math.round(canvas.clientHeight * ratio);
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            if (!wasDrawn) pipeline.reset();
            const inputs = videos.map((v) => ({ video: v, opacity: Number(getComputedStyle(v).opacity) })).filter((v) => v.opacity > 0);
            const result = pipeline.render(inputs, fx, { fit: l2.config.fit === 'cover' ? 'cover' : 'contain', scale: quality.scale, shedCost: quality.shed === Infinity ? Infinity : quality.shed, nowMs });
            drawn = result.drawn;
            passes = result.passesRun;
            strongest = fx.passes.reduce((m, p) => Math.max(m, p.mix), 0);
            shed = result.shed;
          }
        }
        wasDrawn = drawn;
        if (!drawn) { passes = 0; strongest = 0; }
        if (!wantsDraw) pipeline?.trim(nowMs); // while idle, buffers nothing uses are still freed on time
        if (pipeline) { const held = pipeline.resources(); canvas.dataset.resources = `${held.textures}/${held.framebuffers}/${held.programs}/${held.compiling}/${held.instances}/${held.bufferBytes}`; }
        canvas.style.opacity = drawn ? '1' : '0';
        // The videos stay composited (and decoding) underneath, effectively invisible while the GPU pass draws them.
        videosHost.style.opacity = drawn ? '0.001' : '1';
        const report: FxReport = {
          active: drawn, passes, level: budget.level, frameMs: budget.frameMs, external: budget.external, shed: drawn ? shed : [], failed: pipeline ? Object.fromEntries(pipeline.failed) : {},
          contextLosses: pipeline?.contextLosses ?? 0, unavailable: pipelineFailed, unstable: pipeline?.unstable ?? false,
        };
        if (fxReportRef) fxReportRef.current = report;
        canvas.dataset.active = drawn ? 'on' : 'off';
        canvas.dataset.unavailable = pipelineFailed ? 'yes' : 'no';
        canvas.dataset.passes = String(passes);
        canvas.dataset.mix = String(Math.round(strongest * 1000) / 1000);
        canvas.dataset.level = String(budget.level);
        canvas.dataset.external = budget.external ? 'yes' : 'no';
        canvas.dataset.frameMs = String(budget.frameMs ?? '');
        canvas.dataset.failed = Object.keys(report.failed).join(' ');
        canvas.dataset.losses = String(report.contextLosses);
      }

      for (const [surface, kind] of [[reactiveRef.current, 'reactive'], [effectsRef.current, 'effects']] as const) {
        if (!surface || !surface.clientWidth) continue;
        const scale = Math.min(window.devicePixelRatio || 1, 1920 / surface.clientWidth, 2);
        const width = Math.round(surface.clientWidth * scale);
        const height = Math.round(surface.clientHeight * scale);
        if (surface.width !== width || surface.height !== height) { surface.width = width; surface.height = height; }
        const context = surface.getContext('2d');
        if (!context) continue;
        if (kind === 'reactive') drawReactive(context, width, height, current, levels, modulation, memory, nowMs);
        else drawEffects(context, width, height, current, fx, memory, nowMs);
      }

      const frame_ = overlayRef.current;
      const wanted = overlaysToMount(current.overlays, current.overlayControl, frame_);
      const key = mountKey(wanted);
      if (key !== mountedRef.current.key) setMountedKey(key);
      runtime.tick({
        items: mountedRef.current.items, frame: frame_, control: current.overlayControl, levels, blackout: isBlack(current), level: budget.level, nowMs,
        layerOpacity: (item) => { const host = current.layers.find((l) => l.id === item.layer); return host?.visible ? host.opacity : 0; },
      });
      generatorsDrawn = budget.level >= LEVELS.length - 1 ? 0 : runtime.report.generators;
      if (overlayReportRef) overlayReportRef.current = runtime.report;
    };
    frame = window.requestAnimationFrame(draw);
    return () => { window.cancelAnimationFrame(frame); pipeline?.destroy(false); };
  }, [levelsRef, fxRef, fxReportRef, overlayRef, overlayReportRef, runtime]);
  useEffect(() => () => runtime.destroy(), [runtime]);

  const layer = (id: Layer['id']): Layer => program.layers.find((l) => l.id === id) as Layer;
  const style = (id: Layer['id']) => {
    const l = layer(id);
    return { opacity: l.visible ? l.opacity : 0, mixBlendMode: BLEND_CSS[l.blend] as 'normal' };
  };
  const brand = layer('L5');
  const backdrop = layer('L1').config.backdrop ?? 'black';
  const still = backdrop.startsWith('still:') ? artwork?.(backdrop.slice(6)) ?? null : null;

  return (
    <div className="sc-stage" data-testid="program-stage" data-blackout={isBlack(program) ? 'on' : 'off'} data-blackout-operator={program.blackout ? 'on' : 'off'} data-blackout-show={program.showBlackout ? 'on' : 'off'}>
      <div className="sc-stage__layer" style={{ ...style('L1'), background: still ? `#000 url("${still}") center / cover no-repeat` : BACKGROUNDS[backdrop] ?? BACKGROUNDS.black }} data-layer="L1" />
      <GraphicOverlays mounted={mounted} host="L1" layerHidden={!layer('L1').visible} runtime={runtime} artwork={overlayArtwork} />
      <div ref={videoLayerRef} className={`sc-stage__layer sc-deck sc-deck--${layer('L2').config.fit ?? 'contain'}`} style={style('L2')} data-layer="L2">
        <div ref={attachVideos} className="sc-deck__videos" />
        <canvas ref={fxCanvasRef} className="sc-deck__fx" data-testid="fx-canvas" aria-hidden="true" />
      </div>
      <canvas ref={reactiveRef} className="sc-stage__layer" style={style('L3')} data-layer="L3" aria-hidden="true" />
      <GraphicOverlays mounted={mounted} host="L3" layerHidden={!layer('L3').visible} runtime={runtime} artwork={overlayArtwork} />
      <canvas ref={effectsRef} className="sc-stage__layer" style={style('L4')} data-layer="L4" aria-hidden="true" />
      <GraphicOverlays mounted={mounted} host="L4" layerHidden={!layer('L4').visible} runtime={runtime} artwork={overlayArtwork} />
      <div className={`sc-stage__layer sc-stage__brand sc-stage__brand--${brand.config.position ?? 'bottom-right'}`} style={style('L5')} data-layer="L5">
        {/* A hidden brand layer renders nothing at all, so the projector carries no invisible text. */}
        {brand.visible && brand.config.logo && logoUrl && <img src={logoUrl} alt="" />}
        {brand.visible && brand.config.text && <span>{brand.config.text}</span>}
      </div>
      <GraphicOverlays mounted={mounted} host="L5" layerHidden={!brand.visible} runtime={runtime} artwork={overlayArtwork} />
      <div className="sc-stage__blackout" data-testid="blackout-cover" />
      {children}
    </div>
  );
}
