// The L2 video player. Plays one clip; for a preset change or a loop boundary it briefly runs a second element and
// dissolves it in ON TOP of the first (which stays fully opaque underneath, so the mix never dips toward black),
// then releases the old one. It can also park the NEXT cue on its first frame, so that taking it needs no loading.
// How many elements may exist at once is limited (lib/standby.ts); the loop standby always comes before the next cue.
import { effectiveOverlap, loopAction, loopPeriod, resumePosition, PRELOAD_LEAD_SEC } from '../lib/loopPlan';
import type { LinkHolder } from '../lib/linkLeases';
import { DEFAULT_STANDBY, HEALTH_SETTLE_MS, HEALTH_WINDOW_MS, NO_BACKOFF, backOff, modeAfterBackoff, planStandby, roomForCue, stalled, suffered, type Backoff, type CueState, type Health, type HoldReason, type StandbyMode } from '../lib/standby';

export type DeckStatus = 'empty' | 'loading' | 'playing' | 'paused' | 'ended' | 'stalled' | 'error';

export type DeckReport = {
  presetId: string | null;
  status: DeckStatus;
  timeSec: number;
  durationSec: number;
  periodSec: number;
  fading: boolean;
  loadingPresetId: string | null;
  error: string | null;
  loopCount: number;
  recoveries: number;
  elements: number;
  /** Which exact video is on top ('' until one is). */
  activeKey: string;
  next: { key: string; presetId: string; state: CueState; why: HoldReason; error: string | null } | null;
  /** Playback suffered while a next cue was held, so the limit is lowered for a while; null when it is not. */
  limited: StandbyMode | null;
  /** What was measured when the limit was last lowered. */
  limitedBy: string | null;
  lastSwitch: { key: string; preloaded: boolean; ms: number } | null;
};

export type CueRequest = { presetId: string; key: string };

export type DeckMetrics = { totalFrames: number; droppedFrames: number; presentedFrames: number; maxGapMs: number; gapsOver100: number };

export type DeckSettings = { loop: boolean; overlapSec: number; nativeLoop: boolean };
export type TransitionKind = 'crossfade' | 'cut' | 'dip';

type Slot = { el: HTMLVideoElement; presetId: string; key: string; url: string; released: boolean; priming?: boolean };

const LOAD_TIMEOUT_MS = 20_000;
const STALL_WARN_MS = 3_000;
const STALL_RECOVER_MS = 9_000;
const MAX_RECOVERIES = 3;
const CUE_RETRY_MS = 15_000;

export class VideoDeck {
  private host: HTMLElement;
  private resolveUrl: (presetId: string, fresh: boolean) => Promise<string | null>;
  private onChange: () => void;
  private active: Slot | null = null;
  private outgoing: Slot | null = null;
  private preload: Slot | null = null;
  /** The loop standby between being told to play and its first frame: still a player, and no second one may be made. */
  private starting: Slot | null = null;
  private pending: Slot | null = null;
  private fades: Animation[] = [];
  private baseRate = 1;
  private request = 0;
  private loadingPresetId: string | null = null;
  private playing = false;
  private settings: DeckSettings = { loop: true, overlapSec: 1.5, nativeLoop: false };
  private status: DeckStatus = 'empty';
  private error: string | null = null;
  private loopCount = 0;
  private recoveries = 0;
  private consecutiveFailures = 0;
  private lastTime = -1;
  private lastProgressAt = 0;
  private retired = { totalFrames: 0, droppedFrames: 0 };
  private presented = 0;
  /** Gaps between presented frames while playing in a visible window; reset by seeks, pauses and visibility changes. */
  private lastDisplayAt = -1;
  private maxGapMs = 0;
  private gapsOver100 = 0;
  /** Real stalls of the video on air, for the preloading health check (late callbacks are not stalls). */
  private stalls = 0;
  private lastPresentedFrames = -1;
  private destroyed = false;
  /** The next cue: what was asked for, the element preparing or holding it, and how that went. */
  private wanted: CueRequest | null = null;
  private upcoming: Slot | null = null;
  private cueState: CueState = 'none';
  private cueWhy: HoldReason = null;
  private cueError: string | null = null;
  private cueToken = 0;
  private cueBusy = false;
  private cueRetryAt = 0;
  private mode: StandbyMode = DEFAULT_STANDBY;
  private backoff: Backoff = NO_BACKOFF;
  private health: (Health & { slot: Slot; at: number; heldCue: boolean }) | null = null;
  private healthQuietUntil = 0;
  private lastSwitch: DeckReport['lastSwitch'] = null;
  private limitedBy: string | null = null;
  /** Told which temporary file links this deck's elements use, so that none is released while one still needs it. */
  private links: LinkHolder | null;
  /** The video on air whose loop standby failed to load: no further standby is made for it. */
  private standbyFailedFor: Slot | null = null;

  constructor(host: HTMLElement, resolveUrl: (presetId: string, fresh: boolean) => Promise<string | null>, onChange: () => void, links: LinkHolder | null = null) {
    this.links = links;
    this.host = host;
    this.resolveUrl = resolveUrl;
    this.onChange = onChange;
  }

  /** The operator's intent: should the program be moving? */
  setPlaying(playing: boolean): void {
    if (playing !== this.playing) this.lastDisplayAt = -1;
    this.playing = playing;
    for (const slot of [this.active, this.outgoing]) {
      if (!slot) continue;
      if (playing) { if (!slot.el.ended) void slot.el.play().catch(() => this.noteBlocked()); } else slot.el.pause();
    }
    for (const animation of this.fades) { if (playing) animation.play(); else animation.pause(); }
    this.lastProgressAt = performance.now();
    this.refreshStatus();
  }

  configure(settings: DeckSettings): void {
    this.settings = settings;
    if (!settings.loop || settings.nativeLoop) { this.dropPreload(); this.dropStarting(); }
    if (this.active) this.active.el.loop = settings.loop && this.usesNativeLoop();
  }

  private usesNativeLoop(): boolean {
    return this.settings.nativeLoop || effectiveOverlap(this.active?.el.duration || 0, this.settings.overlapSec) <= 0;
  }

  private noteBlocked(): void {
    this.error = 'The browser blocked playback. Click Play once to allow it.';
    this.playing = false;
    this.refreshStatus();
  }

  private create(presetId: string, url: string, key: string): Slot {
    const el = document.createElement('video');
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    el.disablePictureInPicture = true;
    el.preload = 'auto';
    el.className = 'sc-deck__video';
    // Signed cloud addresses are another origin: without this the effect engine may not read the picture.
    if (/^https?:/i.test(url)) el.crossOrigin = 'anonymous';
    el.style.opacity = '0';
    el.defaultPlaybackRate = this.baseRate;
    const slot: Slot = { el, presetId, key, url, released: false };
    el.addEventListener('error', () => {
      if (slot.released) return;
      if (slot === this.active) void this.recover('The video stopped with a decode or network error.');
      else if (slot === this.upcoming && this.cueState === 'ready') this.failCue('The next video stopped with a decode or network error.');
      else if (slot === this.preload || slot === this.starting) {
        // A loop standby that cannot load must not sit there looking prepared. The pass on air restarts in place.
        console.warn(`[signal-control] the loop standby could not load (${el.error?.code ?? 'unknown'}); this pass will restart in place`);
        this.standbyFailedFor = this.active;
        if (slot === this.preload) this.dropPreload(); else this.dropStarting();
      }
    });
    el.addEventListener('ended', () => { if (!slot.released && slot === this.active) this.handleEnded(); });
    el.addEventListener('playing', () => { if (slot === this.active) this.refreshStatus(); });
    this.host.appendChild(el);
    this.links?.hold(url);
    el.src = url;
    el.playbackRate = this.baseRate;
    return slot;
  }

  private release(slot: Slot | null): void {
    if (!slot || slot.released) return;
    slot.released = true;
    const quality = slot.el.getVideoPlaybackQuality?.();
    if (quality) { this.retired.totalFrames += quality.totalVideoFrames; this.retired.droppedFrames += quality.droppedVideoFrames; }
    slot.el.pause();
    slot.el.removeAttribute('src');
    slot.el.load(); // frees the decoder and the buffered data
    slot.el.remove();
    this.links?.drop(slot.url);
  }

  private waitReady(slot: Slot, startAtSec: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const el = slot.el;
      const finish = (error?: string) => {
        window.clearTimeout(timer);
        el.removeEventListener('loadeddata', onData);
        el.removeEventListener('seeked', onSeeked);
        el.removeEventListener('error', onError);
        if (error) reject(new Error(error)); else resolve();
      };
      const onData = () => {
        if (startAtSec > 0.05 && startAtSec < el.duration) { el.addEventListener('seeked', onSeeked, { once: true }); el.currentTime = startAtSec; } else finish();
      };
      const onSeeked = () => finish();
      const onError = () => finish('This browser could not load or decode the video.');
      const timer = window.setTimeout(() => finish('Timed out while loading the video.'), LOAD_TIMEOUT_MS);
      el.addEventListener('error', onError);
      if (el.readyState >= 2) onData(); else el.addEventListener('loadeddata', onData, { once: true });
    });
  }

  /** Resolves once a decoded frame is on its way to the screen, so a dissolve never starts from an empty element. */
  private firstFrame(slot: Slot): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { window.clearTimeout(timer); resolve(); };
      const timer = window.setTimeout(done, 400);
      slot.el.requestVideoFrameCallback?.(() => done());
    });
  }

  private watchFrames(slot: Slot): void {
    this.lastPresentedFrames = -1; // each element counts its own presented frames
    const count = (_now: number, frame: VideoFrameCallbackMetadata) => {
      if (slot.released) return;
      if (slot === this.active) {
        this.presented += 1;
        if (document.visibilityState !== 'visible') this.lastDisplayAt = -1;
        else {
          if (this.playing && this.lastDisplayAt >= 0 && frame.expectedDisplayTime > this.lastDisplayAt) {
            const gap = frame.expectedDisplayTime - this.lastDisplayAt;
            if (gap > this.maxGapMs) this.maxGapMs = gap;
            if (gap > 100) this.gapsOver100 += 1;
            if (stalled(gap, this.lastPresentedFrames >= 0 ? frame.presentedFrames - this.lastPresentedFrames : 1)) this.stalls += 1;
          }
          this.lastDisplayAt = frame.expectedDisplayTime;
          this.lastPresentedFrames = frame.presentedFrames;
        }
      }
      slot.el.requestVideoFrameCallback?.(count);
    };
    slot.el.requestVideoFrameCallback?.(count);
  }

  /**
   * Switch to another clip. The current picture stays on screen until the next one has a decoded frame; if loading
   * fails, the current picture simply keeps playing.
   */
  async show(presetId: string, options: { transitionSec?: number; transition?: TransitionKind; startAtSec?: number; fresh?: boolean; key?: string } = {}): Promise<boolean> {
    const request = ++this.request;
    const key = options.key ?? presetId;
    const askedAt = performance.now();
    const prepared = !options.fresh && this.upcoming && this.cueState === 'ready' && this.upcoming.key === key ? this.upcoming : null;
    if (prepared) { this.upcoming = null; this.clearCue(); }
    // Make room first. Besides the next cue there will be the picture on air, any video still dissolving out, and the
    // one about to be loaded (a pending load and a loop standby are released below).
    else if (this.upcoming && !roomForCue(this.effectiveMode(), [this.active, this.outgoing].filter(Boolean).length + 1)) this.dropCue('loading');
    if (!this.active) this.lastDisplayAt = -1;
    this.release(this.pending);
    this.pending = null;
    this.dropPreload();
    this.dropStarting();
    this.loadingPresetId = presetId;
    this.error = null;
    if (!this.active) this.status = 'loading';
    this.onChange();
    const fail = (message: string) => {
      if (request !== this.request) return false;
      this.loadingPresetId = null;
      this.error = message;
      if (!this.active) this.status = 'error';
      this.onChange();
      return false;
    };
    let slot: Slot;
    if (prepared) slot = prepared;
    else {
      const url = await this.resolveUrl(presetId, options.fresh ?? false).catch(() => null);
      if (request !== this.request || this.destroyed) return false;
      if (!url) return fail('The media for this preset is not available on this machine.');
      slot = this.create(presetId, url, key);
    }
    this.pending = slot;
    try {
      // A prepared player already has its first frame; it only moves if it has to join part-way through.
      if (!prepared) await this.waitReady(slot, options.startAtSec ?? 0);
      else if ((options.startAtSec ?? 0) > 0.35) await this.seekSlot(slot, options.startAtSec!);
      if (this.playing) await slot.el.play().catch(() => this.noteBlocked());
      if (this.playing) await this.firstFrame(slot);
    } catch (error) {
      this.release(slot);
      if (this.pending === slot) this.pending = null;
      return fail(error instanceof Error ? error.message : 'Could not load the video.');
    }
    if (request !== this.request || this.destroyed) { this.release(slot); return false; }
    this.pending = null;
    this.loadingPresetId = null;
    this.lastSwitch = { key, preloaded: Boolean(prepared), ms: Math.round(performance.now() - askedAt) };
    this.promote(slot, options.transition === 'cut' ? 0 : options.transitionSec ?? 0, options.transition ?? 'crossfade');
    return true;
  }

  private seekSlot(slot: Slot, timeSec: number): Promise<void> {
    return new Promise((resolve) => {
      if (!(timeSec < slot.el.duration)) { resolve(); return; }
      const done = () => { window.clearTimeout(timer); resolve(); };
      const timer = window.setTimeout(done, 1500);
      slot.el.addEventListener('seeked', done, { once: true });
      slot.el.currentTime = timeSec;
    });
  }

  // ------------------------------------------------------------------ the next cue
  setStandbyMode(mode: StandbyMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.backoff = NO_BACKOFF;
    this.reconcileCue();
  }

  /** Ask for this video to be prepared next (null cancels). An earlier request still loading is abandoned. */
  cue(request: CueRequest | null): void {
    if ((request?.key ?? '') === (this.wanted?.key ?? '')) return;
    this.clearCue();
    this.wanted = request;
    this.cueState = request ? 'preparing' : 'none';
    this.reconcileCue();
  }

  /** Is this exact video parked and ready to go on air without any loading? */
  hasPrepared(key: string): boolean {
    return this.upcoming !== null && this.cueState === 'ready' && this.upcoming.key === key;
  }

  /** Try a failed preload again now (for instance when the file has just arrived). */
  retryCue(): void {
    if (this.cueState !== 'unavailable') return;
    this.cueRetryAt = 0;
    this.cueState = 'preparing';
    this.reconcileCue();
  }

  /** Releases the next-cue element and abandons whatever was preparing it. */
  private dropCue(why: HoldReason): void {
    this.cueToken += 1;
    this.cueBusy = false;
    this.release(this.upcoming);
    this.upcoming = null;
    this.cueWhy = why;
  }

  private clearCue(): void {
    this.dropCue(null);
    this.wanted = null;
    this.cueState = 'none';
    this.cueError = null;
    this.cueRetryAt = 0;
  }

  private failCue(message: string): void {
    this.dropCue(null);
    this.cueState = 'unavailable';
    this.cueError = message;
    this.cueRetryAt = performance.now() + CUE_RETRY_MS;
    this.onChange();
  }

  private effectiveMode(): StandbyMode {
    return modeAfterBackoff(this.mode, this.backoff, performance.now());
  }

  private secondsToLoopStandby(): number {
    const el = this.active?.el;
    if (!el || !this.settings.loop || this.usesNativeLoop() || !(el.duration > 0)) return Infinity;
    return el.duration - el.currentTime - effectiveOverlap(el.duration, this.settings.overlapSec) - PRELOAD_LEAD_SEC;
  }

  private reconcileCue(): void {
    const wanted = this.wanted;
    if (!wanted || this.destroyed) return;
    const before = this.cueState;
    if (this.active?.key === wanted.key) { this.dropCue(null); this.cueState = 'ready'; if (before !== 'ready') this.onChange(); return; }
    const toLoop = this.secondsToLoopStandby();
    const plan = planStandby({
      mode: this.effectiveMode(), loading: this.loadingPresetId !== null, fading: this.fades.length > 0,
      loopStandbyNeeded: this.preload !== null || this.starting !== null || (this.playing && toLoop <= 0), secondsToLoopStandby: toLoop, holding: this.upcoming !== null,
    });
    const others = this.countPlayers() - (this.upcoming ? 1 : 0);
    if (plan.hold && !roomForCue(this.effectiveMode(), others)) { plan.hold = false; plan.why = this.fades.length ? 'transition' : 'loading'; }
    if (!plan.hold) {
      if (this.upcoming || this.cueBusy) this.dropCue(plan.why);
      this.cueWhy = plan.why;
      if (this.cueState !== 'unavailable') this.cueState = plan.why === 'off' ? 'off' : 'waiting';
    } else if (!this.upcoming && !this.cueBusy) {
      if (this.cueState === 'unavailable' && performance.now() < this.cueRetryAt) return;
      this.cueWhy = null;
      void this.prepareCue(wanted);
    }
    if (before !== this.cueState) this.onChange();
  }

  private async prepareCue(wanted: CueRequest): Promise<void> {
    const token = ++this.cueToken;
    this.cueBusy = true;
    this.cueState = 'preparing';
    this.cueError = null;
    const stale = () => token !== this.cueToken || this.destroyed;
    try {
      const url = await this.resolveUrl(wanted.presetId, false).catch(() => null);
      if (stale()) return;
      if (!url) { this.failCue('The next video is not available on this machine.'); return; }
      const slot = this.create(wanted.presetId, url, wanted.key);
      this.upcoming = slot;
      await this.waitReady(slot, 0);
      if (stale()) return;
      await this.prime(slot);
      if (stale()) return;
      if (slot.el.readyState < 2) { this.failCue('The next video did not produce a picture.'); return; }
      this.cueBusy = false;
      this.cueState = 'ready';
      this.onChange();
    } catch (error) {
      if (!stale()) this.failCue(error instanceof Error ? error.message : 'The next video could not be loaded.');
    }
  }

  /** If the picture on air starts to suffer while a next-cue player exists, lower the limit for a while. */
  private watchHealth(now: number): void {
    const slot = this.active;
    if (!slot || !this.playing || slot.el.seeking || document.visibilityState !== 'visible' || now < this.healthQuietUntil) { this.health = null; return; }
    const quality = slot.el.getVideoPlaybackQuality?.();
    if (!quality) return;
    const heldCue = this.upcoming !== null;
    // Only the picture on air counts. Adding up other players' lifetime frames made ordinary switching look like loss.
    const sample = { totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames, longGaps: this.stalls };
    if (!this.health || this.health.slot !== slot) { this.health = { ...sample, slot, at: now, heldCue }; return; }
    this.health.heldCue ||= heldCue;
    if (now - this.health.at < HEALTH_WINDOW_MS) return;
    const delta = { totalFrames: sample.totalFrames - this.health.totalFrames, droppedFrames: sample.droppedFrames - this.health.droppedFrames, longGaps: sample.longGaps - this.health.longGaps };
    if (this.health.heldCue && this.effectiveMode() !== 'off' && suffered(delta)) {
      this.limitedBy = `${delta.droppedFrames} of ${delta.totalFrames} frames dropped, ${delta.longGaps} stalls over 100 ms, in ${((now - this.health.at) / 1000).toFixed(1)} s`;
      console.info(`[signal-control] preloading limit lowered: ${this.limitedBy}`);
      this.backoff = backOff(this.backoff, now);
      this.reconcileCue();
    }
    this.health = { ...sample, slot, at: now, heldCue };
  }

  /** After a change or a jump, frames are not judged until the video has settled. */
  private settleHealth(): void {
    this.health = null;
    this.healthQuietUntil = performance.now() + HEALTH_SETTLE_MS;
  }

  private countPlayers(): number {
    return [this.active, this.outgoing, this.preload, this.starting, this.pending, this.upcoming].filter(Boolean).length;
  }

  private settleFade(): void {
    for (const animation of this.fades) { animation.onfinish = null; animation.cancel(); }
    this.fades = [];
    this.release(this.outgoing);
    this.outgoing = null;
    if (this.active) this.active.el.style.opacity = '1';
  }

  /** `transitionSec` is wall-clock seconds. 'dip' fades the old picture out to the background, then the new one in. */
  private promote(slot: Slot, transitionSec: number, kind: TransitionKind = 'crossfade'): void {
    this.settleFade(); // never more than two decoders
    this.settleHealth();
    const previous = this.active;
    this.active = slot;
    this.lastTime = -1;
    this.lastProgressAt = performance.now();
    slot.el.loop = this.settings.loop && this.usesNativeLoop();
    slot.el.playbackRate = this.baseRate;
    slot.el.style.zIndex = '2';
    if (previous) previous.el.style.zIndex = '1';
    this.watchFrames(slot);
    if (!previous || transitionSec <= 0) {
      slot.el.style.opacity = '1';
      this.release(previous);
    } else {
      this.outgoing = previous;
      const timing: KeyframeAnimationOptions = { duration: transitionSec * 1000, easing: 'linear', fill: 'forwards' };
      const incoming = slot.el.animate(kind === 'dip' ? [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 1 }], timing);
      this.fades = [incoming];
      if (kind === 'dip') this.fades.push(previous.el.animate([{ opacity: 1 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }], timing));
      incoming.onfinish = () => { if (this.fades[0] === incoming) { this.settleFade(); this.onChange(); } };
      if (!this.playing) for (const animation of this.fades) animation.pause();
    }
    this.refreshStatus();
  }

  /** Starts the standby element's decoder a few seconds early (invisible), then parks it on the first frame. Without
   *  this the first loop pass after loading stalls for ~0.13–0.17 s while a second decoder spins up. */
  private async prime(slot: Slot): Promise<void> {
    slot.priming = true;
    try {
      await slot.el.play();
      await this.firstFrame(slot);
      if (slot.released) return;
      slot.el.pause();
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 600);
        slot.el.addEventListener('seeked', () => { window.clearTimeout(timer); resolve(); }, { once: true });
        slot.el.currentTime = 0;
      });
    } catch {
      /* priming is an optimisation; the normal start path still works */
    } finally {
      slot.priming = false;
    }
  }

  private dropPreload(): void {
    this.release(this.preload);
    this.preload = null;
  }

  /** Abandons a loop pass that has not reached the screen yet: a seek or a different video has replaced it. */
  private dropStarting(): void {
    this.release(this.starting);
    this.starting = null;
  }

  private handleEnded(): void {
    if (!this.active) return;
    if (this.settings.loop) { // fallback if the overlapping pass was not ready in time: restart in place
      this.dropPreload();
      this.loopCount += 1;
      this.active.el.currentTime = 0;
      this.lastTime = 0; // the playhead is at the start now; recovery must not remember the end
      if (this.playing) void this.active.el.play().catch(() => this.noteBlocked());
    } else {
      this.status = 'ended';
      this.onChange();
    }
  }

  /** Called several times a second: loop planning and the stall watchdog. */
  tick(): void {
    const slot = this.active;
    if (!slot || this.destroyed) return;
    const el = slot.el;
    const now = performance.now();
    if (el.currentTime !== this.lastTime) {
      if (this.status === 'stalled') this.status = 'playing';
      if (this.lastTime >= 0) this.consecutiveFailures = 0;
      this.lastTime = el.currentTime;
      this.lastProgressAt = now;
    } else if (this.playing && !el.ended && !el.seeking && document.visibilityState === 'visible') {
      const stuck = now - this.lastProgressAt;
      if (stuck > STALL_RECOVER_MS) { this.lastProgressAt = now; void this.recover('Playback stalled.'); }
      else if (stuck > STALL_WARN_MS && this.status !== 'stalled') { this.status = 'stalled'; void el.play().catch(() => undefined); this.onChange(); }
    } else this.lastProgressAt = now;

    this.watchHealth(now);
    this.reconcileCue();
    if (!this.settings.loop || this.usesNativeLoop() || !this.playing || this.fades.length || this.loadingPresetId || this.starting) return;
    const action = loopAction(el.currentTime, el.duration, this.settings.overlapSec);
    if (action === 'none') { this.dropPreload(); return; }
    if (!this.preload) {
      if (this.standbyFailedFor === slot) return;
      // The loop standby comes first: with room for only two players, the next cue gives way.
      const withLoopStandby = this.countPlayers() - (this.upcoming ? 1 : 0) + 1;
      if (this.upcoming && !roomForCue(this.effectiveMode(), withLoopStandby)) { this.dropCue('loop'); if (this.cueState !== 'unavailable') this.cueState = 'waiting'; }
      const next = this.create(slot.presetId, slot.url, slot.key);
      this.preload = next;
      void this.prime(next);
    }
    if (action === 'fade' && !this.preload.priming && this.preload.el.readyState >= 3) {
      const next = this.preload;
      this.preload = null;
      this.starting = next;
      const settle = () => { if (this.starting === next) this.starting = null; };
      const overlap = Math.min(effectiveOverlap(el.duration, this.settings.overlapSec), Math.max(0.1, el.duration - el.currentTime));
      void next.el.play().then(() => this.firstFrame(next)).then(() => {
        settle();
        if (this.destroyed || this.active !== slot || next.released) { this.release(next); return; }
        this.loopCount += 1;
        this.promote(next, overlap / this.baseRate); // the overlap is media time
        this.onChange();
      }).catch(() => { settle(); this.release(next); });
    }
  }

  private async recover(reason: string): Promise<void> {
    const slot = this.active;
    if (!slot || this.destroyed) return;
    if (this.consecutiveFailures >= MAX_RECOVERIES) {
      this.status = 'error';
      this.error = `${reason} Automatic recovery gave up after ${MAX_RECOVERIES} attempts — reselect the preset or re-import its video.`;
      this.onChange();
      return;
    }
    this.consecutiveFailures += 1;
    this.recoveries += 1;
    const resumeAt = resumePosition({ currentTime: slot.el.currentTime, readyState: slot.el.readyState, lastSeen: this.lastTime, durationSec: slot.el.duration, looping: this.settings.loop });
    this.status = 'stalled';
    this.error = `${reason} Recovering (attempt ${this.consecutiveFailures} of ${MAX_RECOVERIES})…`;
    this.onChange();
    await new Promise((r) => window.setTimeout(r, 400 * 2 ** (this.consecutiveFailures - 1)));
    if (this.active === slot && !this.destroyed) {
      const ok = await this.show(slot.presetId, { startAtSec: resumeAt, fresh: true, key: slot.key });
      if (!ok && this.active === slot) void this.recover(reason);
    }
  }

  seek(timeSec: number): void {
    const el = this.active?.el;
    if (!el || !(el.duration > 0)) return;
    this.settleFade();
    this.dropPreload();
    this.dropStarting();
    this.settleHealth();
    this.lastDisplayAt = -1;
    el.currentTime = Math.min(Math.max(0, timeSec), Math.max(0, el.duration - 0.05));
    if (this.playing) void el.play().catch(() => this.noteBlocked());
    this.lastProgressAt = performance.now();
    this.refreshStatus();
  }

  restart(): void {
    this.seek(0);
  }

  /** The operator's playback speed, applied to every element. */
  setBaseRate(rate: number): void {
    const next = Math.min(2, Math.max(0.25, rate));
    if (next === this.baseRate) return;
    this.baseRate = next;
    for (const slot of [this.active, this.outgoing, this.preload, this.starting, this.pending, this.upcoming]) if (slot) { slot.el.defaultPlaybackRate = next; slot.el.playbackRate = next; }
  }

  /** A small temporary multiplier on top of the base speed, used by the projector to absorb drift. */
  nudge(multiplier: number): void {
    const target = this.baseRate * multiplier;
    if (this.active && Math.abs(this.active.el.playbackRate - target) > 0.001) this.active.el.playbackRate = target;
  }

  /** The element currently on top, for effects that sample the picture. */
  element(): HTMLVideoElement | null {
    return this.active?.el ?? null;
  }

  private refreshStatus(): void {
    if (!this.active) this.status = this.loadingPresetId ? 'loading' : 'empty';
    else if (this.active.el.ended && !this.settings.loop) this.status = 'ended';
    else this.status = this.playing ? 'playing' : 'paused';
    this.onChange();
  }

  report(): DeckReport {
    const el = this.active?.el;
    const duration = el && Number.isFinite(el.duration) ? el.duration : 0;
    return {
      presetId: this.active?.presetId ?? null,
      status: this.status,
      timeSec: el?.currentTime ?? 0,
      durationSec: duration,
      periodSec: this.settings.loop && !this.settings.nativeLoop ? loopPeriod(duration, this.settings.overlapSec) : duration,
      fading: this.fades.length > 0,
      loadingPresetId: this.loadingPresetId,
      error: this.error,
      loopCount: this.loopCount,
      recoveries: this.recoveries,
      elements: this.countPlayers(),
      activeKey: this.active?.key ?? '',
      next: this.wanted ? { key: this.wanted.key, presetId: this.wanted.presetId, state: this.cueState, why: this.cueWhy, error: this.cueError } : null,
      limited: this.effectiveMode() === this.mode ? null : this.effectiveMode(),
      limitedBy: this.effectiveMode() === this.mode ? null : this.limitedBy,
      lastSwitch: this.lastSwitch,
    };
  }

  /** Cumulative decode counters across every element this deck has used (null-safe where unsupported). */
  metrics(): DeckMetrics {
    let { totalFrames, droppedFrames } = this.retired;
    for (const slot of [this.active, this.outgoing]) {
      const q = slot?.el.getVideoPlaybackQuality?.();
      if (q) { totalFrames += q.totalVideoFrames; droppedFrames += q.droppedVideoFrames; }
    }
    return { totalFrames, droppedFrames, presentedFrames: this.presented, maxGapMs: Math.round(this.maxGapMs), gapsOver100: this.gapsOver100 };
  }

  clear(): void {
    this.request += 1;
    this.clearCue();
    this.settleFade();
    this.dropPreload();
    this.dropStarting();
    this.release(this.pending);
    this.release(this.active);
    this.pending = null;
    this.active = null;
    this.loadingPresetId = null;
    this.error = null;
    this.refreshStatus();
  }

  destroy(): void {
    this.onChange = () => undefined;
    this.clear();
    this.destroyed = true;
  }
}
