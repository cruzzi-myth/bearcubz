// The Show Builder's hands (Stage J): turns a cue's scene and a timed event into actions on the app, through a small host interface (so the rules
// here can be tested without a browser). It owns the rules, not the pictures:
//  - every event kind and every scene part is performed or reported as "not applied" with a reason, never silently skipped;
//  - an event fires at most once per entry into its cue (pause, resume, seek, loop and recovery cannot double it);
//  - events on the musical grid wait for the next beat, bar or phrase line when the timing is verified, otherwise fire on the clock and say so;
//  - what the show touches is remembered, so it only ever removes what it added, and a cue change takes its own overlays away, not the operator's;
//  - a show has its OWN scheduled blackout state: it can turn that on and off, but the host offers no way to touch the operator's emergency blackout, flash safety
//    or the emergency bypass. The picture is dark while either blackout is on. A jump, restart, loop lap or recovery puts the scheduled blackout back to what the
//    timeline says it should be at that moment (see `reconcileBlackout`);
//  - what was held back (hybrid mode, a hand on the controls) is released as the LATEST state per thing, never as a burst of every obsolete step.
import type { Cue, CustomScene, ShowEvent, TimedEvent } from '../lib/showTimeline.ts';

/** `phraseAnchorMs`: where the current phrase began, known only from Link's own beat count; without it a phrase is counted from `anchorMs`. */
export type Beat = { bpm: number; anchorMs: number; phraseAnchorMs?: number; verified: boolean };
export type Quantum = 'now' | 'beat' | 'bar' | 'phrase';
/** What the app lets a show do. Each returns whether it was applied (false = could not, with the reason logged by the performer). */
export interface ShowHost {
  now(): number;
  beat(): Beat;
  log(text: string): void;
  currentPresetId(): string | null;
  selectPreset(id: string): boolean;
  setVariation(presetId: string, variationId: string): Promise<boolean> | boolean;
  recallLook(id: string, when: 'now' | 'beat' | 'bar', fadeSec: number): boolean;
  applyAtmosphere(name: string, fadeSec: number): { ok: boolean; why?: string };
  loadChain(name: string): boolean;
  /** Adds an effect (native or imported) by its id; returns its rack key or null (unknown, or over a limit). */
  addEffect(effectId: string, params?: Record<string, number>): string | null;
  /** `key` is what addEffect returned. */
  removeEffect(key: string): boolean;
  /** `keyOrId`: the key of an effect the show added, or an effect id (the first effect with that id). `value` is 0..1 and is scaled to the parameter's own range by the host. */
  setEffectParam(keyOrId: string, param: string, value: number): boolean;
  /** Puts a saved overlay configuration on the picture; returns the ids it created, or null when it is not in the library. */
  addOverlayConfig(configId: string): string[] | null;
  removeOverlays(ids: string[]): void;
  setLayer(id: 'L1' | 'L3' | 'L5', patch: { visible?: boolean; opacity?: number }): void;
  setBackdrop(name: string): boolean;
  setForegroundStyle(style: string): boolean;
  applyProfile(id: string): boolean;
  setRate(rate: number): void;
  setCrossfade(sec: number): void;
  blackoutOn(): boolean;
  setBlackout(on: boolean): void;
  setDirector(mode: string): boolean;
}

const GRID_BEATS: Record<'beat' | 'bar' | 'phrase', number> = { beat: 1, bar: 4, phrase: 16 };
/** Events held for a line on the grid are dropped (and logged) if they have waited longer than this: a stale step must not fire late. */
export const MAX_WAIT_MS = 8000;
/** Held-back events older than this when released are dropped as obsolete. */
export const MAX_HELD_AGE_MS = 60_000;
const EXCLUSIVE = new Set(['variation', 'atmosphere', 'look', 'profile', 'transition', 'blackout', 'director', 'background', 'foreground', 'speed']);
const key = (e: ShowEvent): string => (EXCLUSIVE.has(e.kind) ? e.kind : `${e.kind}:${e.target}`);
const exits = (e: ShowEvent): boolean => e.action === 'exit' || e.action === 'off';

export class ShowPerformer {
  private fired = new Set<string>();
  private waiting: { event: ShowEvent; dueMs: number; since: number; label: string }[] = [];
  /** Overlay ids this show put on the picture, by the configuration they came from. */
  private overlaysBy = new Map<string, string[]>();
  private effectsAdded = new Map<string, string>();
  /** True once an event in this show asked for the Director: until then the Director holds still while a show is playing. */
  directorAllowed = false;
  private host: ShowHost;
  constructor(host: ShowHost) { this.host = host; }

  // ------------------------------------------------------------- scenes
  /** Entering a cue (from the clock, Next, Previous, a jump, a loop or recovery): events of the cue may fire again from here. */
  enterCue(cue: Cue, opts: { quantum?: Quantum } = {}): void {
    this.fired.clear(); this.waiting = [];
    const h = this.host; h.log(`cue: ${cue.name}`);
    const c = cue.config;
    const scene: CustomScene | null = c.mode === 'custom' ? c.scene : null;
    this.releaseOwnOverlays(); // a cue's overlays are its own; the next cue takes them away first
    if (scene?.crossfadeSec !== undefined) h.setCrossfade(scene.crossfadeSec);
    const presetId = cue.presetId ?? scene?.cinematicId; const variationId = cue.variationId ?? scene?.variationId;
    if (presetId && variationId) this.variation(presetId, variationId); else if (presetId && presetId !== h.currentPresetId()) { if (!h.selectPreset(presetId)) h.log(`  cinematic “${presetId}” could not be selected (not in the library or not playable)`); } else if (presetId) { /* already on it */ }
    if (c.mode === 'look') { if (!h.recallLook(c.lookId, opts.quantum === 'bar' || opts.quantum === 'beat' ? opts.quantum : 'now', scene?.crossfadeSec ?? 2)) h.log(`  saved look “${c.lookId}” is not in this library`); }
    if (!scene) return;
    if (scene.background) { if (!h.setBackdrop(scene.background)) h.log(`  background “${scene.background}” is not one this version knows`); }
    if (scene.foreground) { if (!h.setForegroundStyle(scene.foreground)) h.log(`  foreground style “${scene.foreground}” is not one this version knows`); }
    if (scene.branding) h.setLayer('L5', { visible: scene.branding !== 'off' });
    for (const a of scene.atmospheres.slice(0, 1)) { const r = h.applyAtmosphere(a, scene.crossfadeSec ?? 2); if (!r.ok) h.log(`  ${r.why ?? `atmosphere “${a}” could not be applied`}`); }
    for (const f of scene.effects.slice(0, 1)) if (!h.loadChain(f)) h.log(`  FX chain “${f}” is not saved here`);
    for (const x of scene.externalEffects) this.effect(x, 'on');
    for (const o of scene.overlays) this.overlay(o, 'enter');
    if (scene.profileId && !h.applyProfile(scene.profileId)) h.log(`  performance profile “${scene.profileId}” is not here`);
    if (scene.rate !== undefined) h.setRate(scene.rate);
  }
  private variation(presetId: string, variationId: string): void {
    const r = this.host.setVariation(presetId, variationId);
    void Promise.resolve(r).then((ok) => { if (!ok) this.host.log(`  variation “${variationId}” of “${presetId}” could not be played`); });
  }
  private releaseOwnOverlays(): void { for (const ids of this.overlaysBy.values()) this.host.removeOverlays(ids); this.overlaysBy.clear(); }

  // ------------------------------------------------------------- events
  /** Queue what fell due. `held` events (hybrid mode with a hand on the controls) come back later through release(). */
  due(events: readonly TimedEvent[]): void {
    for (const te of events) {
      const e = te.event; const id = e.id;
      if (this.fired.has(id)) continue; this.fired.add(id);
      const q = quantumOf(e);
      if (q === 'now') { this.perform(e, 'on the clock'); continue; }
      const b = this.host.beat();
      if (!b.verified) { this.perform(e, `on the clock (no verified tempo for the ${q} line)`); continue; }
      const now = this.host.now(); this.waiting.push({ event: e, dueMs: nextLine(now, b, q, e.time.grid?.count ?? 1), since: now, label: q });
    }
  }
  /** Called every tick: fires what has reached its line on the grid, drops what waited too long. */
  tick(): void {
    if (!this.waiting.length) return;
    const now = this.host.now(); const keep: typeof this.waiting = []; const go: typeof this.waiting = [];
    for (const w of this.waiting) { if (now - w.since > MAX_WAIT_MS) this.host.log(`  ${w.event.kind} ${w.event.action} ${w.event.target}: dropped (waited more than ${MAX_WAIT_MS / 1000} s for the ${w.label} line)`); else if (now >= w.dueMs) go.push(w); else keep.push(w); }
    this.waiting = keep;
    for (const w of go) this.perform(w.event, `on the ${w.label}`);
  }
  /** Releasing what was held back: only the latest word per thing, and nothing that is too old. */
  release(held: readonly TimedEvent[], nowShowSec: number): { applied: number; dropped: number } {
    const latest = new Map<string, TimedEvent>(); let dropped = 0;
    for (const te of held) { if (nowShowSec - te.atShowSec > MAX_HELD_AGE_MS / 1000) { dropped += 1; continue; } const k = key(te.event); if (latest.has(k)) dropped += 1; latest.set(k, te); }
    // Latest word per thing: an overlay that came and went while held is simply not shown (its 'exit' is the latest word and finds nothing to remove).
    for (const te of latest.values()) { this.fired.add(te.event.id); this.perform(te.event, 'released after being held back'); }
    if (dropped) this.host.log(`  ${dropped} held-back step${dropped === 1 ? '' : 's'} dropped as obsolete (only the latest of each kind was applied)`);
    return { applied: latest.size, dropped };
  }
  /** After a seek or recovery: put on screen what the events up to that moment left on. Nothing is fired as an event. */
  restore(active: Record<string, number>): void {
    this.waiting = []; this.reconcileBlackout(active);
    for (const [k, value] of Object.entries(active)) {
      const i = k.indexOf(':'); const kind = k.slice(0, i); const target = k.slice(i + 1);
      this.perform({ id: `restore-${k}`, kind: kind as ShowEvent['kind'], time: { atSec: 0 }, action: value === 1 ? 'enter' : 'set', target, value, enabled: true }, 'restored after a jump');
    }
  }
  /** Stop, seek and a new cue drop what was waiting for a line on the grid: it belonged to a moment that is gone. */
  cancelWaiting(): number { const n = this.waiting.length; this.waiting = []; return n; }
  /** Pause: what was about to fire on a line fires now rather than being lost. */
  flush(): void { const w = this.waiting; this.waiting = []; for (const x of w) this.perform(x.event, 'on pause'); }
  /** Stop: put back what the show added (its overlays and effects) and let go of the blackout it set. */
  finish(): void { this.releaseOwnOverlays(); for (const key of this.effectsAdded.values()) this.host.removeEffect(key); this.effectsAdded.clear(); this.waiting = []; this.fired.clear(); this.host.setBlackout(false); this.directorAllowed = false; }
  /** After a jump, a restart, a loop lap or a recovery: the scheduled blackout is on only if the timeline has it on at this moment (events before this cue are not replayed). */
  reconcileBlackout(active: Record<string, number>): void { this.host.setBlackout(Object.keys(active).some((k) => k.startsWith('blackout:'))); }

  // ------------------------------------------------------------- one event
  perform(e: ShowEvent, how: string): void {
    const h = this.host; const say = (ok: boolean, what: string) => h.log(`${e.kind} ${e.action} ${e.target || ''}`.trim() + `: ${ok ? what : `not applied (${what})`} [${how}]`);
    const fade = e.fadeSec ?? 2;
    switch (e.kind) {
      case 'look': say(h.recallLook(e.target, e.time.grid?.unit === 'bar' ? 'bar' : e.time.grid?.unit === 'beat' ? 'beat' : 'now', fade), 'saved look recalled'); break;
      case 'atmosphere': { const r = h.applyAtmosphere(e.target, fade); say(r.ok, r.why ?? 'applied'); break; }
      case 'variation': { const [preset, variation] = e.target.includes('/') ? e.target.split('/') : [h.currentPresetId() ?? '', e.target]; if (!preset || !variation) say(false, 'no cinematic is playing and the target names none'); else { this.variation(preset, variation); say(true, 'variation selected'); } break; }
      case 'overlay': say(this.overlay(e.target, exits(e) ? 'exit' : 'enter'), exits(e) ? 'removed' : 'placed'); break;
      case 'branding': { if (e.action === 'set' || e.action === 'fade') h.setLayer('L5', { visible: true, opacity: e.value ?? 0.8 }); else h.setLayer('L5', { visible: !exits(e) }); say(true, 'branding layer set'); break; }
      case 'background': { if (e.action === 'set' || e.action === 'fade') { h.setLayer('L1', { opacity: e.value ?? 1 }); say(true, 'background opacity set'); } else say(h.setBackdrop(e.target), 'background changed'); break; }
      case 'foreground': { if (e.action === 'set' || e.action === 'fade') { h.setLayer('L3', { visible: true, opacity: e.value ?? 0.8 }); say(true, 'foreground opacity set'); } else if (exits(e)) { h.setLayer('L3', { visible: false }); say(true, 'foreground hidden'); } else { h.setLayer('L3', { visible: true }); say(h.setForegroundStyle(e.target), 'foreground style set'); } break; }
      case 'fx': say(this.effect(e.target, exits(e) ? 'off' : 'on', e.value) || (!exits(e) && h.loadChain(e.target)), exits(e) ? 'effect removed' : 'effect or chain on'); break;
      case 'param': { const [id, param] = e.target.split('.'); say(Boolean(id && param) && h.setEffectParam(this.keyFor(id), param, e.value ?? 0), 'parameter set'); break; }
      case 'profile': say(h.applyProfile(e.target), 'profile applied'); break;
      case 'speed': h.setRate(0.25 + (e.value ?? 0.5) * 1.75); say(true, `playback speed ${(0.25 + (e.value ?? 0.5) * 1.75).toFixed(2)}×`); break;
      case 'transition': h.setCrossfade((e.value ?? 0.1) * 20); say(true, `crossfade ${((e.value ?? 0.1) * 20).toFixed(1)} s`); break;
      case 'blackout': {
        h.setBlackout(!exits(e)); say(true, exits(e) ? 'scheduled blackout off (the operator\'s own blackout is not touched)' : 'scheduled blackout on');
        break;
      }
      case 'director': { const mode = exits(e) ? 'off' : (['manual', 'assisted', 'hybrid', 'automatic'].includes(e.target) ? e.target : 'assisted'); this.directorAllowed = mode !== 'off'; say(h.setDirector(mode), `Director ${mode}`); break; }
    }
  }
  private overlay(configId: string, action: 'enter' | 'exit'): boolean {
    if (action === 'exit') { if (configId === 'all') { this.releaseOwnOverlays(); return true; } const ids = this.overlaysBy.get(configId); if (!ids) return false; this.host.removeOverlays(ids); this.overlaysBy.delete(configId); return true; }
    if (this.overlaysBy.has(configId)) return true;
    const ids = this.host.addOverlayConfig(configId); if (!ids) return false; this.overlaysBy.set(configId, ids); return true;
  }
  private effect(effectId: string, action: 'on' | 'off', value?: number): boolean {
    if (action === 'off') { const key = this.effectsAdded.get(effectId); if (!key) return false; this.effectsAdded.delete(effectId); return this.host.removeEffect(key); } // only what the show added
    if (this.effectsAdded.has(effectId)) return true;
    const key = this.host.addEffect(effectId, value === undefined ? undefined : { intensity: value });
    if (key) this.effectsAdded.set(effectId, key); return Boolean(key);
  }
  /** The key of an effect this show added, or the id itself (the host then finds the first effect with that id). */
  private keyFor(effectId: string): string { return this.effectsAdded.get(effectId) ?? effectId; }
}

function quantumOf(e: ShowEvent): Quantum { const g = e.time.grid; return g && g.unit ? g.unit : 'now'; }
/** The next line on the grid (counted from the tempo anchor). `count` lines further for count > 1. */
export function nextLine(nowMs: number, b: Beat, q: 'beat' | 'bar' | 'phrase', count = 1): number {
  const beatMs = 60_000 / b.bpm; const span = GRID_BEATS[q] * beatMs; const origin = q === 'phrase' && b.phraseAnchorMs !== undefined ? b.phraseAnchorMs : b.anchorMs; const since = nowMs - origin;
  const n = Math.floor(since / span) + 1; return origin + (n + Math.max(0, Math.round(count) - 1)) * span;
}
