// Turns the overlay stack, the live sound, the tempo and the operator's controls into one drawable frame. As with the
// effect chain, the workstation does this once per tick and both windows draw the result, so the preview and the
// projector share one animation clock and one flash limiter. Pure — unit-tested in signalControlOverlays.test.mjs.
import { SAFE_MAX_FLASH_ALPHA, MIN_RISE_INTERVAL_MS, clamp01, slewLimit, type AudioLevels, type FlashGovernor } from './analysis.ts';
import { modulate, shapeSignal, sourceSignal } from '../fx/resolve.ts';
import { generatorById, maxClockRate } from './generators.ts';
import { MAX_OVERLAYS, OVERLAY_TARGETS, restingValue, overlayTarget, type OverlayItem, type OverlayMod, type OverlayTarget } from './graphics.ts';
import { NEUTRAL_FX, safeFx, type EdgeBorderFx } from './edgeBorder.ts';
import { phasePlan, resolveSync, stepRate, targetRate, type MediaKind, type SyncLevel } from './mediaSync.ts';

// ---------------------------------------------------------------- the operator's global controls
export type OverlayControl = {
  /** Every overlay off at once. */
  bypass: boolean;
  /** Master opacity for all overlays. */
  intensity: number;
  /** Resource limits: generators drawing at once, and overlay videos decoding at once. */
  maxGenerators: number;
  maxVideos: number;
  /** How often generators and animations are redrawn. */
  fps: 30 | 60;
};
export const DEFAULT_OVERLAY_CONTROL: OverlayControl = { bypass: false, intensity: 1, maxGenerators: 6, maxVideos: 2, fps: 30 };

const int = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback);

export function sanitizeOverlayControl(raw: unknown): OverlayControl {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<OverlayControl>;
  return {
    bypass: c.bypass === true,
    intensity: typeof c.intensity === 'number' && Number.isFinite(c.intensity) ? clamp01(c.intensity) : 1,
    maxGenerators: int(c.maxGenerators, 0, 12, DEFAULT_OVERLAY_CONTROL.maxGenerators),
    maxVideos: int(c.maxVideos, 0, 3, DEFAULT_OVERLAY_CONTROL.maxVideos),
    fps: c.fps === 60 ? 60 : 30,
  };
}

export type HeldReason = 'generator-limit' | 'video-limit';

/** Which overlays the resource limits keep off. The ones lower in the stack (added first) keep their place. */
export function heldByLimits(items: readonly OverlayItem[], control: Pick<OverlayControl, 'maxGenerators' | 'maxVideos'>): Record<string, HeldReason> {
  const held: Record<string, HeldReason> = {};
  let generators = 0;
  let videos = 0;
  for (const item of items) {
    if (!item.visible) continue;
    if (item.kind === 'generator' && ++generators > control.maxGenerators) held[item.id] = 'generator-limit';
    if (item.kind === 'video' && ++videos > control.maxVideos) held[item.id] = 'video-limit';
  }
  return held;
}

// ---------------------------------------------------------------- quick overlays
export const QUICK_SLOTS = 8;
/** `key` names the layer (stable while it is on); `order` is its quick key, lowest drawn first. */
export type QuickLayer = { key: string; order: number; items: readonly OverlayItem[] };

/** The look on air: the preset's (or global) overlays, with any quick overlays the operator has switched on above. */
export function composeStack(base: readonly OverlayItem[], quick: readonly QuickLayer[]): OverlayItem[] {
  const out = base.slice(0, MAX_OVERLAYS);
  const used = new Set(out.map((o) => o.id));
  for (const layer of [...quick].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))) {
    for (const item of layer.items) {
      const id = `ov-q${layer.key}-${item.id.slice(3)}`.slice(0, 43);
      if (out.length >= MAX_OVERLAYS || used.has(id)) continue;
      used.add(id);
      out.push({ ...item, id });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the drawable frame
export type OverlayLive = {
  /** Final opacity (before the host layer's own opacity). */
  alpha: number;
  /** The opacity with every audio link at rest: what a projector holds if the workstation goes quiet. */
  still: number;
  scale: number;
  dx: number;
  dy: number;
  rotation: number;
  /** The animation clock in seconds, and how fast it is running, so a window can carry it forward between ticks. */
  phase: number;
  rate: number;
  energy: number;
  /** What the audio links do to this instance's edge and border (only present when they do something). */
  fx?: EdgeBorderFx;
};

export type OverlayFrame = {
  atMs: number;
  live: Record<string, OverlayLive>;
  /** Overlays no longer in the look that are still fading out. */
  leaving: OverlayItem[];
  /** The spectrum the spectrum generators draw (slowed while flash safety is on), or null with no audio input. */
  spectrum: number[] | null;
  beat: number;
};
export const EMPTY_OVERLAY_FRAME: OverlayFrame = { atMs: 0, live: {}, leaving: [], spectrum: null, beat: 0 };

export type OverlayInput = {
  items: readonly OverlayItem[];
  control: OverlayControl;
  flashSafety: boolean;
  /** The operator's reactive intensity: scales how far audio links move things. */
  audioDepth: number;
  levels: AudioLevels | null;
  bpm: number;
  beatAnchorMs: number;
  /** The manual control fader, for links whose source is "manual". */
  manual: number;
  /** How long an overlay that appears or disappears now should take. */
  fadeSec: number;
  /** The effect chain's strobe is pulsing: nothing else may. */
  strobing: boolean;
  nowMs: number;
  /** Tempo-synchronised playback: the workstation-wide setting (an overlay inherits it unless it says otherwise) and what each overlay's media is. */
  syncGlobal?: SyncLevel;
  /** Modulation-matrix results by target text (see lib/modulation.ts), 0..1. */
  matrix?: Record<string, number>;
  hasTempo?: boolean;
  media?: (item: OverlayItem) => { durationSec: number; kind: MediaKind };
};

/** `joined` is the time of the last onset this overlay's rise was counted under. */
type Gate = { permitted: boolean; trough: number; peak: number; joined: number };
type Entry = { item: OverlayItem; phase: number; presence: number; fadeSec: number; wanted: boolean; shown: number; gate: Gate; smoothed: Map<OverlayTarget, number>; goneAtMs: number | null; syncRate?: number; lastSeekMs: number };
export type OverlayMemory = { atMs: number; entries: Map<string, Entry>; spectrum: number[] };
export const newOverlayResolveMemory = (): OverlayMemory => ({ atMs: 0, entries: new Map(), spectrum: [] });

/** A change in weighted brightness smaller than this is movement, not a flash. */
export const FLASH_STEP = 0.04;
/** Rises that begin this close together are seen as one. */
export const RISE_GROUP_MS = 50;
/** Covering a quarter of the frame or more counts in full. */
const LARGE_AREA = 0.25;
/** With flash safety on, how far an audio link may brighten a large or a small overlay above its darkest value. */
export const SAFE_LARGE_SWING = SAFE_MAX_FLASH_ALPHA;
export const SAFE_SMALL_SWING = 0.5;
/** …and how much it may enlarge a large one. */
export const SAFE_SCALE_SWING = 0.15;
const MIN_FADE_SEC = 0.2;
const REMEMBER_MS = 60_000;
const MAX_REMEMBERED = 120;
const MAX_DT_MS = 2000;

/** Roughly how much of the frame an overlay covers (0..1). Used only to judge how much a change in it can flash. */
export function coverage(item: OverlayItem, scaleFactor = 1): number {
  const w = (item.scale * scaleFactor) / 100;
  if (item.kind === 'text') return clamp01(w * 0.2);
  const shape = item.kind === 'generator' ? generatorById(item.generator)?.shape : undefined;
  if (item.kind === 'atmosphere' || shape === 'frame') return clamp01(w * w);
  if (shape === 'strip') return clamp01((w * w * (16 / 9)) / 4.5);
  return clamp01(w * w * (16 / 9));
}
export const flashWeight = (area: number): number => (area >= LARGE_AREA ? 1 : area / LARGE_AREA);

/**
 * One overlay's brightness may begin a new rise only when the shared clock allows: at most three begin in any second,
 * across every overlay and the effect chain. Different sources that start together count once; one overlay can never
 * count twice under the same onset. Mutates its arguments.
 */
export function gateRise(gate: Gate, ledger: FlashGovernor, target: number, nowMs: number): number {
  if (gate.permitted) {
    if (target < gate.peak - FLASH_STEP) { gate.permitted = false; gate.trough = target; }
    else gate.peak = Math.max(gate.peak, target);
    return target;
  }
  gate.trough = Math.min(gate.trough, target);
  if (target <= gate.trough + FLASH_STEP) return target;
  const together = nowMs - ledger.lastRiseAtMs <= RISE_GROUP_MS && gate.joined !== ledger.lastRiseAtMs;
  if (!together && nowMs - ledger.lastRiseAtMs < MIN_RISE_INTERVAL_MS) return gate.trough + FLASH_STEP;
  if (!together) ledger.lastRiseAtMs = nowMs;
  gate.joined = ledger.lastRiseAtMs;
  gate.permitted = true;
  gate.peak = target;
  return target;
}

/** Starting again from dark keeps which onset was last used: going dark does not buy a second rise under it. */
const darkGate = (previous?: Gate): Gate => ({ permitted: false, trough: 0, peak: 0, joined: previous?.joined ?? -Infinity });
const newEntry = (item: OverlayItem): Entry => ({ item, phase: 0, presence: 0, fadeSec: 0.25, wanted: false, shown: 0, gate: darkGate(), smoothed: new Map(), goneAtMs: null, lastSeekMs: -1e9 });

/** The value a link gives for a signal, or the manual value when there is nothing to listen to. */
function linked(item: OverlayItem, mod: OverlayMod, signal: number | null, depth: number): number {
  const range = overlayTarget(mod.target)!;
  return Math.min(range.max, Math.max(range.min, modulate(restingValue(item, mod.target), signal, { ...mod, target: mod.target, source: 'level' }, depth)));
}

type Values = Record<OverlayTarget, number>;

/** Every target's value now, and its value at the two ends of each link (silence and full signal). */
function valuesFor(entry: Entry, input: OverlayInput, dtMs: number): { now: Values; quiet: Values; loud: Values; rest: Values } {
  const item = entry.item;
  const rest = { opacity: item.opacity, energy: item.energy, scale: 1, speed: 1, rotation: 0, x: 0, y: 0, borderThickness: 1, borderOpacity: 1, glowIntensity: 1, glowRadius: 1, borderSpeed: 1, edgeFeather: 1, borderHue: 0 } as Values;
  const now = { ...rest };
  const quiet = { ...rest };
  const loud = { ...rest };
  const live = new Set<OverlayTarget>();
  for (const mod of item.mods) {
    const manual = mod.source === 'manual';
    let raw: number | null = manual ? clamp01(input.manual) : item.audio > 0 ? sourceSignal(mod.source as Exclude<OverlayMod['source'], 'manual'>, { ...input, playing: true }) : null;
    let signal: number | null = null;
    if (raw !== null) {
      if (!manual) raw = clamp01(raw);
      signal = shapeSignal(entry.smoothed.get(mod.target) ?? 0, raw, mod, dtMs);
      entry.smoothed.set(mod.target, signal);
      live.add(mod.target);
    } else entry.smoothed.delete(mod.target);
    const depth = manual ? 1 : input.audioDepth;
    now[mod.target] = linked(item, mod, signal === null ? null : clamp01(manual ? signal : signal * item.audio), depth);
    if (live.has(mod.target)) {
      quiet[mod.target] = linked(item, mod, 0, depth);
      loud[mod.target] = linked(item, mod, 1, depth);
    }
  }
  // The modulation matrix: "overlay:<id>:<target>" for one instance, "overlay:all:<target>" for every instance. The shaped 0..1
  // value spans the target's whole range; quiet and loud are that range's ends, so the flash governor sees how far it can swing.
  if (input.matrix) {
    for (const t of OVERLAY_TARGETS) {
      const m = input.matrix[`overlay:${item.id}:${t.id}`] ?? input.matrix[`overlay:all:${t.id}`];
      if (m === undefined) continue;
      now[t.id] = t.min + (t.max - t.min) * clamp01(m);
      quiet[t.id] = t.min; loud[t.id] = t.max;
    }
  }
  return { now, quiet, loud, rest };
}

/**
 * `ledger` is the effect chain's flash governor: overlays and effects draw on one allowance of rises. Call after the
 * effect frame has been resolved for the same instant. Mutates `memory`.
 */
export function resolveOverlayFrame(input: OverlayInput, memory: OverlayMemory, ledger: FlashGovernor): OverlayFrame {
  const dtMs = memory.atMs ? Math.min(MAX_DT_MS, Math.max(0, input.nowMs - memory.atMs)) : 33;
  memory.atMs = input.nowMs;
  const safe = input.flashSafety;
  const held = heldByLimits(input.items, input.control);
  const present = new Set(input.items.map((o) => o.id));

  for (const item of input.items) {
    let entry = memory.entries.get(item.id);
    if (!entry) { entry = newEntry(item); memory.entries.set(item.id, entry); }
    entry.item = item;
    entry.goneAtMs = null;
  }

  const live: Record<string, OverlayLive> = {};
  const leaving: OverlayItem[] = [];
  let videos = input.items.filter((o) => o.kind === 'video' && o.visible && !held[o.id]).length;
  let generators = input.items.filter((o) => o.kind === 'generator' && o.visible && !held[o.id]).length;
  let spectrumNeeded = false;

  for (const [id, entry] of memory.entries) {
    const here = present.has(id);
    const wanted = here && entry.item.visible && !held[id] && !input.control.bypass;
    if (wanted !== entry.wanted) { entry.wanted = wanted; entry.fadeSec = Math.max(MIN_FADE_SEC, input.fadeSec); }
    // Bypass is a safety control: off at once. Everything else fades.
    if (input.control.bypass) { entry.presence = 0; entry.shown = 0; entry.gate = darkGate(entry.gate); }
    else entry.presence = clamp01(entry.presence + (wanted ? 1 : -1) * (dtMs / 1000 / entry.fadeSec));

    const fadingOut = !here && entry.presence > 0;
    if (!here) {
      entry.goneAtMs ??= input.nowMs;
      // A fading video or generator never takes the stack over its resource limit.
      const room = entry.item.kind === 'video' ? videos < input.control.maxVideos : entry.item.kind === 'generator' ? generators < input.control.maxGenerators : true;
      // Gone from the screen: the limiter must start again from dark, or coming back would count as no change.
      if (!fadingOut || !room) { entry.presence = 0; entry.shown = 0; entry.gate = darkGate(entry.gate); continue; }
      if (entry.item.kind === 'video') videos += 1;
      if (entry.item.kind === 'generator') generators += 1;
      leaving.push(entry.item);
    }

    const { now, quiet, loud, rest } = valuesFor(entry, input, dtMs);
    const item = entry.item;
    const definition = item.kind === 'generator' ? generatorById(item.generator) : undefined;
    if (definition?.needsAudio && entry.presence > 0) spectrumNeeded = true;

    let scale = now.scale;
    let opacity = Math.min(now.opacity, item.limit);
    const stillOpacity = Math.min(rest.opacity, item.limit);
    if (safe) {
      const area = coverage(item);
      if (area >= LARGE_AREA) {
        const floor = Math.min(quiet.scale, loud.scale);
        scale = Math.min(scale, floor + SAFE_SCALE_SWING);
      }
      const darkest = Math.min(quiet.opacity, loud.opacity, item.limit);
      const swing = flashWeight(area) >= 1 ? SAFE_LARGE_SWING : SAFE_SMALL_SWING;
      opacity = Math.min(opacity, darkest + swing);
      if (input.strobing) opacity = Math.min(opacity, darkest, stillOpacity);
    }

    let alpha = clamp01(opacity * entry.presence * input.control.intensity);
    if (safe && !input.control.bypass) {
      // What the eye gets is opacity times area, so a growing overlay is limited as much as a brightening one.
      const weight = Math.max(0.001, flashWeight(coverage(item, scale)));
      const allowed = gateRise(entry.gate, ledger, alpha * weight, input.nowMs);
      alpha = clamp01(Math.min(alpha, slewLimit(entry.shown, allowed, dtMs, true) / weight));
      // What is remembered is what is really on screen: after shrinking, growing again is a rise like any other.
      entry.shown = alpha * weight;
      if (!entry.gate.permitted) entry.gate.trough = Math.min(entry.gate.trough, entry.shown);
    } else entry.shown = alpha * Math.max(0.001, flashWeight(coverage(item, scale)));

    // Overlays are layers of their own: they keep moving while the video is paused. Speed 0 holds one still.
    // Tempo-synchronised playback (lib/mediaSync.ts) replaces the manual speed only when a mode other than Free is in force; with
    // the default, nothing here changes. The audio links on speed still multiply whatever speed results.
    let rate = item.speed * now.speed;
    const sync = resolveSync([input.syncGlobal, item.sync]);
    if (sync.mode !== 'free') {
      const media = input.media?.(item) ?? { durationSec: 0, kind: item.kind === 'video' ? 'video' as const : item.kind === 'generator' ? 'generator' as const : 'animation' as const };
      const sctx = { engineBpm: input.bpm, anchorMs: input.beatAnchorMs, nowMs: input.nowMs, beatsPerBar: 4, hasTempo: input.hasTempo !== false, durationSec: media.durationSec, manualRate: item.speed, audioLevel: input.levels ? input.levels.level : null, flashSafety: safe, kind: media.kind };
      const wanted = targetRate(sync, sctx);
      const following = wanted.status === 'locked' || wanted.status === 'limited' || wanted.status === 'manual' || wanted.status === 'audio';
      entry.syncRate = stepRate(entry.syncRate ?? wanted.rate, wanted.rate, dtMs, sync.smoothing);
      let followed = entry.syncRate;
      if (following && wanted.loop && sync.downbeat && media.durationSec > 0) {
        const plan = phasePlan(wanted.loop!, sctx, sync, wanted.loopSec ?? 0, entry.phase, entry.lastSeekMs, true);
        if (sync.phaseCorrect) followed *= 1 + plan.trim;
        // The first moment on screen starts on the downbeat; after that only a gross error is corrected by a jump, at most every two seconds.
        if (entry.phase === 0 || plan.seekTo !== null) { entry.phase = plan.desiredSec; entry.lastSeekMs = input.nowMs; }
      }
      rate = (following ? followed : item.speed) * now.speed;
    } else entry.syncRate = undefined;
    if (definition) { const cap = maxClockRate(definition, item.params ?? {}); rate = Math.sign(rate || 1) * Math.min(Math.abs(rate), cap); }
    entry.phase += (dtMs / 1000) * rate;

    // Edge and border links. They follow the same safety rules as brightness: with flash safety on a border may brighten and
    // move only a little and its colour may turn only a little; while the effect chain strobes, it holds still.
    let fx: EdgeBorderFx | undefined;
    if (item.edge || item.border) {
      const mine = (v: Values): EdgeBorderFx => ({ thickness: v.borderThickness, opacity: v.borderOpacity, glow: v.glowIntensity, glowRadius: v.glowRadius, speed: v.borderSpeed, feather: v.edgeFeather, hue: v.borderHue });
      let applied = mine(now);
      if (safe) applied = safeFx(applied, mine(quiet));
      if (safe && input.strobing) applied = { ...applied, opacity: Math.min(applied.opacity, mine(rest).opacity), glow: Math.min(applied.glow, mine(rest).glow), hue: 0 };
      if ((Object.keys(NEUTRAL_FX) as (keyof EdgeBorderFx)[]).some((k) => Math.abs(applied[k] - NEUTRAL_FX[k]) > 1e-3)) fx = applied;
    }

    live[id] = {
      alpha: input.control.bypass ? 0 : alpha,
      still: clamp01(stillOpacity * entry.presence * input.control.intensity),
      scale, dx: now.x, dy: now.y, rotation: now.rotation, phase: entry.phase, rate, energy: clamp01(now.energy),
      ...(fx ? { fx } : {}),
    };
  }

  // Forget overlays that have been gone for a while; a quick overlay switched back on keeps its place in its animation.
  const gone = [...memory.entries].filter(([id, e]) => !present.has(id) && e.presence === 0 && e.goneAtMs !== null).sort((a, b) => a[1].goneAtMs! - b[1].goneAtMs!);
  for (const [i, [id, entry]] of gone.entries()) if (input.nowMs - entry.goneAtMs! > REMEMBER_MS || memory.entries.size - i > MAX_REMEMBERED) memory.entries.delete(id);

  let spectrum: number[] | null = null;
  if (spectrumNeeded && input.levels) {
    const raw = input.levels.spectrum;
    // With flash safety on the bars cannot jump the full height faster than the brightness limiter allows.
    memory.spectrum = raw.map((v, i) => (safe ? slewLimit(memory.spectrum[i] ?? 0, v, dtMs, true) : v));
    spectrum = memory.spectrum.map((v) => Math.round(v * 1000) / 1000);
  } else memory.spectrum = [];

  return { atMs: input.nowMs, live, leaving, spectrum, beat: input.levels?.beat ?? 0 };
}

/** A window that has stopped hearing from the workstation keeps the look moving but drops everything that can flash. */
export const OVERLAY_STALE_MS = 600;
export function holdOverlay(live: OverlayLive, frameAtMs: number, nowMs: number): OverlayLive {
  const age = Math.max(0, nowMs - frameAtMs);
  const phase = live.phase + (live.rate * age) / 1000;
  if (age <= OVERLAY_STALE_MS) return { ...live, phase };
  // A silent workstation: edge and border links drop out with the other audio movement.
  const { fx: _gone, ...held } = live;
  return { ...held, phase, alpha: Math.min(live.alpha, live.still), scale: 1, dx: 0, dy: 0, rotation: 0 };
}

export const overlayStale = (frame: OverlayFrame, nowMs: number): boolean => nowMs - frame.atMs > OVERLAY_STALE_MS;
