// Workstation <-> projector protocol over a same-origin BroadcastChannel, and the drift-correction maths.
// Pure — unit-tested in tests/security/signalControlSync.test.mjs. Imports here must stay type-only.
import type { CueState, StandbyMode } from './standby.ts';
import type { AudioLevels, ReactiveSettings, Routing } from './analysis.ts';
import type { Layer } from './layers.ts';
import type { OverlayItem } from './graphics.ts';
import type { SyncLevel } from './mediaSync.ts';
import type { OverlayControl, OverlayFrame } from './overlayResolve.ts';
import type { FxFrame } from '../fx/resolve.ts';
import type { BudgetSettings } from '../fx/budget.ts';

export const CHANNEL_NAME = 'bearcubz.signal-control.v5';
export const OUTPUT_WINDOW_NAME = 'bearcubz-signal-output';
export const HEARTBEAT_MS = 500;
/** No message for this long means the other window is gone (or frozen). */
export const LOST_AFTER_MS = 2500;

/** Everything the projector needs to draw the same picture. */
export type ProgramState = {
  presetId: string | null;
  /** Which of the preset's videos is on air: a variation id, or '' for its automatic original. */
  variationId: string;
  /** The video to have ready next, if one is known. */
  next: { presetId: string; variationId: string; mediaRevision: number } | null;
  /** How many players a window may use (next-cue preloading). */
  standby: StandbyMode;
  mediaRevision: number; // bumps when the operator replaces the media behind a preset
  logoRevision: number; // bumps when the operator changes the branding image
  playing: boolean;
  /** The operator's emergency blackout (the B key, the button, MIDI). Only the operator sets or clears it. */
  blackout: boolean;
  /** A blackout a SHOW scheduled. It is separate so a show can never release the operator's, and a looped or restarted show can release its own. The picture is dark when either is on (`isBlack`). */
  showBlackout: boolean;
  loop: boolean;
  loopOverlapSec: number;
  nativeLoop: boolean;
  transitionSec: number; // overlap to use for the most recent preset change
  transitionType: 'crossfade' | 'cut' | 'dip';
  rate: number; // operator playback speed
  routing: Routing;
  restartNonce: number;
  seekNonce: number;
  layers: Layer[];
  intensity: number;
  reactive: ReactiveSettings;
  beatSync: boolean;
  bpm: number;
  beatAnchorMs: number;
  /** The workstation-wide tempo-synchronised media playback setting (lib/mediaSync.ts); absent = free running. */
  mediaSync?: SyncLevel;
  /** The overlays on air: the preset's or the global look, with any quick overlays above. */
  overlays: OverlayItem[];
  /** Overlay bypass, master intensity and resource limits. */
  overlayControl: OverlayControl;
  /** Overlay artwork the next cue will need, to be read ahead of time. */
  nextArtwork: { assetId: string; variationId: string }[];
  graphicsRevision: number; // bumps when the overlay library changes
  /** Global FX bypass: effects off, plain video, effective immediately. */
  fxBypass: boolean;
  budget: BudgetSettings;
};

export type MediaClock = {
  presetId: string | null;
  timeSec: number;
  atMs: number; // Date.now() when timeSec was read — both windows share this clock
  playing: boolean;
  durationSec: number;
  rate: number;
  periodSec: number; // loop length; equals durationSec for a native loop
  fading: boolean;
};

export type OutputStatus = {
  outputId: string;
  atMs: number;
  presetId: string | null;
  timeSec: number;
  driftMs: number | null;
  status: string;
  fullscreen: boolean;
  width: number;
  height: number;
  droppedFrames: number;
  totalFrames: number;
  maxGapMs: number;
  gapsOver100: number;
  visible: boolean;
  effects: boolean;
  /** The projector's own effect pipeline: passes drawn, budget step, typical frame time, failures and GPU resets. */
  fxPasses: number;
  fxLevel: number;
  fxFrameMs: number | null;
  fxExternal: boolean;
  fxFailed: Record<string, string>;
  fxContextLosses: number;
  /** The projector's own preparation of the next cue, how many players it holds, and whether it had to cut back. */
  next: { key: string; state: CueState } | null;
  players: number;
  limited: StandbyMode | null;
  lastSwitch: { key: string; preloaded: boolean; ms: number } | null;
  /** The projector's own overlay drawing, and any artwork it cannot read (by variation id). */
  overlays: { shown: number; generators: number; videos: number; generatorMs: number | null; failed: Record<string, string>; unavailable: { assetId: string; variationId: string; state: string }[]; nextReady: boolean };
};

export type HostMessage =
  | { from: 'host'; type: 'show'; hostId: string; seq: number; program: ProgramState; clock: MediaClock; sessionFile?: { presetId: string; variationId: string; file: Blob }; nextFile?: { presetId: string; variationId: string; file: Blob } }
  /** About 30 times a second: the audio features and the already-resolved effect and overlay frames both windows draw. */
  | { from: 'host'; type: 'levels'; hostId: string; levels: AudioLevels | null; fx: FxFrame; overlays: OverlayFrame }
  /** Artwork the projector reported it could not read for itself. It checks it like any other. */
  | { from: 'host'; type: 'artwork'; hostId: string; variationId: string; file: Blob }
  | { from: 'host'; type: 'bye'; hostId: string }
  | { from: 'host'; type: 'close-output'; hostId: string };

export type OutputMessage =
  | { from: 'output'; type: 'hello'; outputId: string }
  | { from: 'output'; type: 'status'; outputId: string; status: OutputStatus }
  | { from: 'output'; type: 'blackout'; outputId: string; blackout: boolean }
  | { from: 'output'; type: 'bye'; outputId: string };

export type ChannelMessage = HostMessage | OutputMessage;

/** Where the workstation's playhead should be at `nowMs`, wrapping across the loop boundary. */
export function expectedTime(clock: MediaClock, nowMs: number, looping: boolean): number {
  const t = clock.timeSec + (clock.playing ? (Math.max(0, nowMs - clock.atMs) / 1000) * (clock.rate || 1) : 0);
  if (!looping || !(clock.periodSec > 0)) return Math.min(t, clock.durationSec || t);
  // While the outgoing pass is inside its overlap, timeSec is already >= period and stays valid on that element.
  return t >= clock.periodSec && !clock.fading ? t % clock.periodSec : t;
}

/** Signed difference (actual - expected) taking the shorter way around the loop. */
export function wrappedDrift(actualSec: number, expectedSec: number, periodSec: number, looping: boolean): number {
  let d = actualSec - expectedSec;
  if (looping && periodSec > 0) {
    if (d > periodSec / 2) d -= periodSec;
    else if (d < -periodSec / 2) d += periodSec;
  }
  return d;
}

export type Correction = { kind: 'none' } | { kind: 'rate'; rate: number } | { kind: 'seek' };

export const SEEK_THRESHOLD_SEC = 0.35;
export const DEADBAND_SEC = 0.045;

/** Small errors are absorbed by nudging playback speed (invisible); large ones by seeking. */
export function correctionFor(driftSec: number, playing: boolean): Correction {
  const size = Math.abs(driftSec);
  if (!playing) return size > 0.05 ? { kind: 'seek' } : { kind: 'none' };
  if (size > SEEK_THRESHOLD_SEC) return { kind: 'seek' };
  if (size <= DEADBAND_SEC) return { kind: 'none' };
  const nudge = Math.min(0.06, size * 0.4);
  return { kind: 'rate', rate: driftSec > 0 ? 1 - nudge : 1 + nudge };
}

export const isLost = (lastSeenMs: number | null, nowMs: number): boolean => lastSeenMs === null || nowMs - lastSeenMs > LOST_AFTER_MS;

/** Whether the projector must be dark: the operator's blackout or a show's scheduled one. */
export const isBlack = (p: { blackout: boolean; showBlackout?: boolean }): boolean => p.blackout || p.showBlackout === true;
