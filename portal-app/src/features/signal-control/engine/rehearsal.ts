// Off-air visual rehearsal (Stage J.6). A SHADOW program: it starts from a copy of what is on air, runs a show (or one cue) against its own state with the
// same performer rules the live show uses, resolves its own effect and overlay frames with its own memory and flash governor, and sends the picture to a
// separate rehearsal window over a separate BroadcastChannel. It has no access to the live program, the live rack, the live projector or the live channel:
// the only things it reads are a starting copy and the saved library (read-only), and the only place it writes is its own channel. Closing it changes nothing.
// What a rehearsal does NOT preview: the audio modulation matrix and MIDI values (the rehearsal uses the live audio levels for reactive layers only),
// the Director, and anything that needs the operator's hands. It says so in its log.
import { scopedName } from '../lib/accountScope';
import type { AudioLevels } from '../lib/analysis';
import type { ChannelMessage, HostMessage, MediaClock, ProgramState } from '../lib/syncProtocol';
import type { AtmosphereConfig } from '../fx/atmosphere';
import { transitionRacks } from '../fx/atmosphere';
import { newResolveMemory, resolveFrame, EMPTY_FRAME, type FxFrame } from '../fx/resolve';
import { addEffect as addRackEffect, normalizeRack, patchEffect, removeEffect, type FxRack } from '../fx/rack';
import { effectById } from '../fx/registry';
import { EMPTY_OVERLAY_FRAME, newOverlayResolveMemory, resolveOverlayFrame, type OverlayFrame } from '../lib/overlayResolve';
import type { OverlayItem } from '../lib/graphics';
import type { OverlayConfig } from '../lib/overlayAssets';
import type { RecallPlan } from '../lib/visualConfig';
import type { Layer, LayerConfig, LayerId } from '../lib/layers';
import { MAX_OVERLAYS } from '../lib/graphics';
import { advance, jump, next as nextCue, previous as previousCue, newRunner, pause, resume, setMode, start, stop, summarize, type Runner, type RunMode, type Summary } from '../lib/showRunner';
import { stateAt, type Show } from '../lib/showTimeline';
import { ShowPerformer, type ShowHost } from './showPerformer';

export type RehearsalDeps = {
  /** The channel's plain name; the account is added where it is opened. */
  channelName: string;
  hostId: string;
  /** A COPY of the live program, taken when the rehearsal starts. */
  liveProgram: () => ProgramState;
  liveRack: () => FxRack;
  levels: () => AudioLevels | null;
  /** The palette of a preset, for effects that follow it. */
  palette: (presetId: string | null) => readonly string[];
  media: { key(presetId: string): string; revision(presetId: string): number; hasVariation(presetId: string, variationId: string): boolean; durationSec(presetId: string, variationId: string): number; ready(presetId: string): boolean; sessionFile(presetId: string): Blob | null };
  lookPlan: (id: string) => RecallPlan | null;
  savedRack: (name: string) => unknown;
  atmosphere: (name: string) => AtmosphereConfig | undefined;
  overlayConfig: (id: string) => OverlayConfig | undefined;
  profileKnown: (id: string) => boolean;
  /** Whether the tempo the live app reads is trustworthy (for grid-quantised events). */
  tempoVerified: () => boolean;
  now?: () => number;
};
export type RehearsalView = { state: 'off' | 'idle' | 'playing' | 'paused'; windowSeen: boolean; summary: Summary | null; speed: number; mode: RunMode; log: string[]; cueOnly: boolean };
export const OFF_VIEW: RehearsalView = { state: 'off', windowSeen: false, summary: null, speed: 1, mode: 'automatic', log: [], cueOnly: false };

export class Rehearsal {
  private d: RehearsalDeps; private now: () => number;
  private channel: BroadcastChannel | null = null;
  private program: ProgramState | null = null; private rack: FxRack | null = null;
  private fxMemory = newResolveMemory(); private overlayMemory = newOverlayResolveMemory();
  private fx: FxFrame = EMPTY_FRAME; private overlays: OverlayFrame = EMPTY_OVERLAY_FRAME;
  private performer: ShowPerformer; private show: Show | null = null; private runner: Runner = newRunner();
  private seq = 0; private lastTick = 0; private virtualMs = 0; private clockStart = 0; private lastShowAt = 0;
  private cueOnlyIndex: number | null = null; private speed = 1; private log: string[] = []; private seenAt = 0; private anchor = 0;
  onChange: () => void = () => undefined;
  constructor(deps: RehearsalDeps) { this.d = deps; this.now = deps.now ?? (() => Date.now()); this.performer = new ShowPerformer(this.host()); }

  view(): RehearsalView {
    const s = this.show && this.program ? summarize(this.show, this.runner) : null;
    return { state: this.program ? (this.runner.state === 'playing' ? 'playing' : this.runner.state === 'paused' ? 'paused' : 'idle') : 'off', windowSeen: this.now() - this.seenAt < 4000, summary: s, speed: this.speed, mode: this.runner.mode, log: this.log, cueOnly: this.cueOnlyIndex !== null };
  }
  private say(text: string): void { this.log = [`${new Date().toLocaleTimeString()} ${text}`, ...this.log].slice(0, 60); this.onChange(); }

  /** Opens the channel and takes a copy of the live program to start from. Nothing is sent to the live projector. */
  open(): void {
    if (this.channel) return;
    this.channel = new BroadcastChannel(scopedName(this.d.channelName));
    this.channel.onmessage = (e: MessageEvent<ChannelMessage>) => { const m = e.data; if (m.from === 'output') { this.seenAt = this.now(); if (m.type === 'hello') this.sendShow(true); } };
    this.program = { ...structuredClone(this.d.liveProgram()), blackout: false, showBlackout: false, fxBypass: false }; this.rack = structuredClone(this.d.liveRack());
    this.fxMemory = newResolveMemory(); this.overlayMemory = newOverlayResolveMemory(); this.clockStart = this.now(); this.anchor = this.now();
    this.say('rehearsal started from a copy of what is on air; the live projector is not touched');
  }
  close(): void {
    this.performer.finish(); this.post({ from: 'host', type: 'bye', hostId: this.d.hostId }); this.channel?.close(); this.channel = null; this.program = null; this.rack = null; this.runner = newRunner(); this.show = null; this.cueOnlyIndex = null; this.onChange();
  }
  private post(m: HostMessage): void { try { this.channel?.postMessage(m); } catch { /* closing */ } }

  // -------------------------------------------------------------- transport
  /** Plays `show` from cue `from` (the whole show, or just that one cue when `cueOnly`). */
  play(show: Show, from = 0, cueOnly = false, mode: RunMode = 'automatic'): void {
    this.open(); this.show = show; this.cueOnlyIndex = cueOnly ? from : null; this.performer.finish();
    this.program = { ...structuredClone(this.d.liveProgram()), blackout: false, showBlackout: false, fxBypass: false }; this.rack = structuredClone(this.d.liveRack()); this.fxMemory = newResolveMemory(); this.overlayMemory = newOverlayResolveMemory();
    this.virtualMs = this.now(); this.anchor = this.now(); this.lastTick = 0;
    const s = start(show, setMode({ ...newRunner(), loopCue: cueOnly }, mode), from); this.runner = s.runner;
    for (const i of s.entered) this.enter(i);
    this.say(cueOnly ? `rehearsing cue ${from + 1} only (looping)` : `rehearsing the show from cue ${from + 1}`); this.sendShow(true);
  }
  pauseRehearsal(): void { this.performer.flush(); this.runner = pause(this.runner); this.onChange(); }
  resumeRehearsal(): void { this.runner = resume(this.runner); this.lastTick = 0; this.onChange(); }
  stopRehearsal(): void { this.performer.finish(); this.runner = stop(this.runner); this.say('stopped'); }
  nextRehearsal(): void { if (!this.show) return; this.go(nextCue(this.show, this.runner)); }
  previousRehearsal(): void { if (!this.show) return; this.go(previousCue(this.show, this.runner)); }
  jumpRehearsal(i: number): void { if (!this.show) return; this.go(jump(this.show, this.runner, i)); }
  setSpeed(x: number): void { this.speed = [0.5, 1, 2, 4].includes(x) ? x : 1; this.onChange(); }
  private go(step: ReturnType<typeof jump>): void { this.runner = step.runner; this.performer.cancelWaiting(); if (this.show) this.performer.reconcileBlackout(stateAt(this.show, this.runner.t)?.active ?? {}); for (const i of step.entered) this.enter(i); this.onChange(); }
  private enter(i: number): void { const cue = this.show?.cues[i]; if (cue) this.performer.enterCue(cue, { quantum: 'now' }); }

  /** Called about 30 times a second by the app's ticker. */
  tick(): void {
    if (!this.channel || !this.program || !this.rack) return;
    const t = this.now(); const dt = this.lastTick ? (t - this.lastTick) / 1000 : 0; this.lastTick = t;
    if (this.show && this.runner.state === 'playing' && dt > 0) {
      this.virtualMs += dt * 1000 * this.speed;
      const step = advance(this.show, this.runner, dt * this.speed); this.runner = step.runner;
      for (const i of step.entered) this.enter(i);
      this.performer.due(step.events); this.performer.tick();
      if (step.wrapped) this.performer.reconcileBlackout(stateAt(this.show, step.runner.t)?.active ?? {});
      if (step.ended) { this.say('the show ended'); this.performer.finish(); }
      if (step.waiting) this.say('the cue is over: waiting for Next');
    }
    const p = this.program; const levels = this.d.levels(); const l4 = p.layers.find((l) => l.id === 'L4');
    this.fx = resolveFrame({ rack: this.rack, bypass: p.fxBypass, strobeArmed: false, flashSafety: p.reactive.flashSafety, audioDepth: p.reactive.intensity, levels, playing: true, bpm: p.bpm, beatAnchorMs: this.anchor, palette: this.d.palette(p.presetId), wantGlow: l4?.visible && l4.config.bassGlow && levels ? levels.bass * p.reactive.intensity : 0, wantPulse: 0, nowMs: t, held: new Set(), fired: new Map() }, this.fxMemory);
    this.overlays = resolveOverlayFrame({ items: p.overlays, control: p.overlayControl, flashSafety: p.reactive.flashSafety, audioDepth: p.reactive.intensity, levels, bpm: p.bpm, beatAnchorMs: this.anchor, manual: 0, fadeSec: 0.25, strobing: this.fx.strobing, nowMs: t }, this.overlayMemory, this.fxMemory.flash);
    this.post({ from: 'host', type: 'levels', hostId: this.d.hostId, levels, fx: this.fx, overlays: this.overlays });
    if (t - this.lastShowAt > 500) { this.lastShowAt = t; this.sendShow(false); this.onChange(); }
  }

  private clock(): MediaClock {
    const p = this.program!; const id = p.presetId; const dur = id ? this.d.media.durationSec(id, p.variationId) : 0; const t = this.now();
    const elapsed = ((t - this.clockStart) / 1000) * (p.rate || 1);
    return { presetId: id, timeSec: dur > 0 ? elapsed % dur : elapsed, atMs: t, playing: p.playing, durationSec: dur, rate: p.rate || 1, periodSec: dur, fading: false };
  }
  private sendShow(withFile: boolean): void {
    if (!this.program) return; const id = this.program.presetId; const file = withFile && id ? this.d.media.sessionFile(id) : null;
    this.post({ from: 'host', type: 'show', hostId: this.d.hostId, seq: ++this.seq, program: this.program, clock: this.clock(), ...(file && id ? { sessionFile: { presetId: id, variationId: this.program.variationId, file } } : {}) });
  }
  private patch(p: Partial<ProgramState>): void { if (this.program) { this.program = { ...this.program, ...p }; this.sendShow(false); } }
  private layer(id: LayerId, patch: Partial<Pick<Layer, 'visible' | 'opacity'>>): void { if (this.program) this.patch({ layers: this.program.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }); }
  private layerConfig(id: LayerId, patch: Partial<LayerConfig>): void { if (this.program) this.patch({ layers: this.program.layers.map((l) => (l.id === id ? { ...l, config: { ...l.config, ...patch } } : l)) }); }
  private editRack(f: (r: FxRack) => FxRack): void { if (this.rack) this.rack = f(this.rack); }

  /** The performer's view of the world: this shadow state and nothing else. No method here can reach the live app, flash safety or the bypass. */
  private host(): ShowHost {
    const d = this.d;
    return {
      now: () => (this.show && this.runner.state !== 'stopped' ? this.virtualMs : this.now()),
      beat: () => ({ bpm: this.program?.bpm ?? 120, anchorMs: this.anchor, verified: d.tempoVerified() }),
      log: (t) => this.say(t),
      currentPresetId: () => this.program?.presetId ?? null,
      selectPreset: (id) => {
        if (!d.media.ready(id)) return false;
        const sec = this.program?.transitionSec ?? 2; const variationId = d.media.key(id); this.clockStart = this.now();
        this.patch({ presetId: id, variationId, mediaRevision: d.media.revision(id), transitionSec: sec, transitionType: sec > 0 ? 'crossfade' : 'cut' }); this.sendShow(true); return true;
      },
      setVariation: (presetId, variationId) => {
        if (!d.media.hasVariation(presetId, variationId)) return false;
        this.clockStart = this.now(); this.patch({ presetId, variationId, mediaRevision: d.media.revision(presetId), transitionType: (this.program?.transitionSec ?? 0) > 0 ? 'crossfade' : 'cut' }); this.sendShow(true); return true; // a shadow choice only: the library's active variation is not changed
      },
      recallLook: (id) => {
        const plan = d.lookPlan(id); if (!plan || !this.program) return false;
        for (const step of plan.steps) {
          if (step.kind === 'cinematic') { if (d.media.ready(step.presetId)) this.patch({ presetId: step.presetId, variationId: d.media.key(step.presetId), mediaRevision: d.media.revision(step.presetId) }); }
          else if (step.kind === 'layers') this.patch({ layers: this.program.layers.map((l) => step.layers.find((s) => s.id === l.id) ? { ...l, ...step.layers.find((s) => s.id === l.id)! } : l) });
          else if (step.kind === 'fx') this.rack = structuredClone(step.rack);
          else if (step.kind === 'overlays') this.patch({ overlays: step.items.map((o) => ({ ...structuredClone(o), id: `ov-r-${Math.random().toString(36).slice(2, 10)}` })).slice(0, MAX_OVERLAYS) });
          else if (step.kind === 'intensity') this.patch({ intensity: step.value });
          else if (step.kind === 'playback') this.patch({ rate: step.rate });
        }
        return true;
      },
      applyAtmosphere: (name) => {
        const config = d.atmosphere(name); if (!config || !this.rack) return { ok: false, why: `The saved atmosphere “${name}” is no longer there.` };
        const racks = transitionRacks(this.rack, config, 1, true); this.rack = racks[racks.length - 1]; return { ok: true };
      },
      loadChain: (name) => { const saved = d.savedRack(name); if (!saved) return false; this.rack = normalizeRack(saved).rack; return true; },
      addEffect: (id, params) => { if (!effectById(id) || !this.rack) return null; let key: string | null = null; this.editRack((r) => { const x = addRackEffect(r, id, params ?? {}); key = x.key; return x.rack; }); return key; },
      removeEffect: (key) => { this.editRack((r) => removeEffect(r, key)); return true; },
      setEffectParam: (keyOrId, param, value) => {
        const e = this.rack?.effects.find((x) => (x.uid ?? x.id) === keyOrId) ?? this.rack?.effects.find((x) => x.id === keyOrId);
        const def = e && effectById(e.id); const spec = def?.params.find((x) => x.id === param); if (!e || !spec || spec.type !== 'float') return false;
        const lo = spec.min ?? 0; const hi = spec.max ?? 1; this.editRack((r) => patchEffect(r, e.uid ?? e.id, { params: { [param]: lo + Math.min(1, Math.max(0, value)) * (hi - lo) } })); return true;
      },
      addOverlayConfig: (id) => {
        const config = d.overlayConfig(id); if (!config || !this.program) return null;
        const copies: OverlayItem[] = config.items.map((o) => ({ ...structuredClone(o), id: `ov-r-${Math.random().toString(36).slice(2, 10)}` }));
        this.patch({ overlays: [...this.program.overlays, ...copies].slice(0, MAX_OVERLAYS) }); return copies.map((o) => o.id);
      },
      removeOverlays: (ids) => { const set = new Set(ids); if (this.program) this.patch({ overlays: this.program.overlays.filter((o) => !set.has(o.id)) }); },
      setLayer: (id, patch) => this.layer(id, patch),
      setBackdrop: (name) => { if (!/^(black|midnight|violet)$/.test(name)) return false; this.layerConfig('L1', { backdrop: name }); return true; },
      setForegroundStyle: (style) => { if (!['spectrum', 'waveform', 'ring', 'particles'].includes(style)) return false; this.layerConfig('L3', { reactiveStyle: style as NonNullable<LayerConfig['reactiveStyle']> }); return true; },
      applyProfile: (id) => { this.say(`profile “${id}”: audio modulation is not previewed in rehearsal (it is audio-dependent), only checked to exist`); return d.profileKnown(id); },
      setRate: (r) => this.patch({ rate: r }),
      setCrossfade: (sec) => this.patch({ transitionSec: sec }),
      blackoutOn: () => this.program?.showBlackout ?? false,
      setBlackout: (on) => this.patch({ showBlackout: on }),
      setDirector: () => { this.say('the Director is not part of a rehearsal'); return true; },
    };
  }
}
