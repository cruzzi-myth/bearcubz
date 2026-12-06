// The workstation's brain: one instance per open workstation. It owns the media library, the audio engine, the
// sequence clock and the projector channel; React only renders its snapshot and calls its methods.
import { scopedName } from '../lib/accountScope';
import { clampBpm, msToNextBeat, pulseEnvelope, registerTap } from '../lib/tempo';
import { EMPTY_FRAME, newResolveMemory, resolveFrame, type FxFrame } from '../fx/resolve';
import { BUNDLE_FILE_KIND, MAX_CHAIN_NAME, defaultRack, normalizeRack, parseBundleFile, parseRackFile, patchEffect, removeEffect, addEffect as addRackEffect, serializeBundle, serializeRack, uniqueName, type FxRack } from '../fx/rack';
import { LEVELS, SHADOW_KEYS, buildShadow, parseShadow, reconcile } from '../fx/legacy';
import { sanitizeBudget, type BudgetSettings } from '../fx/budget';
import {
  MAX_GENERATOR_OVERLAYS, MAX_OVERLAYS, MAX_VIDEO_OVERLAYS, brandingOf, newOverlay, normalizeBranding, normalizeOverlay, normalizeOverlays, normalizePalette,
  withBranding, type Branding, type OverlayItem, type OverlayKind,
} from '../lib/graphics';
import { EMPTY_OVERLAY_FRAME, composeStack, heldByLimits, newOverlayResolveMemory, resolveOverlayFrame, sanitizeOverlayControl, type OverlayControl, type OverlayFrame } from '../lib/overlayResolve';
import { referencedAssets, variationFor, type OverlayConfig } from '../lib/overlayAssets';
import { OverlayMedia } from '../media/overlayMedia';
import { EMPTY_OVERLAY_LIBRARY, OverlayStudio, type OverlayLibrarySnapshot } from './overlayStudio';
import { NO_OVERLAY_REPORT, type OverlayReport } from './overlayRuntime';
import { NO_FX_REPORT, type FxReport } from './ProgramStage';
import { defaultRouting, normalizeRouting, DEFAULT_REACTIVE, type AudioLevels, type ModSource, type ModTarget, type ReactiveSettings } from '../lib/analysis';
import { effectiveReactive, effectiveTransition, normalizePresetReactive, normalizeTransition, type GlobalReactive, type OwnedPart, type PresetProfile, type PresetTransition, type ReactiveStyle } from '../lib/presetProfile';
import { manifestTemplate, parseMediaManifest, MANIFEST_FILE_NAME } from '../lib/mediaManifest';
import { defaultLayers, normalizeLayers, type Layer, type LayerConfig, type LayerId } from '../lib/layers';
import {
  copyName, elapsedSec, moveItem, normalizeCue, parseCueSet, pauseSequence, resumeSequence, startSequence, tickSequence,
  type Cue, type CueSet, type PerformanceMode, type SequenceState,
} from '../lib/sequence';
import { CHANNEL_NAME, HEARTBEAT_MS, OUTPUT_WINDOW_NAME, isBlack, isLost, type ChannelMessage, type HostMessage, type MediaClock, type OutputStatus, type ProgramState } from '../lib/syncProtocol';
import { OFFICIAL_PRESETS, presetList, type Preset } from '../registry/registry';
import { EMPTY_LIBRARY, MediaLibrary, type LibrarySnapshot } from '../media/mediaLibrary';
import { deleteThumb, putThumb, storageEstimate } from '../media/localStore';
import { DEFAULT_LOOP, effectiveLoop, type LoopSetting } from '../lib/assetLibrary';
import { DEFAULT_STANDBY, combinedState, mediaKeyOf, nextTarget, normalizeStandby, type CueState, type NextTarget, type StandbyMode } from '../lib/standby';
import { AssetManager } from './assetManager';
import { PictureBatch } from './pictureBatch';
import { UniversalLibrary } from './universalLibrary';
import { PortableLibrary } from './portableLibrary';
import { listFiles } from '../media/linkedStore';
import { fingerprintBlob } from '../lib/mediaCheck';
import { PROFILE_IDS, profileFor, type CustomProfile, type ProfileId } from '../lib/mediaLimits';
import { EdgeBorderLibrary } from './edgeBorderLibrary';
import { CustomEffects } from './customEffects';
import { BUILTIN_PROFILES, DEFAULT_SHAPING, duplicateProfile, exportProfiles, importProfiles, MAX_ASSIGNMENTS, evaluateMatrix, newAssignmentId, newMatrixMemory, normalizeAssignment, normalizeAssignments, normalizeProfile, normalizeShaping, type Assignment, type MatrixMemory, type ModulationProfile, type Shaping, type SourceValues } from '../lib/modulation';
import type { FeatureFrame } from '../lib/audioFeatures';
import { outputStore } from './outputSettings';
import { atmosphereAvailable, atmosphereKeys, loadConfigs as loadAtmosphereConfigs, saveConfigs as saveAtmosphereConfigs, sanitizeConfig as sanitizeAtmosphere, MAX_CONFIGS as MAX_ATMOSPHERES, transitionRacks, type AtmosphereConfig } from '../fx/atmosphere';
import { normalizeConfig as normalizeOverlayConfig } from '../lib/overlayAssets';
import { effectById } from '../fx/registry';
import { newDirector, noteAction, normalizePreferences, pauseDirector, stepDirector, suggest, suggestedIntensity, type ActionKind, type DirectorState, type Preferences, type Section, type SuggestContext, type Suggestion } from '../lib/director';
import { MAX_BINDINGS, armLearn, exportProfile as exportMidiProfile, idleLearn, importProfile as importMidiProfile, interpret, learn, newBindingId, newMapMemory, normalizeBindings, parseMidi, type Action as MidiAction, type Binding, type ControlMode, type LearnState, type MapMemory } from '../lib/midiMap';
import { matrixTargetOf, midiTarget } from '../lib/midiTargets';
import { midiClockMessage, newMidiClock, type MidiClockState } from '../lib/syncSources';
import { MidiService, type MidiPort, type MidiState } from './midiService';
import { normalizeAudioInput, type AudioInputSettings, type TestSignalId } from '../lib/audioInput';
import { normalizeSyncLevel, phasePlan, readout, resolveSync, stepRate, targetRate, type MediaSync, type SyncLevel, type SyncMode, type SyncReadout } from '../lib/mediaSync';
import { setPlaybackConverter } from '../media/playbackCopy';
import { VisualConfigs, type RecallHow } from './visualConfigs';
import type { CaptureInput, RecallPlan } from '../lib/visualConfig';
import { AudioEngine, describeAudioError, type AudioDevice } from './audioEngine';
import { VideoDeck, type DeckReport } from './videoDeck';
import { startTicker } from './ticker';
import { ShowPerformer, type ShowHost } from './showPerformer';
import { LevelDelay } from '../lib/audioDelay';
import { NetworkAudioLink, type LinkStats } from './networkAudio';
import { newInputState, stepInput, DEFAULT_INPUT_PREFS } from '../lib/networkAudio';
type NetAudioView = { state: 'off' | 'waiting' | 'connecting' | 'connected' | 'lost' | 'failed'; offer: string | null; error: string | null; stats: LinkStats | null; link: string; inUse: boolean };
const OFF_NET: NetAudioView = { state: 'off', offer: null, error: null, stats: null, link: 'closed', inUse: false };
import { Rehearsal, OFF_VIEW as OFF_REHEARSAL, type RehearsalView } from './rehearsal';
import { initialRecovery as initialDisplayRecovery, recover as recoverDisplays, targetOf as targetOfScreen, windowRectFor, type Rect as DisplayRect, type Screen as DisplayScreen, type Target as DisplayTarget } from '../lib/displayRecovery';
/** What the browser's window-management API reports for a display (only the fields used). */
type ScreenLike = { label?: string; left?: number; top?: number; availLeft?: number; availTop?: number; width: number; height: number; devicePixelRatio?: number; isPrimary?: boolean };
const DISPLAY_KEY = 'sc5.projector-display';
const readTarget = (raw: unknown): DisplayTarget => { const t = raw as Partial<NonNullable<DisplayTarget>> | null; return t && typeof t === 'object' && typeof t.width === 'number' && typeof t.height === 'number' && typeof t.left === 'number' && typeof t.top === 'number' ? { label: typeof t.label === 'string' ? t.label.slice(0, 80) : '', width: t.width, height: t.height, left: t.left, top: t.top } : null; };
import { assignmentsFor } from '../lib/modulation';
import { normalizePrefs as normalizeTiming, newPolicyState, step as stepTiming, choose as chooseTiming, chooseAutomatic as autoTiming, factor as timingFactor, withLatency, position as beatsPosition, type TimingPrefs, type PolicyState } from '../lib/timingPolicy';
import { stateAt, normalizeShow, remapShow, parseShowFile, serializeShow, preflight, newId as newShowId, type Show, type TimedEvent, type Inventory, type Problem, type RestoredIds } from '../lib/showTimeline';
import { newRunner, advance as advanceShow, start as startShow, restart as restartShow, next as nextCue, previous as previousCue, jump as jumpTo, pause as pauseShow, resume as resumeShow, stop as stopShow, setMode as setRunMode, setLoopCue, setLoopShow, summarize, savePosition as savePos, recover as recoverShow, dryRun as dryRunShow, type Runner, type RunMode, type Step, type Summary, type SavedPosition } from '../lib/showRunner';

export type TempoSource = 'manual' | 'tap' | 'audio' | 'midi' | 'link';
export type LinkView = { state: 'off' | 'connecting' | 'connected' | 'refused' | 'lost'; error: string | null; port: number | null; helper: string | null; policy: string | null; discovery: string | null; peers: number; tempo: number | null; phase: number | null; ageMs: number | null; launcher: 'unknown' | 'absent' | 'requested' | 'missing' | 'not-installed' | 'starting' | 'running'; auto: boolean; restarts: number; version: string | null };
export type Notice = { id: number; kind: 'info' | 'warn' | 'error'; text: string };

export type OutputLink = {
  state: 'closed' | 'opening' | 'connected' | 'lost' | 'blocked';
  status: OutputStatus | null;
};

export type LogSample = Record<string, number | string | boolean | null>;
export type PerformanceLog = { recording: boolean; startedAt: string | null; samples: LogSample[]; events: { at: string; what: string }[] };

export type Metrics = {
  uiFps: number | null;
  videoFps: number | null;
  droppedFrames: number;
  totalFrames: number;
  storage: { usedBytes: number; quotaBytes: number; persisted: boolean } | null;
};

export type UpNext = {
  target: NextTarget;
  state: CueState;
  /** Plain words about why it is not ready yet, or cannot be. */
  detail: string;
  preview: CueState;
  projector: CueState | null;
};

export type ShowSnapshot = {
  presets: Preset[];
  library: LibrarySnapshot;
  program: ProgramState;
  deck: DeckReport;
  shuffle: boolean;
  /** Preset highlighted in the UI (may be a pending preset that is not on the program output). */
  focusedId: string;
  crossfadeSec: number;
  sceneDurationSec: number;
  tempoSource: TempoSource;
  tapCount: number;
  detectedBpm: number | null;
  /** What tempo-synchronised playback is doing to the cinematic now (null while it plays free). Refreshed about four times a second. */
  mediaSyncView: MediaSyncView | null;
  /** Bumped when a preset's or variation's sync setting changes, so the screens that show them redraw. */
  mediaSyncRevision: number;
  mode: PerformanceMode;
  set: CueSet;
  savedSetNames: string[];
  sequence: { cueId: string; elapsedSec: number; paused: boolean } | null;
  override: boolean;
  audio: { state: 'off' | 'requesting' | 'on' | 'reconnecting' | 'error'; error: string | null; deviceId: string; label: string; devices: AudioDevice[] };
  /** Input gain and noise gate, and the SIMULATED test signal that is the input while `test` is set. */
  audioInput: AudioInputSettings & { test: TestSignalId | null };
  /** The operator's modulation matrix: audio and timing sources assigned to parameters, and the saved profiles. */
  modulation: { assignments: Assignment[]; profiles: ModulationProfile[] };
  /** Ableton Link through the local helper (read-only): connection, what the other participants report. */
  link: LinkView;
  /** Network audio (prototype): pairing code, connection numbers, and whether the analysis is listening to it. */
  netAudio: NetAudioView;
  /** Displays the browser reports (after the operator allowed it), the one chosen for the projector, whether it is present, and where the projector window is. */
  display: { supported: boolean | null; enabled: boolean; screens: DisplayScreen[]; target: DisplayTarget; present: boolean; windowScreen: string | null; note: string | null; askFullscreen: string | null };
  /** The off-air visual rehearsal: its own program in its own window; nothing here reaches the projector. */
  rehearsal: RehearsalView;
  /** Which tempo source drives the show and how it falls back and returns (Engine, Sync Engine). `reason` is the last automatic change in words. */
  timing: { prefs: TimingPrefs; reason: string | null; phrase: { bar: number; barInPhrase: number; phrase: number } | null };
  /** The Show Builder: saved shows, the one being edited or played, its transport, what its pre-flight found, and the log of what it did. */
  shows: { library: Show[]; activeId: string | null; runner: Runner; summary: Summary | null; problems: Problem[]; log: string[]; recovery: SavedPosition | null; deferred: number };
  /** The Intelligent Visual Director: off until the operator switches it on (and off again after every restart). */
  director: { mode: DirectorMode; prefs: Preferences; section: Section; confidence: number; reasons: string[]; paused: boolean; suggestion: Suggestion | null; last: string | null; intensity: number | null; history: DirectorHistoryEntry[] };
  /** MIDI controllers: listen-only. Mappings and the ports the operator switched on are saved on this machine. */
  midi: { state: MidiState; error: string | null; ports: MidiPort[]; enabledPorts: string[]; bindings: Binding[]; learn: { target: string; label: string } | null; last: string | null; guard: string | null; clock: { bpm: number | null; running: boolean; lastMs: number; port: string } | null };
  /** The operator's settings for presets that have none of their own. */
  global: GlobalReactive;
  profiles: Record<string, PresetProfile>;
  /** The chain, overlays, intensity and branding used by presets that have none of their own. */
  fx: FxRack;
  overlays: OverlayItem[];
  globalIntensity: number;
  globalBranding: Branding;
  savedRacks: string[];
  strobeArmed: boolean;
  overlayLibrary: OverlayLibrarySnapshot;
  /** Saved configurations switched on as quick overlays, above whatever look is on air. */
  quickActive: string[];
  /** The manual control fader overlay links can follow. */
  overlayManual: number;
  /** Bumps when overlay artwork becomes readable or stops being. */
  overlayMediaVersion: number;
  overlayStatus: OverlayReport;
  fxStatus: FxReport;
  /** What the next "Undo" in the FX Rack would put back, or null. Never saved: it lasts as long as the window. */
  fxUndo: string | null;
  /** What comes next and how ready it is, in the preview and (when linked) on the projector. */
  upNext: UpNext | null;
  log: PerformanceLog;
  output: OutputLink;
  metrics: Metrics;
  otherWorkstation: boolean;
  notice: Notice | null;
  importProgress: { presetId: string; fraction: number } | null;
  logoUrl: string | null;
};

const SETTINGS_KEY = 'sc5.settings';
/** 3: the GPU effects moved from the routing table into the FX rack; 2 made the whole frame the default. */
const SETTINGS_VERSION = 3;
const PROFILES_KEY = 'sc5.preset-profiles';
const FX_KEY = 'sc5.fx';
const MAX_RACK_UNDO = 12;
const ATMOS_CONFIGS_KEY = 'sc5.atmos-configs';
const AUDIO_INPUT_KEY = 'sc5.audio-input';
const MATRIX_KEY = 'sc5.modulation-matrix';
const MIDI_KEY = 'sc5.midi';
const DIRECTOR_KEY = 'sc5.director';
const TIMING_KEY = 'sc5.timing';
const SHOWS_KEY = 'sc5.shows';
const SHOW_POS_KEY = 'sc5.show-position';
/** off; manual (watches and explains, never acts); assisted (suggests, you press); automatic (acts and keeps going after your moves); hybrid (acts, but stands down for a minute after a move by hand). */
export type DirectorMode = 'off' | 'manual' | 'assisted' | 'automatic' | 'hybrid';
export type DirectorHistoryEntry = { at: number; mode: DirectorMode; section: Section; confidence: number; kind: ActionKind | null; id: string | null; why: string; result: 'noted' | 'suggested' | 'done' | 'refused' | 'dismissed' };
const MOD_PROFILES_KEY = 'sc5.modulation-profiles';
const PRESET_SYNC_KEY = 'sc5.sync-presets';
const VARIATION_SYNC_KEY = 'sc5.sync-variations';
export type ImportProfileChoice = ProfileId | 'standard';
/** What the panel shows about the cinematic's tempo-synchronised speed. */
export type MediaSyncView = { effective: number; original: number; readout: SyncReadout; mode: SyncMode };
const IMPORT_PROFILE_KEY = 'sc5.import-profile';
export const ACTIVE_BANK_KEY = 'sc5.active-bank';
export const BANK_FADE_KEY = 'sc5.bank-fade';
const RACKS_KEY = 'sc5.fx-saved';
/** Settings a Complete backup carries (the per-preset profiles are handled separately). Device choices (projector display, audio device, show position) are not among them. */

const OVERLAYS_KEY = 'sc5.overlays';
/** Master intensity and resource limits. Bypass is a live control and is never saved. */
const OVERLAY_CONTROL_KEY = 'sc5.overlay-controls';
const BUDGET_KEY = 'sc5.fx-budget';
const SETTINGS_BACKUP_KEYS = [SETTINGS_KEY, FX_KEY, TIMING_KEY, BUDGET_KEY, DIRECTOR_KEY, MIDI_KEY, OVERLAY_CONTROL_KEY, IMPORT_PROFILE_KEY, BANK_FADE_KEY, OVERLAYS_KEY] as const;
const PROFILE_FILE_KIND = 'signal-control.preset-settings';
const MAX_SAVED_RACKS = 40;
const AUDIO_RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];
const LOG_EVERY_MS = 5000;
const SETS_KEY = 'sc5.sets';
const WORKING_SET_KEY = 'sc5.working-set';
const BRAND_THUMB_ID = 'brand-logo';

const read = <T>(key: string): T | null => { try { return JSON.parse(window.localStorage.getItem(scopedName(key)) ?? 'null') as T | null; } catch { return null; } };
/** Per-preset and per-variation sync settings, cleaned on the way in. */
const readSyncMap = (key: string): Record<string, SyncLevel> => {
  const raw = read<Record<string, unknown>>(key);
  const out: Record<string, SyncLevel> = {};
  if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw).slice(0, 4000)) { const level = normalizeSyncLevel(v); if (level) out[k] = level; }
  return out;
};
const write = (key: string, value: unknown) => { try { window.localStorage.setItem(scopedName(key), JSON.stringify(value)); return true; } catch { return false; } };

const EMPTY_DECK: DeckReport = { presetId: null, status: 'empty', timeSec: 0, durationSec: 0, periodSec: 0, fading: false, loadingPresetId: null, error: null, loopCount: 0, recoveries: 0, elements: 0, activeKey: '', next: null, limited: null, limitedBy: null, lastSwitch: null };
const newId = () => `cue-${crypto.randomUUID().slice(0, 8)}`;
const emptySet = (): CueSet => ({ schema: 1, name: 'Untitled set', loop: true, cues: [] });

export class ShowController {
  readonly library = new MediaLibrary();
  /** The operator's transport loop switch. A variation set to "play once" overrides it only while it is on air. */
  private operatorLoop = true;
  /** The operator's loop overlap, for presets that prescribe none of their own. */
  private operatorOverlap = 1.5;
  /** The preset the operator has cued to come next. */
  private cuedPresetId: string | null = null;
  private nextSentKey = '';
  private switchAttempt = 0;
  readonly assets = new AssetManager({
    library: this.library,
    presets: () => this.snapshot.presets,
    programPresetId: () => this.snapshot.program.presetId,
    profiles: () => this.snapshot.profiles,
    setProfile: (presetId, profile) => {
      if (profile) { this.storeProfile(presetId, profile); return; }
      const rest = { ...this.snapshot.profiles };
      delete rest[presetId];
      this.set({ profiles: rest });
      write(PROFILES_KEY, rest);
      this.keepShadow();
    },
    restoreProfiles: (raw, replaceAll) => this.restoreProfiles(raw, replaceAll),
    notify: (text, kind) => this.notify(text, kind),
    changed: (presetId) => this.libraryChanged(presetId),
    applyLoop: (presetId) => {
      if (this.snapshot.program.presetId !== presetId) return;
      this.setProgram(this.loopPatch(presetId), false);
      this.applyDeckSettings();
    },
    focus: (presetId) => this.set({ focusedId: presetId }),
    progress: (importProgress) => this.set({ importProgress }),
  });
  /** Latest audio features. Read directly by canvases every frame; deliberately outside React state. */
  readonly levels: { current: AudioLevels | null } = { current: null };
  /** Advanced analysis (kick, snare, percussion, onsets, tempo and downbeat estimates with confidence). Also outside React state. */
  readonly features: { current: FeatureFrame | null } = { current: null };
  /** The modulation matrix's latest result per target (0..1) and how many assignments fed it; read by the matrix panel. */
  readonly matrixOut: { current: Record<string, { value: number; contributions: number }> } = { current: {} };
  private midi = new MidiService();
  private learnState: LearnState = idleLearn();
  private midiMemory: MapMemory = newMapMemory();
  private midiValues: Record<string, number> = {};
  private midiClock: MidiClockState = newMidiClock();
  private midiClockTicks = 0;
  private midiClockAt = 0;
  private linkSocket: WebSocket | null = null;
  /** The port and token of the last successful Link connection, kept in memory only, so a lost connection can be re-opened without typing. */
  private linkCreds: { port: number; token: string } | null = null;
  private linkRetry: number | null = null; private linkRetryN = 0;
  private linkLast: { tempo: number; phase: number; quantum: number; peers: number; enabled: boolean; at: number; beat?: number } | null = null;
  private linkHelper: string | null = null; private linkPolicy: string | null = null; private linkDiscovery: string | null = null;
  private midiLastShown = 0;
  private midiLastText = '';
  private midiLastTimer: number | null = null;
  private matrixMemory: MatrixMemory = newMatrixMemory();
  private matrixAt = 0;
  /** The latest resolved effect frame, and what the preview's pipeline reports back. Also outside React state. */
  readonly fxFrame: { current: FxFrame } = { current: EMPTY_FRAME };
  readonly fxReport: { current: FxReport } = { current: NO_FX_REPORT };
  private fxMemory = newResolveMemory();
  /** Live effect gestures, by instance key. Never saved: after a reload nothing is held. */
  private levelDelay = new LevelDelay();
  private fxHeld = new Set<string>();
  private rackUndo: { scope: string | null; label: string; before: FxRack }[] = [];
  private fxFired = new Map<string, number>();
  /** The resolved overlay frame both windows draw, and what this window's preview is drawing. */
  readonly overlayFrame: { current: OverlayFrame } = { current: EMPTY_OVERLAY_FRAME };
  readonly overlayReport: { current: OverlayReport } = { current: NO_OVERLAY_REPORT };
  private overlayMemory = newOverlayResolveMemory();
  private overlaySwitch = { atMs: 0, sec: 0 };
  /** Variations already sent to the connected projector because it could not read them itself. */
  private sentArtwork = new Set<string>();
  private reportedArtwork = new Set<string>();
  /** Artwork an off-air editor is showing, so it is loaded though nothing on air uses it. */
  private previewArtwork: { assetId: string; variationId: string }[] = [];
  private artworkSupply: OverlayMedia | null = null;
  private overlayStudio: OverlayStudio | null = null;
  private reportedFailures = new Set<string>();
  private reportedLevel = 0;
  private audio = new AudioEngine();
  private deck: VideoDeck | null = null;
  private channel: BroadcastChannel | null = null;
  private readonly hostId = crypto.randomUUID();
  private seq = 0;
  private listeners = new Set<() => void>();
  private snapshot: ShowSnapshot;
  private stops: (() => void)[] = [];
  private sequenceState: SequenceState | null = null;
  private taps: number[] = [];
  private tickCount = 0;
  private outputWindow: Window | null = null;
  private outputSeenAt: number | null = null;
  private outputId: string | null = null;
  private otherHostSeenAt: number | null = null;
  private noticeId = 0;
  private pendingCueTimer: number | null = null;
  /** The show's own playhead. It follows the preview video while the window is visible and free-runs when it is not,
   *  so a covered workstation (browsers may pause hidden muted video) never drags the projector backwards. */
  private clock: MediaClock = { presetId: null, timeSec: 0, atMs: 0, playing: false, durationSec: 0, periodSec: 0, rate: 1, fading: false };
  private disposed = false;
  private fpsFrames = 0;
  private fpsAt = 0;
  private lastPresented = 0;
  private audioRetry: number | null = null;
  private audioAttempt = 0;
  private lastLogAt = 0;

  /** The import quality profile (Original, High, Balanced, Performance, Custom) used when a picture is converted to video. */
  private importProfileState: { id: ImportProfileChoice; custom: Partial<CustomProfile> } = { id: 'standard', custom: {} };
  get importProfile(): { id: ImportProfileChoice; custom: Partial<CustomProfile> } { return this.importProfileState; }
  /**
   * "Standard" is the conversion earlier builds did (every frame, up to 2048 px, the same quality): it keeps every video already
   * made for the operator's library valid, so nothing is converted again after an upgrade. The other profiles make their own videos.
   */
  setImportProfile(id: ImportProfileChoice, custom: Partial<CustomProfile> = this.importProfileState.custom): void {
    const valid: ImportProfileChoice = id === 'standard' || (PROFILE_IDS as readonly string[]).includes(id) ? id : 'standard';
    this.importProfileState = { id: valid, custom };
    this.library.derived.setProfile(valid === 'standard' ? null : profileFor(valid, custom));
    write(IMPORT_PROFILE_KEY, this.importProfileState);
  }

  /** The operator's imported effects. Loaded first thing so a saved chain that names one finds it. */
  readonly customEffects = new CustomEffects();

  constructor() {
    // A test pattern is never carried over from an earlier session: the wall starts clean.
    outputStore.resetPattern();
    this.customEffects.load();
    // A removed custom effect also leaves the chain (normalising drops anything the registry no longer knows).
    this.customEffects.onRemoved = () => this.editRack((r) => normalizeRack(r).rack, 'Removed a custom effect');
    const savedProfile = read<{ id?: ImportProfileChoice; custom?: Partial<CustomProfile> }>(IMPORT_PROFILE_KEY);
    this.setImportProfile(savedProfile?.id && (savedProfile.id === 'standard' || (PROFILE_IDS as readonly string[]).includes(savedProfile.id)) ? savedProfile.id : 'standard', savedProfile?.custom ?? {});
    // Heavy animated pictures used as overlays and the other picture layers play from a video made from them.
    setPlaybackConverter(async (file, label, onProgress) => {
      const c = await this.library.derived.convertOnly(file, label, onProgress);
      return { blob: c.blob, profile: this.library.derived.currentProfile, hasAlpha: c.hasAlpha, sourceHadAlpha: c.sourceHadAlpha };
    });
    const saved = read<Record<string, unknown>>(SETTINGS_KEY) ?? {};
    const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
    const reactiveSaved = (saved.reactive ?? {}) as Partial<ReactiveSettings>;
    const working = parseCueSet(read(WORKING_SET_KEY));
    this.operatorLoop = saved.loop !== false;
    this.operatorOverlap = typeof saved.loopOverlapSec === 'number' && Number.isFinite(saved.loopOverlapSec) ? Math.min(10, Math.max(0, saved.loopOverlapSec)) : 1.5;
    const current = saved.v === SETTINGS_VERSION;
    const layers = normalizeLayers(saved.layers ?? defaultLayers()).map((l) => (l.id === 'L2' && !(Number(saved.v) >= 2) ? { ...l, config: { ...l.config, fit: 'contain' as const } } : l));
    const routing = normalizeRouting(current ? saved.routing ?? defaultRouting() : defaultRouting());
    const globalReactive: GlobalReactive = {
      sensitivity: num(reactiveSaved.sensitivity, 0.25, 4, DEFAULT_REACTIVE.sensitivity),
      smoothing: num(reactiveSaved.smoothing, 0, 0.95, DEFAULT_REACTIVE.smoothing),
      intensity: num(reactiveSaved.intensity, 0, 1, DEFAULT_REACTIVE.intensity),
      routing,
      style: layers.find((l) => l.id === 'L3')?.config.reactiveStyle ?? 'spectrum',
    };
    const globalBranding = brandingOf(layers.find((l) => l.id === 'L5')!);
    const globalIntensity = num(saved.intensity, 0, 1, 0.65);
    // An earlier build may have rewritten chains and dropped what it could not hold; the complete copy puts it back.
    // Two levels of earlier build can have dropped things (see fx/legacy.ts); each has its own complete copy.
    const shadows = LEVELS.map((level) => ({ level, shadow: parseShadow(read<unknown>(SHADOW_KEYS[level])) }));
    const brought = { restored: 0, merged: 0 };
    const bring = (now: unknown, pick: (s: NonNullable<ReturnType<typeof parseShadow>>) => unknown, mayBeMissing: boolean): FxRack | null => {
      let current: unknown = now; let result: FxRack | null = null;
      for (const { level, shadow } of shadows) {
        const copy = shadow ? pick(shadow) : undefined;
        if (!copy || (current === null || current === undefined) && !(mayBeMissing && result === null)) continue;
        const r = reconcile(copy, current, level);
        if (r.outcome === 'restored') brought.restored += 1; else if (r.outcome === 'merged') brought.merged += 1;
        current = r.rack; result = r.rack;
      }
      return result;
    };
    const storedProfiles = read<Record<string, unknown>>(PROFILES_KEY) ?? {};
    const profiles: Record<string, PresetProfile> = {};
    for (const [id, raw] of Object.entries(storedProfiles)) {
      const profile = ShowController.cleanProfile(raw, globalReactive, globalBranding);
      const stored = (raw as { fx?: unknown } | null)?.fx;
      const restored = stored ? bring(stored, (s) => s.profiles?.[id], false) : null;
      profiles[id] = restored ? { ...profile, fx: restored } : profile;
    }
    const storedRack = read<unknown>(FX_KEY);
    const fx = bring(storedRack, (s) => s.fx, true) ?? (storedRack ? normalizeRack(storedRack).rack : defaultRack());
    const overlays = normalizeOverlays(read(OVERLAYS_KEY));
    this.snapshot = {
      presets: [...OFFICIAL_PRESETS],
      library: EMPTY_LIBRARY,
      program: {
        presetId: null, variationId: '', next: null, standby: normalizeStandby(saved.standby ?? DEFAULT_STANDBY), mediaRevision: 0, logoRevision: 0, playing: true, blackout: false, showBlackout: false, loop: saved.loop !== false,
        loopOverlapSec: num(saved.loopOverlapSec, 0, 10, 1.5), nativeLoop: false, transitionSec: 0, transitionType: 'crossfade', rate: 1,
        routing, restartNonce: 0, seekNonce: 0,
        layers,
        intensity: globalIntensity,
        overlays, overlayControl: sanitizeOverlayControl({ ...(read<Record<string, unknown>>(OVERLAY_CONTROL_KEY) ?? {}), bypass: false }), nextArtwork: [], graphicsRevision: 0, fxBypass: false, budget: sanitizeBudget(read(BUDGET_KEY)),
        reactive: { sensitivity: globalReactive.sensitivity, smoothing: globalReactive.smoothing, intensity: globalReactive.intensity, flashSafety: reactiveSaved.flashSafety !== false },
        beatSync: saved.beatSync === true,
        ...(normalizeSyncLevel(saved.mediaSync) ? { mediaSync: normalizeSyncLevel(saved.mediaSync) } : {}),
        bpm: clampBpm(num(saved.bpm, 40, 240, 140)),
        beatAnchorMs: Date.now(),
      },
      deck: EMPTY_DECK,
      shuffle: saved.shuffle === true,
      focusedId: '001',
      crossfadeSec: num(saved.crossfadeSec, 0, 20, 4),
      sceneDurationSec: num(saved.sceneDurationSec, 5, 600, 60),
      tempoSource: 'manual',
      tapCount: 0,
      detectedBpm: null,
      mediaSyncView: null,
      mediaSyncRevision: 0,
      mode: saved.mode === 'sequence' || saved.mode === 'hybrid' ? saved.mode : 'manual',
      set: working.ok ? working.set : emptySet(),
      savedSetNames: Object.keys(read<Record<string, CueSet>>(SETS_KEY) ?? {}).sort(),
      sequence: null,
      override: false,
      audio: { state: 'off', error: null, deviceId: '', label: '', devices: [] },
      audioInput: { ...normalizeAudioInput(read(AUDIO_INPUT_KEY)), test: null },
      director: { mode: 'off', prefs: normalizePreferences(read<{ prefs?: unknown }>(DIRECTOR_KEY)?.prefs), section: 'unknown', confidence: 0, reasons: [], paused: false, suggestion: null, last: null, intensity: null, history: [] },
      rehearsal: OFF_REHEARSAL,
      netAudio: OFF_NET,
      display: { supported: null, enabled: false, screens: [], target: readTarget(read(DISPLAY_KEY)), present: false, windowScreen: null, note: null, askFullscreen: null },
      timing: { prefs: normalizeTiming(read(TIMING_KEY)), reason: null, phrase: null },
      shows: { library: [], activeId: null, runner: newRunner(), summary: null, problems: [], log: [], recovery: null, deferred: 0 },
      link: { state: 'off', error: null, port: null, helper: null, policy: null, discovery: null, peers: 0, tempo: null, phase: null, ageMs: null, launcher: 'unknown', auto: false, restarts: 0, version: null },
      midi: { state: 'off', error: null, ports: [], enabledPorts: Array.isArray(read<{ enabledPorts?: unknown }>(MIDI_KEY)?.enabledPorts) ? (read<{ enabledPorts: unknown[] }>(MIDI_KEY)!.enabledPorts.filter((n): n is string => typeof n === 'string').slice(0, 16)) : [], bindings: normalizeBindings(read<{ bindings?: unknown }>(MIDI_KEY)?.bindings), learn: null, last: null, guard: null, clock: null },
      modulation: { assignments: normalizeAssignments(read(MATRIX_KEY)), profiles: [...BUILTIN_PROFILES, ...((read<unknown[]>(MOD_PROFILES_KEY) ?? []).map((p) => normalizeProfile(p)).filter((p): p is ModulationProfile => p !== null))] },
      output: { state: 'closed', status: null },
      metrics: { uiFps: null, videoFps: null, droppedFrames: 0, totalFrames: 0, storage: null },
      otherWorkstation: false,
      notice: brought.restored + brought.merged ? {
        id: ++this.noticeId, kind: 'info',
        text: `Your Stage D effect chains were restored after an earlier version was used${brought.merged ? '; changes made in the earlier version to existing effects were kept' : ''}.`,
      } : null,
      importProgress: null,
      logoUrl: null,
      global: globalReactive,
      profiles,
      fx,
      overlays,
      globalIntensity,
      globalBranding,
      savedRacks: Object.keys(read<Record<string, unknown>>(RACKS_KEY) ?? {}).sort(),
      strobeArmed: false,
      overlayLibrary: EMPTY_OVERLAY_LIBRARY,
      quickActive: [],
      overlayManual: 0,
      overlayMediaVersion: 0,
      overlayStatus: NO_OVERLAY_REPORT,
      fxStatus: NO_FX_REPORT,
      fxUndo: null,
      upNext: null,
      log: { recording: false, startedAt: null, samples: [], events: [] },
    };
  }

  // ------------------------------------------------------------------ store plumbing
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;

  private set(patch: Partial<ShowSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private setProgram(patch: Partial<ProgramState>, persist = true): void {
    this.set({ program: { ...this.snapshot.program, ...patch } });
    if (persist) this.persist();
    // When the overlays change, their new frame goes out first, so neither window drops one that should be fading.
    if (patch.overlays || patch.overlayControl) this.resolveEffects(Date.now());
    this.broadcastShow();
  }

  private persist(): void {
    const { program: p, shuffle, crossfadeSec, sceneDurationSec, mode, global, globalIntensity, globalBranding } = this.snapshot;
    // What is saved is always the GLOBAL look, never a live preset's own.
    const layers = p.layers.map((l) => (l.id === 'L3' ? { ...l, config: { ...l.config, reactiveStyle: global.style } } : l.id === 'L5' ? withBranding(l, globalBranding) : l));
    write(SETTINGS_KEY, { v: SETTINGS_VERSION, standby: p.standby, loop: this.operatorLoop, loopOverlapSec: this.operatorOverlap, layers, intensity: globalIntensity, reactive: { ...global, routing: undefined, style: undefined, flashSafety: p.reactive.flashSafety }, routing: global.routing, beatSync: p.beatSync, mediaSync: p.mediaSync, bpm: p.bpm, shuffle, crossfadeSec, sceneDurationSec, mode });
  }

  notify(text: string, kind: Notice['kind'] = 'info'): void {
    this.set({ notice: { id: ++this.noticeId, kind, text } });
  }

  dismissNotice(): void {
    this.set({ notice: null });
  }

  // ------------------------------------------------------------------ lifecycle
  async start(): Promise<void> {
    this.channel = new BroadcastChannel(scopedName(CHANNEL_NAME));
    this.channel.onmessage = (event: MessageEvent<ChannelMessage>) => this.receive(event.data);
    this.stops.push(startTicker(33, () => this.tick()));
    const onHide = () => this.post({ from: 'host', type: 'bye', hostId: this.hostId });
    const onVisible = () => { if (document.visibilityState === 'visible') this.resyncPreview(); };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisible);
    let frame = 0;
    const countFrame = () => { this.fpsFrames += 1; frame = window.requestAnimationFrame(countFrame); };
    frame = window.requestAnimationFrame(countFrame);
    this.stops.push(() => { window.removeEventListener('pagehide', onHide); document.removeEventListener('visibilitychange', onVisible); window.cancelAnimationFrame(frame); });
    this.audio.onEnded = () => this.audioInterrupted();
    const onDevices = () => { if (this.snapshot.audio.state === 'reconnecting') { this.audioAttempt = 0; this.retryAudio(250); } };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevices);
    const onVisibility = () => this.logEvent(`workstation window ${document.visibilityState}`);
    document.addEventListener('visibilitychange', onVisibility);
    this.stops.push(() => { navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices); document.removeEventListener('visibilitychange', onVisibility); if (this.audioRetry !== null) window.clearTimeout(this.audioRetry); });
    // Load the first visual that is really available; nothing else is fetched.
    const loadFirst = () => {
      const first = this.snapshot.presets.find((p) => this.isReady(p.id));
      if (first && !this.disposed && !this.snapshot.program.presetId) this.goToPreset(first.id, 0, 'cut');
    };
    await this.refreshLibrary(loadFirst);
    if (this.disposed) return;
    // After the video library, so that the linked show folder is already open for artwork that lives in it.
    void this.studio.load().then(() => { if (!this.disposed) { void this.universal.load(); void this.looks.load(); } });
    if (this.disposed) return;
    loadFirst();
    void this.refreshStorage();
    void this.autoLink();
  }

  /**
   * The launcher's own local server runs the Link helper and tells THIS page (same origin only) the current port and token, so nothing is typed.
   * Not there (another address, an older launcher): the manual fields remain. Asked again whenever the connection is lost, because a restarted
   * helper has new random credentials.
   */
  private linkAsk: number | null = null;
  /** Until when (ms) an absent helper is looked for again, and how often. Opening the page: 10 minutes every 5 s. Start Link Helper: 60 s every second. */
  private linkWatchUntil = Date.now() + 10 * 60_000;
  private linkWatchMs = 5000;
  private linkGen = 0; // bumped by Disconnect and Start: an answer to an older handshake request is ignored
  private linkRequested = false; // Start Link Helper pressed and no helper has answered since
  /**
   * "Start Link Helper": asks macOS to open the installed companion app (BEλR CUBZ // Signal Control Link) through its one fixed address,
   * signalcontrol://start. The address carries no data. Chrome may ask once to allow opening the app. Then the page looks for the helper
   * every second for a minute and connects by itself. Stopping is done in the companion app, never from a web page.
   */
  startLinkHelper(): void {
    if (this.disposed || this.snapshot.link.state === 'connected') return;
    this.linkWatchUntil = Date.now() + 60_000; this.linkWatchMs = 1000; this.linkRequested = true; this.linkGen += 1;
    if (this.snapshot.link.state === 'lost') { this.disconnectLink(false); this.linkCreds = null; this.linkRetryN = 0; } // a new helper has new credentials
    this.set({ link: { ...this.snapshot.link, state: this.snapshot.link.state === 'lost' ? 'off' : this.snapshot.link.state, launcher: 'requested', error: null } }); // until the helper answers (then "running")
    try { window.location.assign('signalcontrol://start'); } catch { /* no handler: reported as missing after the watch */ }
    void this.autoLink();
  }
  private async autoLink(): Promise<void> {
    if (this.disposed || this.snapshot.link.state === 'connected' || this.snapshot.link.state === 'connecting') return;
    const gen = this.linkGen;
    let answer: { installed?: boolean; running?: boolean; port?: number; token?: string; restarts?: number; error?: string | null; version?: string | null } | null = null;
    try { const r = await fetch(this.handshakeUrl(), { cache: 'no-store', credentials: 'omit' }); if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) answer = await r.json(); } catch { /* no launcher here */ }
    const now = this.snapshot.link.state as LinkView['state'];
    if (this.disposed || gen !== this.linkGen || now === 'connected' || now === 'connecting') return;
    const l = this.snapshot.link;
    if (!answer) {
      // Nothing answers yet. Keep looking for a bounded time (fast right after "Start Link Helper", slower after opening the page), so a
      // helper started after the page connects without a Retry. When a Start request finds nothing, say the companion app is missing.
      const watching = Date.now() < this.linkWatchUntil;
      const requested = this.linkRequested;
      this.set({ link: { ...l, launcher: requested && !watching ? 'missing' : requested ? 'requested' : 'absent', auto: false } });
      if (watching) this.askLinkLater(this.linkWatchMs);
      return;
    }
    if (!answer.installed) { this.set({ link: { ...l, launcher: 'not-installed', auto: false } }); return; }
    if (answer.running && Number.isInteger(answer.port) && typeof answer.token === 'string') {
      this.set({ link: { ...l, launcher: 'running', auto: true, restarts: answer.restarts ?? 0, version: typeof answer.version === 'string' && /^\d+\.\d+\.\d+$/.test(answer.version) ? answer.version : null } });
      this.connectLink(answer.port as number, answer.token, true); return;
    }
    this.set({ link: { ...l, launcher: 'starting', auto: true, restarts: answer.restarts ?? 0, error: answer.error ?? null } });
    this.askLinkLater(3000);
  }
  /** The launcher's well-known local address. On the launcher's own page it is same-origin; from the permanent portal it is a cross-origin request the launcher allows only for that portal. */
  private handshakeUrl(): string {
    let lp: string | null = null; try { const v = window.sessionStorage.getItem('sc5.launcher-port'); if (v && /^\d{4,5}$/.test(v)) lp = v; } catch { /* default */ }
    let local = false; try { local = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'; } catch { /* not local */ }
    if (lp === null && local) return '/__link-handshake'; // the launcher serves this very page
    return `http://127.0.0.1:${lp ?? '4477'}/__link-handshake`; // the permanent portal: the launcher on its well-known local port
  }
  private askLinkLater(ms: number): void {
    if (this.linkAsk !== null || this.disposed) return;
    this.linkAsk = window.setTimeout(() => { this.linkAsk = null; void this.autoLink(); }, ms);
  }

  dispose(): void {
    this.disposed = true;
    this.midi.disconnect();
    this.disconnectLink(false);
    this.post({ from: 'host', type: 'bye', hostId: this.hostId });
    for (const stop of this.stops) stop();
    this.stops = [];
    if (this.pendingCueTimer !== null) window.clearTimeout(this.pendingCueTimer);
    this.audio.stop();
    this.deck?.destroy();
    this.deck = null;
    this.overlayStudio?.dispose();
    this.universalLibrary?.dispose();
    this.artworkSupply?.dispose();
    this.artworkSupply = null;
    this.netLink?.close(); this.netLink = null; this.netStream = null;
    this.rehearsalService?.close(); this.rehearsalService = null;
    this.screenDetails?.removeEventListener?.('screenschange', this.onScreensChange); this.screenDetails = null;
    this.channel?.close();
    this.channel = null;
    this.library.dispose();
  }

  /** Called by the preview stage when its video layer exists. */
  attachVideoHost = (element: HTMLDivElement | null): void => {
    if (!element || this.disposed) return;
    if (this.deck) return;
    this.deck = new VideoDeck(element, (id, fresh) => this.library.urlFor(id, fresh), () => this.onDeckChange(), this.library.links);
    this.applyDeckSettings();
    const { presetId, playing } = this.snapshot.program;
    this.deck.setPlaying(playing);
    if (presetId) void this.deck.show(presetId);
  };

  private applyDeckSettings(): void {
    const p = this.snapshot.program;
    this.deck?.setStandbyMode(p.standby);
    this.deck?.configure({ loop: p.loop, overlapSec: p.loopOverlapSec, nativeLoop: p.nativeLoop });
    this.deck?.setBaseRate(this.mediaRate ?? p.rate);
  }

  private onDeckChange(): void {
    if (!this.deck) return;
    this.set({ deck: this.deck.report() });
    this.updateClock(true);
    this.broadcastShow();
  }

  // ------------------------------------------------------------------ the 30 Hz tick
  private tick(): void {
    if (this.disposed) return;
    const now = Date.now();
    this.tickCount += 1;
    if (this.audio.active) {
      // Analysis → (held back by the operator's visual delay, to line up with the room) → everything that reacts. A delay of 0 is the plain latest reading.
      const raw = this.audio.read(this.snapshot.program.reactive);
      if (raw) { this.levelDelay.push(now, raw); this.levels.current = this.levelDelay.read(now, this.snapshot.audioInput.visualDelayMs) ?? raw; } else this.levels.current = null;
    } else if (this.levelDelay.size) this.levelDelay.clear();
    this.features.current = this.audio.active ? this.audio.features : null;
    this.runMatrix(now);
    if (this.tickCount % 6 === 0) this.runLink(now);
    this.runDirector(now);
    this.runShow(now);
    this.rehearsalService?.tick();
    this.resolveEffects(now);
    if (this.tickCount % 3 === 0) {
      this.deck?.tick();
      this.tickSequenceClock(now);
      this.applyMediaSync(now);
    }
    if (this.tickCount % 6 === 0) this.planNext();
    // Synchronisation recovery: which source drives the tempo, how it falls back when one goes quiet, and how it returns (see lib/timingPolicy.ts).
    if (this.tickCount % 6 === 0) this.runTiming(now);
    if (this.tickCount % 8 === 0 && this.deck) { // ~4 Hz UI refresh of the playhead
      this.set({ deck: this.deck.report(), sequence: this.sequenceView(now) });
      const detected = this.levels.current?.detectedBpm ?? null;
      if (detected !== this.snapshot.detectedBpm) this.set({ detectedBpm: detected });
      if (this.syncReadout && (!this.snapshot.mediaSyncView || this.snapshot.mediaSyncView.readout.effective !== this.syncReadout.readout.effective || this.snapshot.mediaSyncView.readout.status !== this.syncReadout.readout.status)) this.set({ mediaSyncView: this.syncReadout });
      if (this.snapshot.tempoSource === 'audio' && detected && Math.abs(detected - this.snapshot.program.bpm) >= 1) this.setProgram({ bpm: clampBpm(detected), beatAnchorMs: now }, false);
      this.needArtwork();
    }
    if (this.tickCount % Math.round(HEARTBEAT_MS / 33) === 0) {
      this.updateClock(false);
      this.broadcastShow();
      this.checkOutput(now);
    }
    if (this.tickCount % 30 === 0) { this.sampleMetrics(now); this.watchEffects(); this.watchOverlays(); this.sampleLog(now); }
    if (this.tickCount % 900 === 0) void this.refreshStorage();
  }

  private sampleMetrics(now: number): void {
    const dm = this.deck?.metrics() ?? { totalFrames: 0, droppedFrames: 0, presentedFrames: 0 };
    const seconds = this.fpsAt ? (now - this.fpsAt) / 1000 : 0;
    const visible = document.visibilityState === 'visible';
    const uiFps = seconds > 0 && visible ? Math.round(this.fpsFrames / seconds) : null;
    const videoFps = seconds > 0 && visible && this.snapshot.deck.status === 'playing' ? Math.round((dm.presentedFrames - this.lastPresented) / seconds) : null;
    this.fpsFrames = 0;
    this.fpsAt = now;
    this.lastPresented = dm.presentedFrames;
    this.set({ metrics: { ...this.snapshot.metrics, uiFps, videoFps, droppedFrames: dm.droppedFrames, totalFrames: dm.totalFrames } });
  }

  async refreshStorage(): Promise<void> {
    const storage = await storageEstimate();
    if (!this.disposed) this.set({ metrics: { ...this.snapshot.metrics, storage } });
  }

  // ------------------------------------------------------------------ clock
  private updateClock(discontinuity: boolean): void {
    const report = this.deck?.report();
    const p = this.snapshot.program;
    const now = Date.now();
    const trusted = document.visibilityState === 'visible' && report && report.presetId === p.presetId && report.status !== 'loading' && report.status !== 'stalled';
    if (trusted) {
      this.clock = { presetId: report.presetId, timeSec: report.timeSec, atMs: now, playing: p.playing && report.status === 'playing', durationSec: report.durationSec, periodSec: report.periodSec, rate: this.mediaRate ?? p.rate, fading: report.fading };
    } else if (discontinuity && this.clock.presetId !== p.presetId) {
      this.clock = { presetId: p.presetId, timeSec: 0, atMs: now, playing: p.playing, durationSec: 0, periodSec: 0, rate: this.mediaRate ?? p.rate, fading: false };
    } else {
      // free-run from the last trusted reading
      const advanced = this.clock.timeSec + (this.clock.playing ? ((now - this.clock.atMs) / 1000) * this.clock.rate : 0);
      const wrapped = p.loop && this.clock.periodSec > 0 ? advanced % this.clock.periodSec : Math.min(advanced, this.clock.durationSec || advanced);
      this.clock = { ...this.clock, timeSec: wrapped, atMs: now, playing: p.playing, rate: this.mediaRate ?? p.rate, fading: false };
    }
  }

  private resyncPreview(): void {
    const report = this.deck?.report();
    if (!this.deck || !report || report.presetId !== this.clock.presetId || !(report.durationSec > 0)) return;
    const expected = this.clock.timeSec + (this.clock.playing ? ((Date.now() - this.clock.atMs) / 1000) * this.clock.rate : 0);
    const wrapped = this.clock.periodSec > 0 ? expected % this.clock.periodSec : expected;
    if (Math.abs(wrapped - report.timeSec) > 0.35) this.deck.seek(wrapped);
    if (this.snapshot.program.playing) this.deck.setPlaying(true);
  }

  // ------------------------------------------------------------------ library
  /** Publishes this machine's media immediately; cloud media is merged in whenever the network answers. */
  async refreshLibrary(afterCloud?: () => void): Promise<void> {
    await this.library.refresh();
    if (this.disposed) return;
    this.publishLibrary();
    await this.refreshLogo();
    void this.library.refreshCloud().then(() => { if (!this.disposed) { this.publishLibrary(); afterCloud?.(); } });
  }

  /** The show folder may have been linked, reconnected or moved: overlay artwork in it must be read again. */
  private reloadArtwork(): void {
    this.setProgram({ graphicsRevision: this.snapshot.program.graphicsRevision + 1 }, false);
    void this.artwork.reload();
  }

  private publishLibrary(): void {
    const presets = presetList(Object.values(this.library.snapshot([]).entries), this.snapshot.presets);
    this.set({ presets, library: this.library.snapshot(presets) });
  }

  /** After any library edit: publish it, and bring the program in line without interrupting the output. */
  private async libraryChanged(presetId?: string): Promise<void> {
    if (this.disposed) return;
    await this.library.refreshThumbs().catch(() => undefined);
    this.publishLibrary();
    const current = this.snapshot.program.presetId;
    // A preset that vanished (an import or undo) leaves its picture playing; the operator chooses what comes next.
    if (current && this.preset(current) && this.library.revision(current) !== this.snapshot.program.mediaRevision) {
      if (!this.isReady(current)) { if (presetId === current) this.notify(`${this.preset(current)!.name}: its new video cannot be played, so the program keeps the current picture.`, 'warn'); }
      else {
        const transition = effectiveTransition(this.profileFor(current), this.snapshot.crossfadeSec);
        this.goToPreset(current, transition.durationSec, transition.type);
      }
    }
    if (!this.snapshot.program.presetId) { const first = this.readyPresets()[0]; if (first) this.goToPreset(first.id, 0, 'cut'); }
    void this.refreshStorage();
  }

  private async refreshLogo(): Promise<void> {
    const url = this.library.snapshot([]).thumbnails[BRAND_THUMB_ID] ?? null;
    this.set({ logoUrl: url });
  }

  isReady(presetId: string): boolean {
    return this.snapshot.library.availability[presetId]?.kind === 'ready';
  }

  preset(presetId: string | null): Preset | undefined {
    return this.snapshot.presets.find((p) => p.id === presetId);
  }

  private universalLibrary: UniversalLibrary | null = null;
  /** The Universal Visual Asset Library (see engine/universalLibrary.ts): import once, use in every role. */
  get universal(): UniversalLibrary {
    return (this.universalLibrary ??= new UniversalLibrary({
      entries: () => this.library.variations.all(),
      presetName: (id) => this.preset(id)?.name ?? id,
      overlayAssets: () => this.snapshot.overlayLibrary.assets,
      findOverlayByFingerprint: (fingerprint) => this.studio.findByFingerprint(fingerprint),
      addOverlayFromPool: (info, fileName, poolName, category) => this.studio.addFromPool(info, fileName, poolName, category),
      addOverlayFromFolder: (path, category) => this.studio.addFromFolder([path], category),
      placeOverlay: (assetId, patch) => this.placeAsset(assetId, patch),
      createCinematic: (name, category) => this.assets.create(name, { category, silent: true }),
      addCinematicFile: (presetId, file, poolName, label) => this.assets.addFiles(presetId, [{ file, ...(poolName ? { poolName } : {}), ...(label ? { label } : {}) }], 'copy'),
      addCinematicFromFolder: (presetId, path) => this.assets.addFromFolder(presetId, path),
      readVariationFile: async (presetId, variationId) => {
        const variation = this.library.variations.find(presetId, variationId);
        const file = variation ? await this.library.variations.file(variation) : null;
        return file ? (file instanceof File ? file : new File([file], variation?.fileName ?? 'media', { type: variation?.mimeType ?? file.type })) : null;
      },
      extraUsage: () => ({ instances: this.overlayInstances(), configurations: this.looks.snapshot.configs.map((c) => ({ id: c.id, name: c.name, assetIds: [], fingerprints: [...Object.values(c.artwork).map((a) => a.fingerprint), ...(c.cinematic?.fingerprint ? [c.cinematic.fingerprint] : [])] })) }),
      readFolderFile: (path) => this.library.folder.fileAtPath(path),
      listFolder: async () => { const dir = await this.library.folder.directory(); return dir ? listFiles(dir) : null; },
      notify: (text, kind) => this.notify(text, kind),
    }));
  }

  private edgeBorderService: EdgeBorderLibrary | null = null;
  /** Named edge-blending and border configurations, reusable across animations (see engine/edgeBorderLibrary.ts). */
  get edgeBorders(): EdgeBorderLibrary { return (this.edgeBorderService ??= new EdgeBorderLibrary()); }

  private portableService: PortableLibrary | null = null;
  /** Backup, restore and folder reconnection (see engine/portableLibrary.ts). Restoring only ever merges. */
  get portable(): PortableLibrary {
    return (this.portableService ??= new PortableLibrary({
      universal: this.universal,
      looks: this.looks,
      entries: () => this.library.variations.all(),
      overlayAssets: () => this.snapshot.overlayLibrary.assets,
      chains: () => ({ global: this.snapshot.fx, saved: this.savedRackMap() }),
      addChains: (chains) => { this.addBundle(Object.fromEntries(Object.entries(chains).map(([name, raw]) => [name, normalizeRack(raw).rack])), []); },
      extras: () => ({ shows: (this.loadShows(), this.snapshot.shows.library), cueSet: this.snapshot.set, cueSets: this.savedSets(), settings: this.exportSettings(), overlayLooks: this.snapshot.overlayLibrary.configs, atmosphereConfigs: read(ATMOS_CONFIGS_KEY) ?? {}, edgeBorderConfigs: this.edgeBorders.exportAll(), mediaSync: this.exportMediaSync(), customEffects: this.customEffects.exportAll(), modulation: this.exportModulation(), audioInput: { gain: this.snapshot.audioInput.gain, gate: this.snapshot.audioInput.gate, visualDelayMs: this.snapshot.audioInput.visualDelayMs } }),
      addModulation: (raw) => this.mergeModulation(raw),
      addShows: (raw, restored) => { this.loadShows(); return this.mergeShows(raw, restored); },
      addAtmospheres: (raw) => this.mergeAtmospheres(raw),
      addOverlayConfigs: (raw, artwork) => this.mergeOverlayConfigs(raw, artwork),
      addCueSet: (raw) => this.mergeCueSet(raw),
      addSettings: (raw, ctx) => this.mergeSettings(raw, ctx),
      addCueSets: (raw) => (raw && typeof raw === 'object' ? Object.values(raw as Record<string, unknown>).reduce<number>((n, one) => n + this.mergeCueSet(one), 0) : 0),
      readVariationFile: async (presetId, variationId) => {
        const variation = this.library.variations.find(presetId, variationId);
        const file = variation ? await this.library.variations.file(variation) : null;
        return file ? (file instanceof File ? file : new File([file], variation?.fileName ?? 'media', { type: variation?.mimeType ?? file.type })) : null;
      },
      readOverlayFile: (assetId, variationId) => this.universal.readOverlayFile(assetId, variationId),
      localMasters: () => this.library.localAssets().map((a) => ({ presetId: a.presetId, name: this.preset(a.presetId)?.name ?? a.presetId, category: this.preset(a.presetId)?.category ?? '', custom: Boolean(this.preset(a.presetId)?.custom), fingerprint: a.fingerprint, fileName: a.fileName, mime: a.mimeType, bytes: a.bytes, durationSec: a.durationSec, width: a.width, height: a.height, verification: a.verification, notes: a.notes.slice(0, 5) })),
      readLocalMaster: (presetId) => this.library.localFile(presetId),
      hasLocalMaster: (presetId) => this.library.hasLocal(presetId),
      restoreLocalMaster: async (presetId, file, meta) => {
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
        const ok = await this.library.restoreLocal(presetId, file, { fileName: String(meta.fileName ?? file.name), mimeType: String(meta.mime ?? ''), fingerprint: String(meta.fingerprint ?? ''), durationSec: num(meta.durationSec), width: num(meta.width), height: num(meta.height), verification: (meta.verification === 'verified' ? 'verified' : 'operator-supplied') as 'verified', notes: Array.isArray(meta.notes) ? meta.notes.filter((n): n is string => typeof n === 'string') : [] });
        if (ok) { this.publishLibrary(); await this.afterMediaChange(); }
        return ok;
      },
      deletePreset: (presetId) => this.assets.delete(presetId),
      presetRecords: () => this.snapshot.presets.map((pr) => { const e = this.library.variations.entry(pr.id); return { presetId: pr.id, custom: Boolean(pr.custom), ...(e?.name ? { name: e.name } : pr.custom ? { name: pr.name } : {}), ...(e?.category ? { category: e.category } : {}), ...(typeof e?.order === 'number' ? { order: e.order } : {}) }; }),
      presetRecord: (presetId) => { const pr = this.preset(presetId); if (!pr) return null; const e = this.library.variations.entry(presetId); return { custom: Boolean(pr.custom), ...(e?.name ? { name: e.name } : {}), ...(e?.category ? { category: e.category } : {}) }; },
      renamePreset: (presetId, name) => this.assets.rename(presetId, name),
      setPresetCategory: (presetId, category) => this.assets.setCategory(presetId, category),
      thumbnails: async () => { const { listThumbs } = await import('../media/localStore'); const out: Record<string, string> = {}; for (const r of await listThumbs()) { if (r.blob.size > 600_000) continue; out[r.presetId] = await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(r.blob); }); } return out; },
      addThumbnail: async (presetId, blob) => { const { putThumb } = await import('../media/localStore'); await putThumb(presetId, blob); await this.refreshLibrary(); },
      hasOfficialPreset: (presetId) => { const pr = this.preset(presetId); return Boolean(pr && !pr.custom); },
      createPreset: (name, category) => this.assets.create(name, { category, silent: true }).then((r) => (typeof r === 'string' ? r : (r as { id?: string } | null)?.id ?? null)),
      addVariationFile: (presetId, file, poolName, label) => this.assets.addFiles(presetId, [{ file, poolName, label }], 'copy'),
      addCustomEffects: (raw) => this.customEffects.merge(raw),
      addEdgeBorder: (raw) => this.edgeBorders.merge(raw),
      addMediaSync: (raw) => this.mergeMediaSync(raw),
      listFolder: async () => { const dir = await this.library.folder.directory(); return dir ? listFiles(dir) : null; },
      readFolderFile: (path) => this.library.folder.fileAtPath(path),
      fingerprint: (file) => fingerprintBlob(file),
      device: () => `${navigator.platform || 'computer'}`,
      notify: (text, kind) => this.notify(text, kind),
    }));
  }

  private looksService: VisualConfigs | null = null;
  /** Saved complete looks and performance banks (see engine/visualConfigs.ts). Recall never touches flash safety, bypass, blackout or strobe arming. */
  get looks(): VisualConfigs {
    return (this.looksService ??= new VisualConfigs({
      capture: () => this.captureLook(),
      current: () => ({ fx: this.liveRack(), overlays: this.liveOverlays() }),
      findOverlayByFingerprint: (fingerprint) => this.studio.findByFingerprint(fingerprint)?.id,
      localPresetFor: (c) => this.presetHolding(c),
      apply: (plan, how) => this.applyLook(plan, how),
      cueNext: (presetId) => this.cueNext(presetId),
      notify: (text, kind) => this.notify(text, kind),
    }));
  }

  private captureLook(): CaptureInput {
    const p = this.snapshot.program;
    const entry = p.presetId ? this.library.variations.entry(p.presetId) : undefined;
    const variation = entry?.variations.find((v) => v.id === p.variationId) ?? entry?.variations.find((v) => v.id === entry.activeId);
    const overlays = this.liveOverlays();
    const artwork: CaptureInput['artwork'] = {};
    for (const o of overlays) {
      const asset = o.assetId ? this.snapshot.overlayLibrary.assets.find((a) => a.id === o.assetId) : undefined;
      const v = asset ? variationFor(asset, o.variationId) : null;
      if (asset && v?.fingerprint) artwork[asset.id] = { fingerprint: v.fingerprint, name: asset.name };
    }
    return {
      presetId: p.presetId, fingerprint: variation?.fingerprint ?? '', fx: this.liveRack(), overlays, artwork,
      layers: p.layers.map((l) => ({ id: l.id, visible: l.visible, opacity: l.opacity, blend: l.blend })),
      rate: p.rate, loop: p.loop, loopOverlapSec: p.loopOverlapSec, ...(p.mediaSync ? { mediaSync: p.mediaSync } : {}), transitionType: p.transitionType, transitionSec: this.snapshot.crossfadeSec,
      intensity: p.intensity, reactive: { sensitivity: p.reactive.sensitivity, smoothing: p.reactive.smoothing, intensity: p.reactive.intensity }, bpm: p.bpm, beatSync: p.beatSync,
    };
  }

  /** The preset that holds this media on this computer: by file identity first, then by the same preset number. */
  private presetHolding(c: { presetId: string; fingerprint: string }): string | null {
    if (c.fingerprint) {
      const found = this.library.variations.all().find((e) => e.variations.some((v) => v.fingerprint === c.fingerprint));
      if (found && this.preset(found.presetId)) return found.presetId;
    }
    const same = this.preset(c.presetId);
    if (!same) return null;
    if (!c.fingerprint) return same.id;
    const entry = this.library.variations.entry(same.id);
    return !entry?.variations.length ? same.id : null;
  }

  private applyLook(plan: RecallPlan, how: RecallHow): void {
    // A look the director asked for is not "a hand on the controls", even when it waits for the next bar before it is applied.
    if (this.directorActing) this.directorLookApplied = true; else if (this.directorPending > 0) this.directorPending -= 1; else this.noteManual();
    const fade = Math.max(0, how.crossfadeSec);
    const run = () => {
      if (this.disposed) return;
      for (const step of plan.steps) {
        switch (step.kind) {
          case 'cinematic': if (this.isReady(step.presetId)) this.goToPreset(step.presetId, fade, fade > 0 ? 'crossfade' : 'cut'); else this.notify(`Preset ${step.presetId} is not ready, so the look kept the current cinematic.`, 'warn'); break;
          case 'layers': for (const l of step.layers) this.setLayer(l.id, { visible: l.visible, opacity: l.opacity, blend: l.blend }); break;
          case 'playback': this.setRate(step.rate); this.setLoop(step.loop); this.setLoopOverlap(step.loopOverlapSec); if (step.sync) this.setMediaSync(step.sync.mode === 'free' && Object.keys(step.sync).length === 1 ? undefined : step.sync); break;
          case 'intensity': this.setIntensity(step.value); break;
          case 'reactive': this.setReactive({ sensitivity: step.sensitivity, smoothing: step.smoothing, intensity: step.intensity }); break;
          case 'tempo': this.setBpm(step.bpm, 'manual'); this.setBeatSync(step.beatSync); break;
          case 'fx': this.editRack(() => step.rack, 'Recalled a saved look'); break;
          case 'overlays': this.applyOverlays(fade > 0 ? step.items.map((o) => ({ ...o, fadeInMs: Math.max(o.fadeInMs ?? 0, Math.round(fade * 1000)) })) : step.items, 'replace'); break;
        }
      }
    };
    if (how.when === 'now') { run(); return; }
    const p = this.snapshot.program;
    const period = (60_000 / Math.max(40, p.bpm)) * (how.when === 'bar' ? 4 : 1);
    const t = Date.now();
    const next = p.beatAnchorMs + Math.ceil((t - p.beatAnchorMs) / period) * period;
    const wait = Math.max(0, Math.min(period, next - t));
    this.notify(`The look arrives on the next ${how.when === 'bar' ? 'bar' : 'beat'} (${(wait / 1000).toFixed(1)} s) at ${Math.round(p.bpm)} BPM.`, 'info');
    window.setTimeout(run, wait);
  }

  activeBank(): string { return read<string>(ACTIVE_BANK_KEY) ?? ''; }
  setActiveBank(id: string): void { write(ACTIVE_BANK_KEY, id); }
  bankFade(): number { return read<number>(BANK_FADE_KEY) ?? 0; }
  setBankFade(seconds: number): void { write(BANK_FADE_KEY, Math.min(20, Math.max(0, seconds))); }

  /** The bank whose slots the Alt+number keys fire (chosen in Engine → Looks). */
  fireBankSlot(slot: number): boolean {
    const bankId = read<string>(ACTIVE_BANK_KEY);
    if (!bankId) return false;
    const crossfadeSec = read<number>(BANK_FADE_KEY) ?? 0;
    return this.looks.fire(bankId, slot, { when: 'now', crossfadeSec });
  }

  /** Every overlay instance that shows artwork, wherever it is kept: the live look, each preset's own look, saved looks. */
  private overlayInstances(): { where: string; itemId: string; name: string; assetId: string; role?: string }[] {
    const out: { where: string; itemId: string; name: string; assetId: string; role?: string }[] = [];
    const push = (where: string, items: readonly OverlayItem[]) => { for (const o of items) if (o.assetId) out.push({ where, itemId: o.id, name: o.name, assetId: o.assetId, ...(o.role ? { role: o.role } : {}) }); };
    push('the live look', this.snapshot.overlays);
    for (const [id, profile] of Object.entries(this.snapshot.profiles)) if (profile.overlays) push(`preset ${id}`, profile.overlays);
    for (const config of this.snapshot.overlayLibrary.configs) push(`saved look “${config.name}”`, config.items);
    return out;
  }

  private pictureBatch: PictureBatch | null = null;
  /** Bulk import of pictures and videos as presets (see engine/pictureBatch.ts). */
  get pictures(): PictureBatch {
    return (this.pictureBatch ??= new PictureBatch({
      library: this.library,
      create: (name, options) => this.assets.create(name, options),
      addFiles: (presetId, picks, mode) => this.assets.addFiles(presetId, picks, mode),
      delete: (presetId) => this.assets.delete(presetId),
      notify: (text, kind) => this.notify(text, kind),
      storage: () => storageEstimate(),
    }));
  }

  async importMedia(presetId: string, file: File, allowReplacement = false) {
    const preset = this.preset(presetId);
    if (!preset) return { ok: false as const, error: 'Unknown preset.' };
    this.set({ importProgress: { presetId, fraction: 0 } });
    let lastShown = 0;
    const result = await this.library.importFile(preset, file, {
      allowReplacement,
      onProgress: (fraction) => { if (fraction - lastShown >= 0.02 || fraction === 1) { lastShown = fraction; this.set({ importProgress: { presetId, fraction } }); } },
    });
    this.set({ importProgress: null });
    if (result.ok) {
      this.publishLibrary();
      this.notify(`${preset.name}: video ready (${result.verification === 'verified' ? 'verified against the imported master' : 'operator-supplied'}${result.origin === 'session' ? ', this session only' : ''}).`, result.origin === 'session' || result.notes.length ? 'warn' : 'info');
      const p = this.snapshot.program;
      if (p.presetId === null || p.presetId === presetId) this.goToPreset(presetId, p.presetId ? this.snapshot.crossfadeSec : 0, 'crossfade');
      void this.refreshStorage();
      void this.assets.thumbnailIfMissing(presetId);
    } else if (!result.needsConfirmation) this.notify(result.error, 'error');
    return result;
  }

  async removeLocalMedia(presetId: string): Promise<void> {
    await this.library.remove(presetId);
    this.publishLibrary();
    if (this.snapshot.program.presetId === presetId && !this.isReady(presetId)) {
      this.deck?.clear();
      this.setProgram({ presetId: null }, false);
    }
    void this.refreshStorage();
  }

  async assignThumbnail(presetId: string, file: File): Promise<void> {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 5_000_000) { this.notify('Thumbnails must be a JPEG, PNG or WebP under 5 MB.', 'error'); return; }
    try { await putThumb(presetId, file); await this.refreshLibrary(); } catch { this.notify('Private browser storage is unavailable.', 'error'); }
  }

  async resetThumbnail(presetId: string): Promise<void> {
    await deleteThumb(presetId).catch(() => undefined);
    await this.refreshLibrary();
  }

  async setLogo(file: File | null): Promise<void> {
    if (file) await this.assignThumbnail(BRAND_THUMB_ID, file);
    else await this.resetThumbnail(BRAND_THUMB_ID);
    if (file) this.setLayerConfig('L5', { logo: true });
    this.setProgram({ logoRevision: this.snapshot.program.logoRevision + 1 }, false);
  }

  artworkUrl = (presetId: string): string | null => this.snapshot.library.thumbnails[presetId] ?? null;

  /** Loads artwork files named by preset number ("001.jpg", "002 Submerged.png") into this browser. */
  async importArtwork(files: readonly File[]): Promise<number> {
    let count = 0;
    for (const file of files) {
      const id = /^(\d{3})(?=[\s._-])/.exec(file.name)?.[1];
      if (!id || !this.preset(id) || !/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 5_000_000) continue;
      try { await putThumb(id, file); count += 1; } catch { this.notify('Private browser storage is unavailable.', 'error'); break; }
    }
    await this.refreshLibrary();
    this.notify(count ? `Loaded artwork for ${count} preset${count === 1 ? '' : 's'}.` : 'No files were named by preset number (001.jpg, 002.jpg …).', count ? 'info' : 'warn');
    return count;
  }

  // ------------------------------------------------------------------ linked local media
  private async afterMediaChange(): Promise<void> {
    await this.refreshLibrary();
    const p = this.snapshot.program;
    if (p.presetId && !this.isReady(p.presetId)) { this.deck?.clear(); this.setProgram({ presetId: null }, false); }
    const current = this.snapshot.program.presetId;
    if (current && this.library.revision(current) !== this.snapshot.program.mediaRevision) this.goToPreset(current, 0, 'cut');
    if (!this.snapshot.program.presetId) { const first = this.readyPresets()[0]; if (first) this.goToPreset(first.id, 0, 'cut'); }
  }

  async linkFolder(manifestText?: string): Promise<void> {
    let manifest = null;
    if (manifestText !== undefined) {
      const parsed = parseMediaManifest(manifestText);
      if (!parsed.ok) { this.notify(parsed.error, 'error'); return; }
      manifest = parsed.manifest;
    }
    let summary;
    try { summary = await this.library.linkFolder(this.snapshot.presets, manifest); } catch { this.notify('That folder could not be read.', 'error'); return; }
    if (!summary) return;
    for (const preset of this.snapshot.presets) if (this.library.variations.active(preset.id)?.source.kind === 'folder') this.library.bump(preset.id);
    await this.afterMediaChange();
    this.reloadArtwork();
    const names = summary.linked.map((id) => this.preset(id)?.shortName ?? id).join(', ');
    this.notify(summary.linked.length ? `Linked ${summary.linked.length} preset video(s) from the original files (${names})${summary.artwork ? ` and ${summary.artwork} artwork file(s)` : ''}.${summary.problems.length ? ` ${summary.problems.join(' ')}` : ''}` : `No preset videos were recognised in that folder.${summary.artwork ? ` Loaded ${summary.artwork} artwork file(s).` : ''} ${summary.problems.join(' ')}`.trim(), summary.problems.length || !summary.linked.length ? 'warn' : 'info');
  }

  /** One click: the linked folder first; individually added files on the same or following clicks. */
  async reconnectFolder(): Promise<void> {
    if (this.library.folder.state.kind !== 'needs-permission') { await this.assets.reconnectFiles(); await this.afterMediaChange(); return; }
    const granted = await this.library.folder.reconnect().catch(() => false);
    await this.library.variations.checkAll().catch(() => undefined);
    for (const preset of this.snapshot.presets) if (this.library.variations.active(preset.id)?.source.kind === 'folder') this.library.bump(preset.id);
    await this.afterMediaChange();
    this.reloadArtwork();
    const left = this.library.variations.needingPermission().length;
    this.notify(!granted ? 'Chrome did not grant access to the folder.' : left ? `Local media folder reconnected. ${left} individually added file(s) still need permission: press Reconnect again.` : 'Local media folder reconnected.', granted && !left ? 'info' : 'warn');
  }

  async unlinkFolder(): Promise<void> {
    await this.library.unlinkFolder();
    await this.afterMediaChange();
    this.reloadArtwork();
  }

  /** Plays a chosen file from where it is, for this tab only (no copy). */
  async playFromFile(presetId: string, file: File, allowReplacement = false) {
    const preset = this.preset(presetId);
    if (!preset) return { ok: false as const, error: 'Unknown preset.' };
    const result = await this.library.useFile(preset, file, { allowReplacement });
    if (result.ok) {
      await this.afterMediaChange();
      this.notify(`${preset.name}: playing from the chosen file (this session only${result.verification === 'verified' ? ', verified' : ''}).`, result.notes.length ? 'warn' : 'info');
    } else if (!result.needsConfirmation) this.notify(result.error, 'error');
    return result;
  }

  manifestTemplate(): string {
    return manifestTemplate(this.snapshot.presets);
  }

  readonly manifestFileName = MANIFEST_FILE_NAME;

  // ------------------------------------------------------------------ performance log
  startLog(): void {
    this.lastLogAt = 0;
    this.set({ log: { recording: true, startedAt: new Date().toISOString(), samples: [], events: [] } });
    this.logEvent('recording started');
  }

  stopLog(): void {
    this.logEvent('recording stopped');
    this.set({ log: { ...this.snapshot.log, recording: false } });
  }

  private logEvent(what: string): void {
    if (!this.snapshot.log.recording || this.snapshot.log.events.length > 2000) return;
    this.set({ log: { ...this.snapshot.log, events: [...this.snapshot.log.events, { at: new Date().toISOString(), what }] } });
  }

  private sampleLog(now: number): void {
    if (!this.snapshot.log.recording || now - this.lastLogAt < LOG_EVERY_MS || this.snapshot.log.samples.length > 3000) return;
    this.lastLogAt = now;
    const s = this.snapshot;
    const m = this.deck?.metrics();
    const o = s.output.state === 'connected' ? s.output.status : null;
    const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const sample: LogSample = {
      at: new Date(now).toISOString(), preset: s.program.presetId, status: s.deck.status, playing: s.program.playing, timeSec: Math.round(s.deck.timeSec * 10) / 10,
      loops: s.deck.loopCount, recoveries: s.deck.recoveries, workstationVisible: document.visibilityState === 'visible', uiFps: s.metrics.uiFps, videoFps: s.metrics.videoFps,
      droppedFrames: m?.droppedFrames ?? null, totalFrames: m?.totalFrames ?? null, maxGapMs: m?.maxGapMs ?? null, gapsOver100: m?.gapsOver100 ?? null,
      projector: s.output.state, projectorVisible: o?.visible ?? null, projectorDriftMs: o?.driftMs ?? null, projectorDropped: o?.droppedFrames ?? null,
      projectorTotal: o?.totalFrames ?? null, projectorMaxGapMs: o?.maxGapMs ?? null, projectorGapsOver100: o?.gapsOver100 ?? null,
      fxPasses: this.fxReport.current.passes, fxLevel: this.fxReport.current.level, fxFrameMs: this.fxReport.current.frameMs, fxBypass: s.program.fxBypass, fxContextLosses: this.fxReport.current.contextLosses,
      projectorFxPasses: o?.fxPasses ?? null, projectorFxLevel: o?.fxLevel ?? null, projectorFxFrameMs: o?.fxFrameMs ?? null, projectorFxContextLosses: o?.fxContextLosses ?? null,
      overlaysShown: this.overlayReport.current.shown, overlayGenerators: this.overlayReport.current.generators, overlayVideos: this.overlayReport.current.videos, overlayGeneratorMs: this.overlayReport.current.generatorMs, overlayBypass: s.program.overlayControl.bypass,
      projectorOverlaysShown: o?.overlays.shown ?? null, projectorOverlayGenerators: o?.overlays.generators ?? null, projectorOverlayGeneratorMs: o?.overlays.generatorMs ?? null,
      audio: s.audio.state, heapMB: memory ? Math.round(memory.usedJSHeapSize / 1e5) / 10 : null,
    };
    this.set({ log: { ...this.snapshot.log, samples: [...this.snapshot.log.samples, sample] } });
  }

  exportLog(): string {
    const { startedAt, samples, events } = this.snapshot.log;
    return `${JSON.stringify({ startedAt, userAgent: navigator.userAgent, screen: `${window.screen.width}x${window.screen.height}@${window.devicePixelRatio}`, samples, events }, null, 1)}\n`;
  }

  // ------------------------------------------------------------------ transport
  /** Operator selection from the library or grid. */
  selectPreset(presetId: string): boolean {
    this.noteHand();
    this.noteManual();
    this.set({ focusedId: presetId });
    const preset = this.preset(presetId);
    if (!preset) return false;
    if (this.sequenceState && this.snapshot.mode === 'sequence') {
      this.notify('Automatic mode is running the set. Stop it, or switch to Hybrid to override by hand.', 'warn');
      return false;
    }
    if (!this.isReady(presetId)) {
      const found = this.snapshot.library.availability[presetId];
      const why = found?.kind === 'missing' && found.reason.startsWith('variation-') ? (found.reason === 'variation-permission' ? `press “Reconnect local media” for “${found.label}”` : `its video “${found.label}” is missing: relink it in Library`) : preset.video ? 'import its video in Library to use it' : 'awaiting its video asset';
      this.notify(`${preset.name}: ${why}. The program output is unchanged.`, 'warn');
      return false;
    }
    if (this.sequenceState && this.snapshot.mode === 'hybrid') this.set({ override: true });
    const transition = effectiveTransition(this.profileFor(presetId), this.snapshot.crossfadeSec);
    this.goToPreset(presetId, transition.durationSec, transition.type);
    return true;
  }

  private goToPreset(presetId: string, transitionSec: number, transitionType: ProgramState['transitionType']): void {
    const preset = this.preset(presetId);
    if (!preset) return;
    const p = this.snapshot.program;
    const revision = this.library.revision(presetId);
    if (p.presetId === presetId && p.mediaRevision === revision && this.snapshot.deck.presetId === presetId) return;
    this.set({ focusedId: presetId });
    const attempt = ++this.switchAttempt;
    const variationId = this.library.mediaKey(presetId);
    if (this.cuedPresetId === presetId) this.cuedPresetId = null;
    // Overlays that come and go with this change take as long as the picture does.
    this.overlaySwitch = { atMs: Date.now(), sec: transitionType === 'cut' ? 0 : transitionSec };
    this.setProgram({ presetId, variationId, mediaRevision: revision, next: this.snapshot.program.next?.presetId === presetId ? null : this.snapshot.program.next, transitionSec: transitionType === 'cut' ? 0 : transitionSec, transitionType, ...this.loopPatch(presetId), ...this.presetPatch(presetId) }, false);
    this.applyDeckSettings();
    void this.deck?.show(presetId, { transitionSec, transition: transitionType, key: mediaKeyOf(presetId, variationId, revision) }).then((ok) => {
      if (!ok && attempt === this.switchAttempt) this.keepPlaying();
      // Linked and session media: hand the projector the same file, so it needs no permission of its own.
      if (ok && this.snapshot.output.state === 'connected' && this.library.sessionFile(presetId)) this.broadcastShow(true);
      if (!ok && this.deck?.report().error) this.notify(`${preset.name}: ${this.deck.report().error}`, 'error');
      // A file that vanished while the workstation was open: show it as missing now, not at the next re-check.
      const active = ok ? null : this.library.variations.active(presetId);
      if (active) void this.library.variations.check(active).then(() => { if (!this.disposed) this.publishLibrary(); });
    });
  }

  /** The loop setting of whatever this preset plays: its on-air variation, else its automatic original. */
  private loopSetting(presetId: string): LoopSetting {
    return this.library.variations.active(presetId)?.loop ?? this.library.variations.entry(presetId)?.loop ?? DEFAULT_LOOP;
  }

  /** How a loop setting plays for this preset. The program and the Library preview both use this. */
  resolveLoop(presetId: string, setting: LoopSetting, isVariation: boolean, operatorLoop = this.operatorLoop) {
    const preset = this.preset(presetId);
    // The folder manifest's overlap belongs to the file it names, not to variations added here.
    const named = isVariation ? undefined : this.library.folder.manifestEntry(presetId)?.loopOverlapSec;
    const presetOverlapSec = named ?? (preset?.video ? preset.loop.overlapSec : this.operatorOverlap);
    return effectiveLoop(setting, { presetOverlapSec, presetNative: preset?.loop.mode === 'native', operatorLoop });
  }

  private loopPatch(presetId: string): Pick<ProgramState, 'loop' | 'loopOverlapSec' | 'nativeLoop'> {
    const result = this.resolveLoop(presetId, this.loopSetting(presetId), Boolean(this.library.variations.active(presetId)));
    return { loop: result.loop, loopOverlapSec: result.loop ? result.overlapSec : this.snapshot.program.loopOverlapSec, nativeLoop: result.nativeLoop };
  }

  /**
   * The video just asked for could not be shown. The picture that was playing is still playing: put the program (and
   * with it the projector, layers and effects) back to describing that, rather than something that is not on screen.
   */
  private keepPlaying(): void {
    const showing = this.deck?.report().activeKey;
    if (!showing || this.disposed) return;
    const [presetId, variationId, mediaRevision] = showing.split('|');
    const preset = this.preset(presetId);
    if (!preset || mediaRevision === undefined) return;
    this.set({ focusedId: presetId });
    this.setProgram({ presetId, variationId, mediaRevision: Number(mediaRevision), transitionSec: 0, transitionType: 'cut', ...this.loopPatch(presetId), ...this.presetPatch(presetId) }, false);
    this.applyDeckSettings();
  }

  // ------------------------------------------------------------------ the next cue
  /** Cue a preset to come next (null clears). It is prepared in the background; nothing changes on air. */
  cueNext(presetId: string | null): void {
    if (presetId) {
      const preset = this.preset(presetId);
      if (!preset) return;
      if (this.sequenceState && this.snapshot.mode === 'sequence') { this.notify('Automatic mode is running the set. Switch to Hybrid to cue by hand.', 'warn'); return; }
      if (presetId === this.snapshot.program.presetId) { this.notify(`${preset.name} is already on the program.`, 'info'); return; }
    }
    this.cuedPresetId = presetId === this.cuedPresetId ? null : presetId;
    this.planNext();
  }

  /** Seconds until the scheduled next cue, while a set is running. */
  nextDueSec(): number | null {
    const state = this.sequenceState;
    const cue = state ? this.snapshot.set.cues.find((x) => x.id === state.cueId) : undefined;
    return state && cue ? Math.max(0, cue.durationSec - elapsedSec(state, Date.now())) : null;
  }

  /** Put what is shown as next on air now. */
  takeNext(): void {
    this.noteManual();
    const target = this.snapshot.upNext?.target;
    if (!target) return;
    if (target.source === 'set') this.triggerCue(target.cueId);
    else this.selectPreset(target.presetId);
  }

  setStandby(mode: StandbyMode): void {
    this.setProgram({ standby: normalizeStandby(mode) });
    this.applyDeckSettings();
    this.planNext();
  }

  /** Works out what comes next, asks the players to prepare exactly that, and reports how ready it is. */
  private planNext(): void {
    if (this.disposed) return;
    const now = Date.now();
    const sequence = this.sequenceState ? { cueId: this.sequenceState.cueId, elapsedSec: elapsedSec(this.sequenceState, now) } : null;
    const program = this.snapshot.program;
    if (this.cuedPresetId && !this.preset(this.cuedPresetId)) this.cuedPresetId = null;
    const target = nextTarget({ cued: this.cuedPresetId ?? this.showNextPreset(), programPresetId: program.presetId, sequence, cues: this.snapshot.set.cues, setLoops: this.snapshot.set.loop, override: this.snapshot.override });
    const playable = target !== null && target.presetId !== program.presetId && this.isReady(target.presetId);
    const next = playable ? { presetId: target.presetId, variationId: this.library.mediaKey(target.presetId), mediaRevision: this.library.revision(target.presetId) } : null;
    const key = next ? mediaKeyOf(next.presetId, next.variationId, next.mediaRevision) : '';
    const sent = program.next ? mediaKeyOf(program.next.presetId, program.next.variationId, program.next.mediaRevision) : '';
    // The artwork the next preset's overlays need is read ahead of time, in both windows.
    const nextLooks = target && playable ? this.composed(this.baseOverlays(target.presetId)) : [];
    const nextArtwork = referencedAssets(nextLooks);
    if (key !== sent || JSON.stringify(nextArtwork) !== JSON.stringify(program.nextArtwork)) { this.setProgram({ next, nextArtwork }, false); if (nextArtwork.length) this.needArtwork(); }
    this.deck?.cue(next ? { presetId: next.presetId, key } : null);

    let upNext: UpNext | null = null;
    if (target) {
      const report = this.deck?.report();
      const own = report?.next && report.next.key === key ? report.next : null;
      const linked = this.snapshot.output.state === 'connected' ? this.snapshot.output.status : null;
      const projector: CueState | null = linked && key ? (linked.next && linked.next.key === key ? linked.next.state : 'preparing') : null;
      let preview: CueState = own?.state ?? 'preparing';
      let detail = '';
      if (target.presetId === program.presetId) { preview = 'ready'; detail = 'Same preset as on air: nothing to load.'; }
      else if (!playable) { preview = 'unavailable'; detail = this.whyUnavailable(target.presetId); }
      else if (program.standby === 'off') { preview = 'off'; detail = 'Preloading is off (Settings): it loads when taken.'; }
      else if (preview === 'waiting') detail = own?.why === 'loop' ? 'Waiting: the loop on air needs the spare player first.' : 'Waiting for the change on air to finish.';
      else if (preview === 'unavailable') detail = own?.error ?? 'It could not be loaded.';
      const state = preview === 'unavailable' || preview === 'off' || target.presetId === program.presetId ? preview : combinedState(preview, projector);
      if (!detail && state === 'preparing' && projector && projector !== 'ready' && preview === 'ready') detail = 'The projector is still preparing it.';
      // Overlay artwork never holds a cue back: the video is what must be ready. It is only reported.
      const waiting = nextArtwork.filter((ref) => this.artwork.artwork(ref.assetId, ref.variationId || undefined).state !== 'ready');
      if (waiting.length) detail = `${detail}${detail ? ' ' : ''}${waiting.length} overlay picture${waiting.length === 1 ? ' is' : 's are'} not ready in this window.`;
      else if (linked && nextArtwork.length && !linked.overlays.nextReady) detail = `${detail}${detail ? ' ' : ''}The projector is still reading the next overlays.`;
      const limited = report?.limited ?? linked?.limited ?? null;
      if (limited) detail = `${detail}${detail ? ' ' : ''}${limited === 'off' ? 'Playback suffered, so preloading is paused for a while.' : 'Playback suffered, so only two players are used for now.'}`;
      upNext = { target, state, detail, preview, projector: target.presetId === program.presetId || !playable ? null : projector };
      // A file the projector may not be able to read itself is handed over as soon as the preview has it.
      if (playable && own?.state === 'ready' && key !== this.nextSentKey && this.library.sessionFile(next!.presetId)) { this.nextSentKey = key; this.broadcastShow(false, true); }
    }
    if (!next) this.nextSentKey = '';
    if (JSON.stringify(upNext && { ...upNext, target: { ...upNext.target, inSec: undefined } }) !== JSON.stringify(this.snapshot.upNext && { ...this.snapshot.upNext, target: { ...this.snapshot.upNext.target, inSec: undefined } })) this.set({ upNext });
  }

  private whyUnavailable(presetId: string): string {
    const found = this.snapshot.library.availability[presetId];
    if (found?.kind !== 'missing') return 'No video is available for it.';
    if (found.reason === 'needs-permission' || found.reason === 'variation-permission') return 'Press “Reconnect local media” first.';
    return found.reason === 'not-produced' || found.reason === 'not-imported' ? 'It has no video on this machine.' : 'Its video is missing: relink it in Library.';
  }

  setPlaying(playing: boolean): void {
    const now = Date.now();
    if (this.sequenceState) this.sequenceState = playing ? resumeSequence(this.sequenceState, now) : pauseSequence(this.sequenceState, now);
    if (!playing) this.updateClock(false);
    this.setProgram({ playing }, false);
    this.deck?.setPlaying(playing);
    this.updateClock(true);
    this.set({ sequence: this.sequenceView(now) });
  }

  togglePlay(): void {
    if (this.snapshot.deck.status === 'ended') { this.restart(); this.setPlaying(true); return; }
    this.setPlaying(!this.snapshot.program.playing);
  }

  restart(): void {
    this.deck?.restart();
    this.setProgram({ restartNonce: this.snapshot.program.restartNonce + 1 }, false);
  }

  seek(timeSec: number): void {
    this.deck?.seek(timeSec);
    this.updateClock(true);
    this.setProgram({ seekNonce: this.snapshot.program.seekNonce + 1 }, false);
  }

  readyPresets(): Preset[] {
    return this.snapshot.presets.filter((p) => this.isReady(p.id));
  }

  /** Previous / next among presets that actually have video; Shuffle makes "next" a random different one. */
  step(direction: 1 | -1): void {
    const ready = this.readyPresets();
    if (ready.length < 2) { this.notify('Only one preset has video on this machine.', 'info'); return; }
    const at = Math.max(0, ready.findIndex((p) => p.id === this.snapshot.program.presetId));
    let target = ready[(at + direction + ready.length) % ready.length];
    if (this.snapshot.shuffle && direction === 1) {
      const others = ready.filter((p) => p.id !== this.snapshot.program.presetId);
      target = others[Math.floor(Math.random() * others.length)];
    }
    this.selectPreset(target.id);
  }

  setLoop(loop: boolean): void {
    this.operatorLoop = loop;
    const id = this.snapshot.program.presetId;
    const once = Boolean(id) && this.loopSetting(id!).mode === 'once';
    if (loop && once) this.notify('This video is set to play once (Library tab). The loop switch applies to the others.', 'info');
    this.setProgram({ loop: loop && !once });
    this.applyDeckSettings();
  }

  setShuffle(shuffle: boolean): void {
    this.set({ shuffle });
    this.persist();
  }

  setRate(rate: number): void {
    this.noteHand();
    this.updateClock(false);
    this.setProgram({ rate: Math.min(2, Math.max(0.25, rate)) }, false);
    this.applyDeckSettings();
    this.updateClock(true);
  }

  /** The operator's emergency blackout. Only the operator (key, button, MIDI, projector window) sets or clears it; a show never does. */
  setBlackout(blackout: boolean): void {
    this.noteHand();
    this.noteManual();
    this.setProgram({ blackout }, false);
  }

  /** A blackout a show scheduled (its own state, so it can never release the operator's). The picture is dark while either is on. */
  private setShowBlackout(showBlackout: boolean): void {
    if (this.snapshot.program.showBlackout === showBlackout) return;
    this.setProgram({ showBlackout }, false);
    this.showApplyLog(showBlackout ? 'scheduled blackout on' : 'scheduled blackout off');
  }

  /** The operator lifts a blackout the show put on (a hand on the controls). The operator's own blackout is not touched. */
  liftShowBlackout(): void { this.noteHand(); this.setProgram({ showBlackout: false }, false); }

  setLoopOverlap(seconds: number): void {
    this.operatorOverlap = Math.min(10, Math.max(0, seconds));
    this.setProgram({ loopOverlapSec: this.operatorOverlap });
    this.applyDeckSettings();
  }

  // ------------------------------------------------------------------ layers, intensity, reactive
  setLayer(id: LayerId, patch: Partial<Pick<Layer, 'visible' | 'opacity' | 'blend'>>): void {
    this.noteHand();
    const layers = this.snapshot.program.layers.map((l) => (l.id === id ? { ...l, ...patch } : l));
    if (id === 'L5') this.keepBranding(brandingOf(layers.find((l) => l.id === 'L5')!));
    this.setProgram({ layers });
  }

  private keepBranding(branding: Branding): void {
    const id = this.snapshot.program.presetId;
    const profile = this.profileFor(id);
    if (id && profile?.branding) this.storeProfile(id, { ...profile, branding });
    else this.set({ globalBranding: branding });
  }

  setLayerConfig(id: LayerId, patch: Partial<LayerConfig>): void {
    // The reactive style can belong to a preset, so it goes through the same path as the other reactive settings.
    if (id === 'L3' && patch.reactiveStyle) { this.setReactiveStyle(patch.reactiveStyle); return; }
    const layers = this.snapshot.program.layers.map((l) => (l.id === id ? { ...l, config: { ...l.config, ...patch } } : l));
    if (id === 'L5') this.keepBranding(brandingOf(layers.find((l) => l.id === 'L5')!));
    this.setProgram({ layers });
  }

  resetLayers(): void {
    this.setProgram({ layers: defaultLayers() });
    this.set({ global: { ...this.snapshot.global, style: 'spectrum', routing: defaultRouting() }, globalBranding: brandingOf(defaultLayers()[0]) });
    this.applyPreset(this.snapshot.program.presetId);
  }

  setIntensity(intensity: number): void {
    this.noteManual();
    const value = Math.min(1, Math.max(0, intensity));
    const id = this.snapshot.program.presetId;
    const profile = this.profileFor(id);
    if (id && profile?.intensity !== undefined) this.storeProfile(id, { ...profile, intensity: value });
    else this.set({ globalIntensity: value });
    this.setProgram({ intensity: value });
  }

  setReactive(patch: Partial<ReactiveSettings>): void {
    const { flashSafety, ...rest } = patch;
    if (flashSafety !== undefined) this.setProgram({ reactive: { ...this.snapshot.program.reactive, flashSafety } });
    if (Object.keys(rest).length) this.editReactive(rest);
  }

  setRouting(target: ModTarget, patch: Partial<{ source: ModSource; amount: number }>): void {
    const routing = this.snapshot.program.routing;
    this.editReactive({ routing: normalizeRouting({ ...routing, [target]: { ...routing[target], ...patch } }) });
  }

  setReactiveStyle(style: ReactiveStyle): void {
    this.editReactive({ style });
  }

  // ------------------------------------------------------------------ per-preset settings
  /** The preset's profile: what the operator saved, else what the linked folder's manifest proposes. */
  profileFor(presetId: string | null): PresetProfile | undefined {
    if (!presetId) return undefined;
    const saved = this.snapshot.profiles[presetId];
    const named = this.library.folder.manifestEntry(presetId);
    if (!named) return saved;
    return {
      ...saved,
      transition: saved?.transition ?? normalizeTransition(named.transition),
      reactive: saved ? saved.reactive : normalizePresetReactive(named.reactive, this.snapshot.global, normalizeRouting),
    };
  }

  private static cleanProfile(raw: unknown, global: GlobalReactive, branding: Branding): PresetProfile {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
      transition: normalizeTransition(e.transition),
      reactive: normalizePresetReactive(e.reactive, global, normalizeRouting),
      fx: e.fx ? normalizeRack(e.fx).rack : undefined,
      overlays: Array.isArray(e.overlays) ? normalizeOverlays(e.overlays) : undefined,
      overlaySet: Array.isArray(e.overlays) && typeof e.overlaySet === 'string' ? e.overlaySet.slice(0, 60) : undefined,
      palette: normalizePalette(e.palette),
      intensity: typeof e.intensity === 'number' && Number.isFinite(e.intensity) ? Math.min(1, Math.max(0, e.intensity)) : undefined,
      branding: normalizeBranding(e.branding, branding),
    };
  }

  /** Edits go to the live preset when it has settings of its own, otherwise to the global settings. */
  private editReactive(patch: Partial<GlobalReactive>): void {
    const id = this.snapshot.program.presetId;
    const profile = this.profileFor(id);
    if (id && profile?.reactive) this.storeProfile(id, { ...profile, reactive: { ...profile.reactive, ...patch } });
    else this.set({ global: { ...this.snapshot.global, ...patch } });
    this.applyReactive(this.snapshot.program.presetId);
  }

  /** Everything the program takes from a preset: its own parts where it has them, the global ones otherwise. */
  private presetPatch(presetId: string | null): Pick<ProgramState, 'reactive' | 'routing' | 'layers' | 'overlays' | 'intensity'> {
    const profile = this.profileFor(presetId);
    const reactive = this.reactivePatch(presetId);
    const branding = profile?.branding ?? this.snapshot.globalBranding;
    return {
      ...reactive,
      layers: reactive.layers.map((l) => (l.id === 'L5' ? withBranding(l, branding) : l)),
      overlays: this.composed(profile?.overlays ?? this.snapshot.overlays),
      intensity: profile?.intensity ?? this.snapshot.globalIntensity,
    };
  }

  private applyPreset(presetId: string | null): void {
    this.setProgram(this.presetPatch(presetId));
  }

  private reactivePatch(presetId: string | null): Pick<ProgramState, 'reactive' | 'routing' | 'layers'> {
    const effective = effectiveReactive(this.snapshot.global, this.profileFor(presetId), this.snapshot.program.reactive.flashSafety);
    return {
      reactive: effective.reactive,
      routing: effective.routing,
      layers: this.snapshot.program.layers.map((l) => (l.id === 'L3' ? { ...l, config: { ...l.config, reactiveStyle: effective.style } } : l)),
    };
  }

  private applyReactive(presetId: string | null): void {
    this.setProgram(this.reactivePatch(presetId));
  }

  private storeProfile(presetId: string, profile: PresetProfile): void {
    this.set({ profiles: { ...this.snapshot.profiles, [presetId]: profile } });
    if (!write(PROFILES_KEY, this.snapshot.profiles)) this.notify('This browser’s settings storage is full: the last preset change is not saved. Export the library to keep it.', 'error');
    this.keepShadow();
  }

  private restoreProfiles(raw: Record<string, unknown>, replaceAll: boolean): void {
    const profiles: Record<string, PresetProfile> = replaceAll ? {} : { ...this.snapshot.profiles };
    for (const [id, value] of Object.entries(raw).slice(0, 999)) if (/^\d{3}$/.test(id)) profiles[id] = ShowController.cleanProfile(value, this.snapshot.global, this.snapshot.globalBranding);
    this.set({ profiles });
    if (!write(PROFILES_KEY, profiles)) this.notify('This browser’s settings storage is full: preset looks were not all saved.', 'error');
    this.keepShadow();
    this.applyPreset(this.snapshot.program.presetId);
  }

  setPresetOwnReactive(presetId: string, own: boolean): void {
    const profile = this.profileFor(presetId) ?? {};
    const live = this.snapshot.program.presetId === presetId;
    const source = live ? { sensitivity: this.snapshot.program.reactive.sensitivity, smoothing: this.snapshot.program.reactive.smoothing, intensity: this.snapshot.program.reactive.intensity, routing: this.snapshot.program.routing, style: this.snapshot.program.layers.find((l) => l.id === 'L3')?.config.reactiveStyle ?? this.snapshot.global.style } : this.snapshot.global;
    this.storeProfile(presetId, { ...profile, reactive: own ? structuredClone(source) : undefined });
    if (live) this.applyReactive(presetId);
  }

  setPresetTransition(presetId: string, transition: PresetTransition | null): void {
    this.storeProfile(presetId, { ...this.profileFor(presetId), transition: transition ? normalizeTransition(transition) : undefined });
  }

  setTransitionDefaults(patch: Partial<{ crossfadeSec: number; sceneDurationSec: number }>): void {
    this.set(patch);
    this.persist();
  }

  // ------------------------------------------------------------------ tempo-synchronised media playback
  /** The speed the cinematic is actually running at under tempo sync; null while it plays free (then `program.rate` rules, as always). */
  private mediaRate: number | null = null;
  private mediaRateSmooth: number | null = null;
  private lastSyncSeekMs = -1e9;
  private syncReadout: MediaSyncView | null = null;
  private presetSyncMap: Record<string, SyncLevel> = readSyncMap(PRESET_SYNC_KEY);
  private variationSyncMap: Record<string, SyncLevel> = readSyncMap(VARIATION_SYNC_KEY);

  /** The workstation-wide setting. Everything that inherits (presets, variations, animations) follows it. undefined = free running. */
  setMediaSync(level: SyncLevel | undefined): void {
    this.setProgram({ mediaSync: normalizeSyncLevel(level) });
    this.mediaRateSmooth = null;
    this.applyMediaSync(Date.now(), true);
  }
  presetSync(presetId: string): SyncLevel | undefined { return this.presetSyncMap[presetId]; }
  variationSync(presetId: string, variationId: string): SyncLevel | undefined { return this.variationSyncMap[`${presetId}:${variationId}`]; }
  setPresetSync(presetId: string, level: SyncLevel | undefined): void {
    const next = { ...this.presetSyncMap }; const clean = normalizeSyncLevel(level);
    if (clean) next[presetId] = clean; else delete next[presetId];
    this.presetSyncMap = next; write(PRESET_SYNC_KEY, next); this.mediaRateSmooth = null; this.set({ mediaSyncRevision: this.snapshot.mediaSyncRevision + 1 }); this.applyMediaSync(Date.now(), true);
  }
  setVariationSync(presetId: string, variationId: string, level: SyncLevel | undefined): void {
    const key = `${presetId}:${variationId}`; const next = { ...this.variationSyncMap }; const clean = normalizeSyncLevel(level);
    if (clean) next[key] = clean; else delete next[key];
    this.variationSyncMap = next; write(VARIATION_SYNC_KEY, next); this.mediaRateSmooth = null; this.set({ mediaSyncRevision: this.snapshot.mediaSyncRevision + 1 }); this.applyMediaSync(Date.now(), true);
  }
  /** For a portable backup, and for restoring one (merging: what is already set here is kept). */
  exportMediaSync(): { presets: Record<string, SyncLevel>; variations: Record<string, SyncLevel> } { return { presets: this.presetSyncMap, variations: this.variationSyncMap }; }
  mergeMediaSync(raw: unknown): number {
    const r = (raw && typeof raw === 'object' ? raw : {}) as { presets?: unknown; variations?: unknown };
    let added = 0;
    const take = (from: unknown, into: Record<string, SyncLevel>, valid: RegExp) => { if (from && typeof from === 'object') for (const [k, v] of Object.entries(from as Record<string, unknown>).slice(0, 2000)) { const l = normalizeSyncLevel(v); if (l && valid.test(k) && !into[k]) { into[k] = l; added += 1; } } };
    const presets = { ...this.presetSyncMap }; const variations = { ...this.variationSyncMap };
    take(r.presets, presets, /^\d{3}$/); take(r.variations, variations, /^\d{3}:[A-Za-z0-9_-]{1,64}$/);
    if (added) { this.presetSyncMap = presets; this.variationSyncMap = variations; write(PRESET_SYNC_KEY, presets); write(VARIATION_SYNC_KEY, variations); this.set({ mediaSyncRevision: this.snapshot.mediaSyncRevision + 1 }); }
    return added;
  }
  /** The matrix and the custom profiles, for a backup. */
  exportModulation(): { assignments: Assignment[]; profiles: ModulationProfile[] } { return { assignments: this.snapshot.modulation.assignments, profiles: this.snapshot.modulation.profiles.filter((p) => !p.builtin) }; }
  /** Adds what a backup holds (custom profiles that are new here, and assignments that are not already in the matrix). Returns how many were added. */
  mergeModulation(raw: unknown): number {
    const r = (raw && typeof raw === 'object' ? raw : {}) as { assignments?: unknown; profiles?: unknown };
    let added = 0;
    const have = new Set(this.snapshot.modulation.assignments.map((a) => a.id));
    const incoming = normalizeAssignments(r.assignments).filter((a) => !have.has(a.id));
    if (incoming.length) { this.setAssignments([...this.snapshot.modulation.assignments, ...incoming].slice(0, MAX_ASSIGNMENTS)); added += incoming.length; }
    if (Array.isArray(r.profiles) && r.profiles.length) {
      const result = importProfiles(JSON.stringify({ kind: 'signal-control-modulation-profiles', version: 1, profiles: r.profiles.slice(0, 100) }), this.snapshot.modulation.profiles.map((p) => p.id));
      // A profile with the same name as one already here is the same profile: it is not added twice.
      const names = new Set(this.snapshot.modulation.profiles.map((p) => p.name));
      const fresh = result.ok ? result.profiles.filter((p) => !names.has(p.name)) : [];
      if (fresh.length) { this.storeProfiles([...this.snapshot.modulation.profiles, ...fresh]); added += fresh.length; }
    }
    return added;
  }
  /** What a window is told to show for the cinematic: the levels that apply, resolved. */
  resolvedCinematicSync(): MediaSync {
    const p = this.snapshot.program;
    return resolveSync([p.mediaSync, p.presetId ? this.presetSyncMap[p.presetId] : undefined, p.presetId ? this.variationSyncMap[`${p.presetId}:${p.variationId}`] : undefined]);
  }

  /**
   * About ten times a second: the speed the cinematic should run at for its tempo settings, eased so it never jumps, handed to
   * the video deck and to the clock the projector follows. Free running (the default) leaves everything exactly as it was.
   */
  private applyMediaSync(now: number, force = false): void {
    const p = this.snapshot.program;
    const level = this.resolvedCinematicSync();
    // The modulation matrix may scale the cinematic's speed between half and one and a half times ("global:cinematic:speed").
    const factorRaw = this.matrixOut.current['global:cinematic:speed']?.value;
    const factor = factorRaw === undefined ? 1 : 0.5 + factorRaw;
    if (p.presetId && level.mode === 'free' && factor !== 1) {
      const rate = Math.min(4, Math.max(0.1, Math.abs(p.rate * factor)));
      const before = this.mediaRate ?? p.rate;
      if (Math.abs(rate - before) > 0.002) {
        this.mediaRate = rate; this.deck?.setBaseRate(rate);
        if (Math.abs(rate - before) / Math.max(0.1, before) > 0.03) { this.updateClock(false); this.broadcastShow(); }
      }
      return;
    }
    if (!p.presetId || level.mode === 'free') {
      if (this.mediaRate !== null) { this.mediaRate = null; this.mediaRateSmooth = null; this.deck?.setBaseRate(p.rate); this.updateClock(false); this.broadcastShow(); }
      if (this.syncReadout) { this.syncReadout = null; this.set({ mediaSyncView: null }); }
      return;
    }
    const report = this.deck?.report();
    const duration = report ? (report.periodSec > 0 ? report.periodSec : report.durationSec) : 0;
    const ctx = { engineBpm: p.bpm, anchorMs: p.beatAnchorMs, nowMs: now, beatsPerBar: 4, hasTempo: true, durationSec: duration, manualRate: p.rate, audioLevel: this.levels.current ? this.levels.current.level : null, flashSafety: p.reactive.flashSafety, kind: 'video' as const };
    const wanted = targetRate(level, ctx);
    const following = wanted.status === 'locked' || wanted.status === 'limited' || wanted.status === 'manual' || wanted.status === 'audio';
    this.mediaRateSmooth = stepRate(this.mediaRateSmooth ?? this.mediaRate ?? p.rate, wanted.rate, 100, level.smoothing);
    let rate = following ? this.mediaRateSmooth : p.rate;
    if (following && wanted.loop && level.downbeat && duration > 0 && report && report.status === 'playing') {
      const plan = phasePlan(wanted.loop, ctx, level, wanted.loopSec ?? 0, report.timeSec, this.lastSyncSeekMs, true);
      if (level.phaseCorrect) rate *= 1 + plan.trim;
      // A video that is made to seek constantly becomes unstable: only a gross error is corrected by a jump, at most every two seconds.
      if (plan.seekTo !== null) { this.deck?.seek(plan.seekTo); this.lastSyncSeekMs = now; }
    }
    rate = Math.min(4, Math.max(0.1, Math.abs(rate * factor)));
    const before = this.mediaRate ?? p.rate;
    if (force || Math.abs(rate - before) > 0.002) {
      this.mediaRate = rate;
      this.deck?.setBaseRate(rate);
      // The projector extrapolates from the heartbeat: a change worth seeing is sent at once instead of at the next beat of the heartbeat.
      if (force || Math.abs(rate - before) / Math.max(0.1, before) > 0.03) { this.updateClock(false); this.broadcastShow(); }
    }
    this.syncReadout = { effective: this.mediaRate ?? rate, original: p.rate, readout: readout(level, ctx, wanted, this.mediaRate ?? rate), mode: level.mode };
  }

  // ------------------------------------------------------------------ tempo
  setBpm(bpm: number, source: TempoSource = 'manual'): void {
    this.pickSource(source);
    this.setProgram({ bpm: clampBpm(bpm), beatAnchorMs: Date.now() });
  }

  // ------------------------------------------------------------------ which tempo source drives the show (lib/timingPolicy.ts)
  private policy: PolicyState = newPolicyState('manual');
  private lastTapAt = 0;
  private linkLive = false;
  /** The operator picks a source by hand: it sticks (automation never overrides it) until they choose Automatic. */
  private pickSource(source: TempoSource): void { this.policy = chooseTiming(this.policy, source, Date.now()); this.set({ tempoSource: source }); }

  setTimingPrefs(patch: Partial<TimingPrefs>): void {
    const prefs = normalizeTiming({ ...this.snapshot.timing.prefs, ...patch });
    write(TIMING_KEY, prefs);
    if (patch.mode === 'auto') this.policy = autoTiming(this.policy);
    this.set({ timing: { ...this.snapshot.timing, prefs } });
  }

  /** Every 0.2 s: the health of each source goes to the policy, which says whether the source in use should change. */
  private runTiming(now: number): void {
    if (this.policy.current !== this.snapshot.tempoSource) this.policy = { ...this.policy, current: this.snapshot.tempoSource, lastLiveAt: now };
    const health = { link: this.linkLive, midi: this.midiClockAt > 0 && now - this.midiClockAt < 1500, audio: this.audio.active && this.snapshot.detectedBpm !== null, tap: this.lastTapAt > 0 && now - this.lastTapAt < 12_000 };
    const was = this.snapshot.tempoSource;
    const r = stepTiming(this.snapshot.timing.prefs, this.policy, health, now); this.policy = r.state;
    if (!r.decision.changed) return;
    this.set({ tempoSource: r.decision.source, timing: { ...this.snapshot.timing, reason: r.decision.reason } });
    this.logEvent(`tempo source: ${r.decision.reason ?? r.decision.source}`);
    const bpm = Math.round(this.snapshot.program.bpm * 10) / 10;
    if (r.decision.source === 'manual' && was !== 'manual') this.notify(`${r.decision.reason ?? 'The tempo source went quiet'}. The tempo stays at ${bpm} BPM. It will follow ${was === 'link' ? 'Ableton Link' : was === 'midi' ? 'MIDI clock' : was} again by itself when it is back and steady${this.snapshot.timing.prefs.rejoin || this.snapshot.timing.prefs.mode === 'auto' ? '' : ' (not with “return by itself” off: choose it again)'}.`, 'warn');
    else if (was === 'manual' || r.decision.source !== 'manual') this.notify(`Tempo source: ${r.decision.reason ?? r.decision.source}.`, 'info');
  }

  tap(nowMs = Date.now()): void {
    const result = registerTap(this.taps, nowMs);
    this.taps = result.taps; this.lastTapAt = nowMs;
    this.pickSource('tap'); this.set({ tapCount: result.taps.length });
    // The latest tap is also the downbeat.
    this.setProgram(result.bpm ? { bpm: result.bpm, beatAnchorMs: nowMs } : { beatAnchorMs: nowMs });
  }

  setTempoSource(source: TempoSource): void {
    if (source === 'audio' && !this.audio.active) this.notify('Start an audio input first (Engine tab); tempo stays manual until beats are detected.', 'warn');
    if (source === 'link' && this.snapshot.link.state !== 'connected') { this.notify('Connect the Ableton Link helper first (Engine, Sync Engine, Tempo status).', 'warn'); return; }
    this.pickSource(source);
  }

  // ------------------------------------------------------------------ Ableton Link (through the local helper; read-only)
  /** Connects to the Link helper's bridge on this Mac (127.0.0.1 only). The port and token are what the launcher printed this time. */
  connectLink(port: number, token: string, auto = false): void { this.disconnectLink(false); this.linkCreds = null; this.linkRetryN = 0; if (!auto) this.set({ link: { ...this.snapshot.link, auto: false } }); this.openLink(port, token, false); }
  private openLink(port: number, token: string, retrying: boolean): void {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) { this.set({ link: { ...this.snapshot.link, state: 'refused', error: 'Enter the port and token the Link helper printed (the port is 1024 to 65535).' } }); return; }
    if (!retrying) this.set({ link: { ...this.snapshot.link, state: 'connecting', error: null, port } });
    let socket: WebSocket;
    try { socket = new WebSocket(`ws://127.0.0.1:${port}/link?token=${encodeURIComponent(token)}`); } catch { this.set({ link: { ...this.snapshot.link, state: 'refused', error: 'The browser would not open that address.' } }); return; }
    this.linkSocket = socket; let opened = false;
    socket.onopen = () => { opened = true; this.linkRequested = false; this.linkCreds = { port, token }; this.linkRetryN = 0; this.set({ link: { ...this.snapshot.link, state: 'connected', error: null } }); this.logEvent('Link helper connected'); };
    socket.onmessage = (event) => {
      let m: { kind?: string; tempo?: number; beat?: number; phase?: number; quantum?: number; peers?: number; enabled?: boolean; helper?: string; policy?: string; discovery?: string };
      try { m = JSON.parse(String(event.data)); } catch { return; }
      if (m.kind === 'timing' && typeof m.tempo === 'number' && typeof m.phase === 'number' && Number.isFinite(m.tempo) && Number.isFinite(m.phase)) {
        this.linkLast = { tempo: m.tempo, phase: m.phase, quantum: m.quantum ?? 4, peers: m.peers ?? 0, enabled: m.enabled === true, at: Date.now(), ...(typeof m.beat === 'number' && Number.isFinite(m.beat) ? { beat: m.beat } : {}) };
        this.linkPolicy = m.policy ?? this.linkPolicy; this.linkDiscovery = m.discovery ?? this.linkDiscovery;
      } else if (m.kind === 'status') { this.linkHelper = m.helper ?? null; this.linkPolicy = m.policy ?? this.linkPolicy; this.linkDiscovery = m.discovery ?? this.linkDiscovery; }
    };
    socket.onclose = () => { if (this.linkSocket !== socket) return; this.linkSocket = null; this.linkLast = null; this.set({ link: { ...this.snapshot.link, state: opened || retrying ? 'lost' : 'refused', error: opened || retrying ? 'The connection to the helper was lost. Reconnecting automatically; if the launcher was closed, start it again and enter its new port and token.' : 'The helper did not accept the connection (check the port and token, and that it is running).', peers: 0, tempo: null, phase: null } }); if (opened || retrying) this.scheduleLinkRetry(); else if (this.snapshot.link.auto || Date.now() < this.linkWatchUntil) this.askLinkLater(3000); };
    socket.onerror = () => { /* onclose follows */ };
  }

  /** After a loss, try the same port and token again with a growing wait (1, 2, 4, 8, then every 10 s). The tempo source falls back to manual meanwhile (runLink). Stops on Disconnect. */
  private scheduleLinkRetry(): void {
    if (this.linkRetry !== null || !this.linkCreds) return;
    const wait = Math.min(10_000, 1000 * 2 ** Math.min(this.linkRetryN, 4)); this.linkRetryN += 1;
    this.linkRetry = window.setTimeout(() => {
      this.linkRetry = null; const c = this.linkCreds; if (!c || this.snapshot.link.state !== 'lost') return;
      if (this.snapshot.link.auto) { this.linkRetryN = Math.min(this.linkRetryN, 6); void this.reHandshake(c); return; }
      this.openLink(c.port, c.token, true);
    }, wait);
  }

  /** Auto mode: ask the launcher for the CURRENT credentials (a restarted helper has new ones); if it cannot answer, try the old ones. */
  private async reHandshake(old: { port: number; token: string }): Promise<void> {
    const gen = this.linkGen;
    let fresh: { port: number; token: string } | null = null;
    try { const r = await fetch(this.handshakeUrl(), { cache: 'no-store', credentials: 'omit' }); if (r.ok) { const a = await r.json(); if (a.running && Number.isInteger(a.port) && typeof a.token === 'string') fresh = { port: a.port, token: a.token }; this.set({ link: { ...this.snapshot.link, launcher: a.installed ? (a.running ? 'running' : 'starting') : 'not-installed', restarts: a.restarts ?? this.snapshot.link.restarts } }); } } catch { /* launcher itself is gone */ }
    if (this.snapshot.link.state !== 'lost' || this.disposed || gen !== this.linkGen) return;
    const use = fresh ?? old; this.linkCreds = use; this.openLink(use.port, use.token, true);
  }

  /** The operator's Retry button: try now, without waiting for the next automatic attempt. */
  retryLink(): void {
    if (this.linkRetry !== null) { window.clearTimeout(this.linkRetry); this.linkRetry = null; }
    this.linkRetryN = 0;
    if (this.snapshot.link.state === 'lost' && this.linkCreds) { void this.reHandshake(this.linkCreds); return; }
    void this.autoLink();
  }

  disconnectLink(announce = true): void {
    if (this.linkRetry !== null) { window.clearTimeout(this.linkRetry); this.linkRetry = null; }
    if (this.linkAsk !== null) { window.clearTimeout(this.linkAsk); this.linkAsk = null; }
    if (announce) { this.linkCreds = null; this.linkRetryN = 0; this.linkWatchUntil = 0; this.linkGen += 1; }
    const s = this.linkSocket; this.linkSocket = null; this.linkLast = null;
    try { s?.close(); } catch { /* already closed */ }
    if (announce) this.set({ link: { ...this.snapshot.link, state: 'off', error: null, peers: 0, tempo: null, phase: null, auto: false } });
    if (announce && this.snapshot.tempoSource === 'link') this.set({ tempoSource: 'manual' });
  }

  /** At about 5 Hz: show what the helper reports and, when Link is the tempo source, follow it. If Link goes quiet the tempo holds and becomes manual. */
  private runLink(now: number): void {
    const last = this.linkLast; const ageMs = last ? now - last.at : null;
    const live = Boolean(last && ageMs !== null && ageMs < 1500 && last.enabled && last.peers > 0);
    this.linkLive = live;
    const view = { ...this.snapshot.link, helper: this.linkHelper, policy: this.linkPolicy, discovery: this.linkDiscovery, peers: last?.peers ?? 0, tempo: live ? last!.tempo : null, phase: live ? last!.phase : null, ageMs };
    const k = this.snapshot.link;
    if (this.snapshot.link.state === 'connected' || this.snapshot.link.state === 'connecting') { if (k.helper !== view.helper || k.policy !== view.policy || k.discovery !== view.discovery || k.peers !== view.peers || k.tempo !== view.tempo || (k.ageMs === null) !== (view.ageMs === null) || Math.abs((view.phase ?? 0) - (k.phase ?? 0)) > 0.25) this.set({ link: view }); }
    // Where we are in the phrase, from Link's own running beat count (shown whenever Link is live, used by phrase-quantised show events).
    if (live && last && typeof last.beat === 'number') {
      const beatNow = last.beat + ((now - last.at) * last.tempo) / 60_000; const pos = beatsPosition(beatNow, last.quantum || 4, 4);
      this.phraseAnchorMs = now - (pos.beatInPhrase * 60_000) / last.tempo;
      const t = this.snapshot.timing.phrase; if (!t || t.bar !== pos.bar || t.phrase !== pos.phrase) this.set({ timing: { ...this.snapshot.timing, phrase: { bar: pos.bar, barInPhrase: pos.barInPhrase, phrase: pos.phrase } } });
    } else if (this.phraseAnchorMs !== null) { this.phraseAnchorMs = null; this.set({ timing: { ...this.snapshot.timing, phrase: null } }); }
    if (this.snapshot.tempoSource !== 'link') return;
    if (live && last) {
      const prefs = this.snapshot.timing.prefs; const f = timingFactor(prefs.interpret);
      const p = this.snapshot.program; const bpm = clampBpm(last.tempo * f);
      // The bar's first beat, in this computer's time: the helper's phase (0 to the bar length) plus how long ago it was read, moved by the latency setting.
      const phaseBeats = last.phase + ((now - last.at) * last.tempo) / 60_000 + (prefs.latencyMs * last.tempo) / 60_000;
      const anchor = withLatency(now - ((phaseBeats - (prefs.latencyMs * last.tempo) / 60_000) * 60_000) / last.tempo, prefs.latencyMs);
      // In half or double time the bar line of the other side is no longer the bar line here: only the beat is kept in step.
      const ownBeats = ((now - p.beatAnchorMs) * p.bpm) / 60_000; const wantBeats = phaseBeats * f; const barLen = f === 1 ? last.quantum || 4 : 1;
      let err = ((ownBeats - wantBeats) % barLen + barLen) % barLen; if (err > barLen / 2) err -= barLen;
      if (Math.abs(bpm - p.bpm) >= 0.05 || Math.abs(err) > 0.04) this.setProgram({ bpm, beatAnchorMs: anchor }, false);
    }
  }
  private phraseAnchorMs: number | null = null;

  setBeatSync(beatSync: boolean): void {
    this.setProgram({ beatSync });
  }

  resyncBeat(): void {
    this.setProgram({ beatAnchorMs: Date.now() }, false);
  }

  // ------------------------------------------------------------------ audio
  async startAudio(deviceId?: string): Promise<void> {
    if (this.audioRetry !== null) window.clearTimeout(this.audioRetry);
    this.audioRetry = null;
    this.set({ audio: { ...this.snapshot.audio, state: 'requesting', error: null }, audioInput: { ...this.snapshot.audioInput, test: null } });
    this.audio.setInput(normalizeAudioInput(this.snapshot.audioInput));
    try {
      const started = await this.audio.start(deviceId || undefined);
      this.lastDeviceId = started.deviceId || deviceId || null; this.usingNetwork = false;
      this.set({ audio: { state: 'on', error: null, deviceId: started.deviceId, label: started.label, devices: started.devices } });
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return;
      const devices = await this.audio.devices();
      this.set({ audio: { state: 'error', error: describeAudioError(error), deviceId: '', label: '', devices } });
    }
  }

  // ------------------------------------------------------------------ network audio (prototype; USB remains the primary live input)
  private netLink: NetworkAudioLink | null = null;
  private netStream: MediaStream | null = null;
  private lastDeviceId: string | null = null;
  private usingNetwork = false;
  private netInput = newInputState('usb');
  /** RECEIVER: makes the offer code to paste into the sender page on the other computer. */
  async netAudioOffer(): Promise<void> {
    this.netAudioClose(false);
    const link = new NetworkAudioLink(); this.netLink = link;
    // Pairing does NOT change what the analysis listens to: the operator presses "Listen to the network audio" when ready.
    link.onStream = (stream) => { this.netStream = stream; this.set({ netAudio: { ...this.snapshot.netAudio, state: 'connected', error: null } }); };
    link.onState = (state) => { this.set({ netAudio: { ...this.snapshot.netAudio, link: state } }); };
    try { const offer = await link.makeOffer(); this.set({ netAudio: { ...this.snapshot.netAudio, state: 'waiting', offer, error: null, link: link.state } }); }
    catch (e) { this.set({ netAudio: { ...this.snapshot.netAudio, state: 'failed', error: (e as Error).message || 'The browser could not start a connection.' } }); }
  }
  /** Takes the answer code from the sender page. */
  async netAudioAnswer(code: string): Promise<void> {
    if (!this.netLink) { this.set({ netAudio: { ...this.snapshot.netAudio, error: 'Make an offer code first.' } }); return; }
    try { await this.netLink.acceptAnswer(code); this.set({ netAudio: { ...this.snapshot.netAudio, state: 'connecting', error: null } }); }
    catch (e) { this.set({ netAudio: { ...this.snapshot.netAudio, error: (e as Error).message } }); }
  }
  /** Switches the analysis to the network audio now (source switching is by the operator, or automatic fallback away from a lost network). */
  async useNetworkAudio(): Promise<void> {
    if (!this.netStream) return;
    try {
      const r = await this.audio.startStream(this.netStream, 'Network audio (prototype)'); this.usingNetwork = true; this.netInput = { ...newInputState('network'), current: 'network' };
      this.set({ audio: { state: 'on', error: null, deviceId: '', label: r.label, devices: r.devices }, audioInput: { ...this.snapshot.audioInput, test: null }, netAudio: { ...this.snapshot.netAudio, state: 'connected', inUse: true } });
    } catch (e) { if ((e as DOMException).name !== 'AbortError') this.set({ netAudio: { ...this.snapshot.netAudio, error: (e as Error).message } }); }
  }
  /** Back to the USB (or other) input that was in use before. */
  async useDeviceAudio(): Promise<void> { this.set({ netAudio: { ...this.snapshot.netAudio, inUse: false } }); await this.startAudio(this.lastDeviceId ?? undefined); }
  netAudioClose(announce = true): void {
    this.netLink?.close(); this.netLink = null; this.netStream = null; const was = this.usingNetwork; this.usingNetwork = false;
    if (was) this.audio.stop();
    if (announce || was) this.set({ netAudio: { ...OFF_NET, ...(was ? { error: 'Network audio stopped.' } : {}) }, ...(was ? { audio: { ...this.snapshot.audio, state: 'off' as const } } : {}) });
  }
  /** About once a second: the connection's own numbers, and a fall-back to the previous input if the network audio stops arriving. */
  private async runNetAudio(now: number): Promise<void> {
    const link = this.netLink; if (!link) return;
    const st = await link.stats(); if (!st || this.netLink !== link) return;
    const flowing = st.state === 'connected' && (st.kbps === null || st.kbps > 1) && (st.level === null || st.level >= 0);
    const health = { network: st.state === 'connected' && flowing, usb: this.lastDeviceId !== null };
    const r = stepInput({ ...DEFAULT_INPUT_PREFS, primary: 'network', fallback: true }, this.netInput.chosen === 'network' ? this.netInput : newInputState('network'), health, now); this.netInput = r.state;
    this.set({ netAudio: { ...this.snapshot.netAudio, stats: st, link: st.state, state: st.state === 'connected' ? (flowing ? 'connected' : 'lost') /* the browser keeps saying "connected" for many seconds after the other side is gone: audio that has stopped arriving is "lost" */ : st.state === 'new' || st.state === 'connecting' ? this.snapshot.netAudio.state : 'lost' } });
    if (this.usingNetwork && r.changed && r.state.current === 'usb') {
      this.logEvent(`network audio: ${r.reason}`); this.notify('Network audio stopped arriving. Going back to the previous audio input.', 'warn'); this.usingNetwork = false; this.set({ netAudio: { ...this.snapshot.netAudio, inUse: false } }); void this.startAudio(this.lastDeviceId ?? undefined);
    } else if (this.usingNetwork && r.changed && r.state.current === 'none') { this.notify('Network audio stopped arriving and there is no other input to go back to.', 'warn'); }
  }

  // ------------------------------------------------------------------ the shared atmosphere application service
  private atmosphereToken = 0;
  private atmosphereBefore: FxRack | null = null;
  /** The names of the saved Atmosphere configurations the operator made in the Atmosphere Studio. */
  /** The variations a cinematic has, for the Show Builder's cue editor. */
  variationsOf(presetId: string): { id: string; name: string }[] { return (this.library.variations.entry(presetId)?.variations ?? []).map((v) => ({ id: v.id, name: v.label || v.fileName || v.id })); }
  atmosphereNames(): string[] { return Object.keys(loadAtmosphereConfigs()); }

  /**
   * Puts an atmosphere on the picture: the same path for the operator's Atmosphere Studio and for the Director. It edits the FX Rack
   * (so the workstation and the projector are told by the same frame), optionally easing in over `fadeSec` and easing out the other
   * atmosphere filters (`exclusive`). A configuration whose filter this version does not have is refused with the reason and nothing changes.
   */
  applyAtmosphereConfig(config: AtmosphereConfig, opts: { fadeSec?: number; exclusive?: boolean; remember?: boolean } = {}): { ok: boolean; why?: string } {
    if (!atmosphereAvailable(config)) return { ok: false, why: `This version has no “${config.id}” atmosphere filter.` };
    this.noteManual();
    this.atmosphereToken += 1; const token = this.atmosphereToken;
    if (opts.remember && !this.atmosphereBefore) this.atmosphereBefore = this.liveRack();
    const fade = Math.max(0, opts.fadeSec ?? 0);
    const steps = fade > 0 ? Math.max(2, Math.round(fade * 4)) : 1;
    const racks = transitionRacks(this.liveRack(), config, steps, Boolean(opts.exclusive));
    const run = (i: number) => {
      if (this.disposed || token !== this.atmosphereToken) return;
      this.atmosphereStepping = true;
      try { this.editRack(() => racks[i]); } finally { this.atmosphereStepping = false; }
      if (i + 1 < racks.length) window.setTimeout(() => run(i + 1), (fade * 1000) / racks.length);
    };
    run(0);
    return { ok: true };
  }
  private atmosphereStepping = false;

  /** A saved configuration by name. A name that no longer exists, or whose filter is missing, is reported rather than half-applied. */
  applyAtmosphere(name: string, opts: { fadeSec?: number; exclusive?: boolean; remember?: boolean } = {}): { ok: boolean; why?: string } {
    const config = loadAtmosphereConfigs()[name];
    if (!config) return { ok: false, why: `The saved atmosphere “${name}” is no longer there.` };
    return this.applyAtmosphereConfig(config, opts);
  }

  /** Takes back what the Director changed: the atmosphere filters return to how they were before its first change. */
  restoreAtmosphere(): boolean {
    const before = this.atmosphereBefore; this.atmosphereBefore = null; this.atmosphereToken += 1;
    if (!before) return false;
    this.editRack((rack) => {
      let next = rack;
      for (const k of atmosphereKeys(next)) next = removeEffect(next, k);
      for (const e of before.effects.filter((x) => effectById(x.id)?.collection === 'atmosphere')) next = { ...next, effects: [...next.effects, e] };
      return next;
    }, 'Restored the atmosphere');
    return true;
  }

  // ------------------------------------------------------------------ Show Builder (Stage J): the library of shows and the transport
  private showsLoaded = false;
  private showDeferred: TimedEvent[] = [];
  private showCueQueue: number[] = [];
  private lastShowSave = 0;
  private showApplyLog(text: string): void { this.set({ shows: { ...this.snapshot.shows, log: [`${new Date().toLocaleTimeString()} ${text}`, ...this.snapshot.shows.log].slice(0, 80) } }); }
  private saveShows(): void { write(SHOWS_KEY, { v: 1, shows: this.snapshot.shows.library }); }
  private activeShow(): Show | null { const s = this.snapshot.shows; return s.library.find((x) => x.id === s.activeId) ?? null; }
  private showInventory(): Inventory {
    const entries = this.library.variations.all();
    return {
      // A cinematic is available when it can actually be played now: any preset the app knows whose media is ready (an official preset whose film was chosen for this session has no library entry).
      cinematics: new Set(this.snapshot.presets.filter((p) => this.isReady(p.id)).map((p) => p.id)), variations: new Set(entries.flatMap((e) => e.variations.map((v) => v.id))),
      looks: new Set(this.looks.snapshot.configs.map((c) => c.id)), overlays: new Set(this.snapshot.overlayLibrary.configs.map((c) => c.id)),
      atmospheres: new Set(Object.keys(loadAtmosphereConfigs())), effects: new Set(Object.keys(this.savedRackMap())), profiles: new Set(this.snapshot.modulation.profiles.map((p) => p.id)),
      timingVerified: this.snapshot.tempoSource !== 'manual' || this.snapshot.program.bpm > 0,
    };
  }
  private validateShow(show: Show | null): Problem[] { return show ? preflight(show, this.showInventory()) : []; }
  private refreshShows(extra: Partial<ShowSnapshot['shows']> = {}): void {
    const s = { ...this.snapshot.shows, ...extra }; const show = s.library.find((x) => x.id === s.activeId) ?? null;
    this.set({ shows: { ...s, summary: show && s.runner.showId === show.id ? summarize(show, s.runner) : null, problems: this.validateShow(show), deferred: this.showDeferred.length } });
  }
  /** Reads the saved shows once and offers the saved position back (paused) if there is a recent one. */
  loadShows(): void {
    if (this.showsLoaded) return; this.showsLoaded = true;
    const raw = read<{ shows?: unknown[] }>(SHOWS_KEY);
    const library = (Array.isArray(raw?.shows) ? raw.shows : []).map((x) => normalizeShow(x)).filter((x): x is Show => Boolean(x)).slice(0, 100);
    const pos = read<unknown>(SHOW_POS_KEY) as SavedPosition | null;
    const activeId = pos && library.some((s) => s.id === pos.showId) ? pos.showId : library[0]?.id ?? null;
    const rec = activeId ? library.find((s) => s.id === activeId) : null;
    const offered = rec && pos && recoverShow(rec, pos, Date.now()) ? pos : null;
    this.refreshShows({ library, activeId, recovery: offered });
  }
  selectShow(id: string | null): void { this.refreshShows({ activeId: id, runner: { ...newRunner(), mode: this.snapshot.shows.runner.mode }, recovery: null }); }
  /** Saves a whole show (new or changed). The transport is not interrupted. */
  saveShow(show: Show): void {
    const lib = this.snapshot.shows.library; const i = lib.findIndex((s) => s.id === show.id);
    const library = i >= 0 ? lib.map((s) => (s.id === show.id ? show : s)) : [...lib, show].slice(0, 100);
    this.refreshShows({ library, activeId: this.snapshot.shows.activeId ?? show.id }); this.saveShows();
  }
  deleteShow(id: string): void {
    const library = this.snapshot.shows.library.filter((s) => s.id !== id); const wasActive = this.snapshot.shows.activeId === id;
    this.refreshShows({ library, activeId: wasActive ? library[0]?.id ?? null : this.snapshot.shows.activeId, runner: wasActive ? newRunner() : this.snapshot.shows.runner }); this.saveShows();
  }
  importShowFile(text: string): { ok: boolean; error?: string; id?: string } {
    const r = parseShowFile(text); if (!r.ok) return { ok: false, error: r.error };
    const show = { ...r.show, id: this.snapshot.shows.library.some((s) => s.id === r.show.id) ? newShowId('show') : r.show.id };
    this.saveShow(show); this.refreshShows({ activeId: show.id }); return { ok: true, id: show.id };
  }
  exportShowFile(id: string): string | null { const s = this.snapshot.shows.library.find((x) => x.id === id); return s ? serializeShow(s) : null; }
  /** Backup restore: saved atmospheres, merge-only. An identical one is not added twice; a clashing name is numbered. */
  mergeAtmospheres(raw: unknown): number {
    if (!raw || typeof raw !== 'object') return 0;
    const have = loadAtmosphereConfigs(); const next = { ...have }; let added = 0;
    for (const [name, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_ATMOSPHERES)) {
      const config = sanitizeAtmosphere(value); if (!config || name === '__proto__') continue;
      if (have[name] && JSON.stringify(have[name]) === JSON.stringify(config)) continue;
      if (Object.keys(next).length >= MAX_ATMOSPHERES) break;
      next[uniqueName(name, Object.keys(next))] = config; added += 1;
    }
    if (added) saveAtmosphereConfigs(next);
    return added;
  }
  /** Backup restore: saved overlay configurations, each pointed at the artwork this computer holds (matched by fingerprint, and by the same variation when the backup says which). */
  /** The settings a Complete backup carries beyond the lists above: performance and timing settings, the global effect rack, Director and MIDI mappings, the live overlay stack and every preset's own profile. */
  exportSettings(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of [...SETTINGS_BACKUP_KEYS, PROFILES_KEY]) { const v = read<unknown>(key); if (v !== null && v !== undefined) out[key] = v; }
    return out;
  }
  /**
   * Restores them without replacing anything: a setting this browser already has is kept; a preset's profile is added only for a preset that has none, under the
   * number of the preset that stands for it here; overlay items are pointed at the artwork this browser holds (by file identity) and dropped (and counted) if it is missing.
   * The running workstation reads these at start, so the caller tells the operator to reload.
   */
  mergeSettings(raw: unknown, ctx: { presets: ReadonlyMap<string, string>; artwork: { assetId: string; variations: { id?: string; fingerprint: string }[] }[] }): { applied: number; itemsLost: number } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { applied: 0, itemsLost: 0 };
    const local = this.studio.snapshot.assets; const assetMap = new Map<string, string>(); const varMap = new Map<string, string>();
    for (const art of ctx.artwork) {
      const here = local.find((a) => a.variations.some((v) => art.variations.some((x) => x.fingerprint && x.fingerprint === v.fingerprint))); if (!here) continue;
      assetMap.set(art.assetId, here.id);
      for (const x of art.variations) { const v = here.variations.find((y) => y.fingerprint === x.fingerprint); if (x.id && v) varMap.set(x.id, v.id); }
    }
    let itemsLost = 0;
    const remap = (items: unknown): unknown => (Array.isArray(items) ? items.flatMap((o) => {
      const item = o as { assetId?: string; variationId?: string } | null;
      if (!item || typeof item !== 'object' || !item.assetId) return [o];
      const to = assetMap.get(item.assetId) ?? (local.some((a) => a.id === item.assetId) ? item.assetId : null);
      if (!to) { itemsLost += 1; return []; }
      const { variationId, ...rest } = item; const mapped = variationId ? varMap.get(variationId) : undefined;
      return [{ ...rest, assetId: to, ...(mapped ? { variationId: mapped } : {}) }];
    }) : items);
    const allowed = new Set<string>([...SETTINGS_BACKUP_KEYS, PROFILES_KEY]); let applied = 0;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!allowed.has(key) || value === null || value === undefined || JSON.stringify(value).length > 2_000_000) continue;
      if (key === PROFILES_KEY) {
        if (typeof value !== 'object' || Array.isArray(value)) continue;
        const have = read<Record<string, unknown>>(PROFILES_KEY) ?? {}; const add: Record<string, unknown> = {};
        for (const [id, profile] of Object.entries(value as Record<string, unknown>)) {
          const to = ctx.presets.get(id) ?? id;
          if (!/^\d{3}$/.test(to) || have[to] !== undefined || !this.preset(to)) continue;
          const pr = profile as { overlays?: unknown } | null;
          add[to] = pr && typeof pr === 'object' && 'overlays' in pr ? { ...pr, overlays: remap(pr.overlays) } : profile;
        }
        if (Object.keys(add).length && write(PROFILES_KEY, { ...have, ...add })) applied += Object.keys(add).length;
        continue;
      }
      if (read(key) !== null) continue; // what this browser already has is never replaced
      if (write(key, key === OVERLAYS_KEY ? remap(value) : value)) applied += 1;
    }
    return { applied, itemsLost };
  }
  async mergeOverlayConfigs(raw: unknown, artwork: { assetId: string; variations: { id?: string; fingerprint: string }[] }[]): Promise<{ added: number; itemsLost: number }> {
    if (!Array.isArray(raw)) return { added: 0, itemsLost: 0 };
    const local = this.studio.snapshot.assets; const assetMap = new Map<string, string>(); const varMap = new Map<string, string>();
    for (const art of artwork) {
      const here = local.find((a) => a.variations.some((v) => art.variations.some((x) => x.fingerprint && x.fingerprint === v.fingerprint))); if (!here) continue;
      assetMap.set(art.assetId, here.id);
      for (const x of art.variations) { const v = here.variations.find((y) => y.fingerprint === x.fingerprint); if (x.id && v) varMap.set(x.id, v.id); }
    }
    const existing = this.studio.snapshot.configs; let added = 0; let itemsLost = 0;
    for (const entry of raw.slice(0, 200)) {
      const config = normalizeOverlayConfig(entry); if (!config) continue;
      const items = config.items.flatMap((o) => {
        if (!o.assetId) return [o];
        const to = assetMap.get(o.assetId) ?? (local.some((a) => a.id === o.assetId) ? o.assetId : null);
        if (!to) { itemsLost += 1; return []; }
        const { variationId, ...rest } = o; const mapped = variationId ? varMap.get(variationId) : undefined;
        return [{ ...rest, assetId: to, ...(mapped ? { variationId: mapped } : {}) }];
      });
      if (!items.length) continue;
      if (existing.some((c) => c.name === config.name && JSON.stringify(c.items.map((x) => ({ ...x, id: '' }))) === JSON.stringify(items.map((x) => ({ ...x, id: '' }))))) continue;
      if (await this.studio.saveConfig(config.name, items, config.category)) added += 1;
    }
    return { added, itemsLost };
  }
  /** Backup restore: the cue set becomes a saved set of its own. It never replaces the working set or one already saved. */
  mergeCueSet(raw: unknown): number {
    const parsed = parseCueSet(raw); if (!parsed.ok || !parsed.set.cues.length) return 0;
    const sets = this.savedSets(); const clean = parsed.set;
    if (Object.values(sets).some((s) => JSON.stringify(s.cues) === JSON.stringify(clean.cues))) return 0;
    const name = uniqueName(`${clean.name || 'Restored set'} (from backup)`, Object.keys(sets)).slice(0, 60);
    return this.storeSets({ ...sets, [name]: { ...clean, name, savedAt: new Date().toISOString() } }) ? 1 : 0;
  }
  mergeShows(raw: unknown, restored?: RestoredIds): number {
    const have = new Set(this.snapshot.shows.library.map((s) => s.id)); const incoming = (Array.isArray(raw) ? raw : []).map((x) => normalizeShow(x)).filter((x): x is Show => Boolean(x) && !have.has((x as Show).id)).map((x) => (restored ? remapShow(x, restored) : x));
    if (incoming.length) { this.refreshShows({ library: [...this.snapshot.shows.library, ...incoming].slice(0, 100) }); this.saveShows(); }
    return incoming.length;
  }

  /** A change to the transport from the operator. `how` returns what to do with the cue(s) it entered. */
  showTransport(action: 'start' | 'pause' | 'resume' | 'stop' | 'restart' | 'next' | 'previous' | { jump: number } | { mode: RunMode } | { loopCue: boolean } | { loopShow: boolean } | 'recover'): void {
    const show = this.activeShow(); const cur = this.snapshot.shows.runner; if (!show) return;
    let step: Step | null = null; let runner = cur;
    if (typeof action === 'object') {
      if ('mode' in action) runner = setRunMode(cur, action.mode); else if ('loopCue' in action) runner = setLoopCue(cur, action.loopCue); else if ('loopShow' in action) runner = setLoopShow(cur, action.loopShow); else step = jumpTo(show, cur, action.jump);
    } else if (action === 'start') step = startShow(show, { ...cur, state: 'stopped' });
    else if (action === 'restart') step = restartShow(show, cur);
    else if (action === 'next') step = nextCue(show, cur);
    else if (action === 'previous') step = previousCue(show, cur);
    else if (action === 'pause') { runner = pauseShow(cur); this.acting(() => this.performer.flush()); }
    else if (action === 'resume') { runner = resumeShow(cur); this.lastShowTick = 0; }
    else if (action === 'stop') { runner = stopShow(cur); this.showDeferred = []; this.showCueQueue = []; this.acting(() => this.performer.finish()); write(SHOW_POS_KEY, null); this.showCueIndex = null; this.planNext(); }
    else if (action === 'recover') {
      const rec = recoverShow(show, this.snapshot.shows.recovery, Date.now());
      if (rec) {
        runner = rec.runner; this.refreshShows({ runner, recovery: null }); this.showApplyLog(`recovered at ${Math.round(runner.t)} s, paused: press Resume`);
        // Put on screen what the cue and the events before this moment left on. They are not fired again.
        this.acting(() => { for (const i of rec.entered) this.enterShowCue(show, i); if (rec.catchUp) this.performer.restore(rec.catchUp.active); });
        return;
      }
      this.refreshShows({ recovery: null }); return;
    }
    if (step) { runner = step.runner; if (step.waiting) this.showApplyLog('the show is at its last cue; nothing further to play'); }
    if (action === 'start' || action === 'restart') this.acting(() => this.performer.finish()); // a new run starts from a clean slate: what the last run added goes
    if (step) { this.showDeferred = []; this.showCueQueue = []; this.performer.cancelWaiting(); this.showWrapPending = false; this.acting(() => this.performer.reconcileBlackout(stateAt(show, runner.t)?.active ?? {})); } // a jump leaves behind what was waiting or held: it belonged to another moment, and so does a scheduled blackout
    this.refreshShows({ runner });
    if (step) this.acting(() => { for (const i of step.entered) this.enterShowCue(show, i); });
    if (typeof action === 'string' && ['start', 'restart', 'pause', 'resume', 'stop'].includes(action)) this.showApplyLog(action);
  }
  /** Everything the show does to the picture is the show's doing, not a hand on the controls (so it never pauses the Director's or its own hybrid mode). */
  private acting(fn: () => void): void { const was = this.directorActing; this.directorActing = true; try { fn(); } finally { this.directorActing = was; } }
  private performerService: ShowPerformer | null = null;
  private get performer(): ShowPerformer { return (this.performerService ??= new ShowPerformer(this.showHost())); }
  private lastHandAt = 0;
  /** The operator moved something by hand (not the show, not the Director): hybrid mode steps back for 20 seconds. */
  private noteHand(): void { if (!this.directorActing) this.lastHandAt = Date.now(); }

  /** Time moves on: events fall due, cues are entered. Hybrid mode holds everything back while a hand is on the controls, then lets it through in order. */
  private runShow(now: number): void {
    const s = this.snapshot.shows; const show = this.activeShow(); const r = s.runner;
    if (!show || r.state !== 'playing' || r.showId !== show.id) { if (s.summary && r.state === 'stopped') this.refreshShows(); return; }
    const dt = this.lastShowTick ? (now - this.lastShowTick) / 1000 : 0; this.lastShowTick = now;
    if (!(dt > 0)) return;
    const handOn = r.mode === 'hybrid' && now - this.lastHandAt < 20_000;
    const step = advanceShow(show, r, dt);
    this.showDeferred.push(...step.events); this.showCueQueue.push(...step.entered);
    if (step.wrapped) this.showWrapPending = true; // settled below, once what was held back has been performed
    if (!handOn) this.acting(() => {
      // Back from a hand on the controls: only the LAST cue entered matters, and only the latest word on each thing, so nothing bursts out.
      const cues = this.showCueQueue.splice(0); const last = cues.at(-1);
      const held = this.showDeferred.splice(0).filter((e) => last === undefined || e.cueIndex >= last);
      if (last !== undefined) { if (cues.length > 1) this.showApplyLog(`${cues.length - 1} cue${cues.length === 2 ? '' : 's'} passed while you had a hand on the controls: going straight to the current one`); this.enterShowCue(show, last); }
      if (held.length > 1 && step.events.length < held.length) this.performer.release(held, step.runner.t); else this.performer.due(held);
      // A loop lap: the scheduled blackout of the lap that just ended must not carry into the next one.
      if (this.showWrapPending) { this.showWrapPending = false; this.performer.reconcileBlackout(stateAt(show, step.runner.t)?.active ?? {}); }
    });
    this.acting(() => this.performer.tick());
    if (step.waiting) this.showApplyLog('the cue is over: waiting for Next');
    if (step.ended) { this.showApplyLog('the show ended'); write(SHOW_POS_KEY, null); }
    this.set({ shows: { ...this.snapshot.shows, runner: step.runner } });
    if (this.tickCount % 3 === 0 || step.ended) this.refreshShows();
    if (now - this.lastShowSave > 5000) { this.lastShowSave = now; write(SHOW_POS_KEY, savePos(step.runner, Date.now())); }
  }
  private lastShowTick = 0;
  /** The cue the running show is in (set as it is entered, a tick ahead of the runner snapshot), so the NEXT cue's cinematic can be prepared while this one plays. */
  private showCueIndex: number | null = null;
  /** The cinematic of the show's next cue (or of its first, when the show loops), for the existing next-cue preloading: a cue change then finds its players ready instead of loading cold. */
  private showNextPreset(): string | null {
    const show = this.activeShow(); const r = this.snapshot.shows.runner; const i = this.showCueIndex;
    if (!show || i === null || r.showId !== show.id || r.state === 'stopped') return null;
    const next = show.cues[i + 1] ?? (r.loopShow ? show.cues[0] : undefined);
    if (!next || next === show.cues[i]) return null;
    return next.presetId ?? (next.config.mode === 'custom' ? next.config.scene.cinematicId : undefined) ?? null;
  }
  private showWrapPending = false;

  /** Applies a cue's own look when the clock reaches it. The preset, its variation, and the arrangement on top (inherit / a saved look / a custom scene). */
  private enterShowCue(show: Show, index: number): void {
    const cue = show.cues[index]; if (!cue) return;
    const timed = this.snapshot.tempoSource !== 'manual' && this.snapshot.shows.runner.mode !== 'manual';
    this.showCueIndex = index;
    this.acting(() => this.performer.enterCue(cue, { quantum: timed ? 'bar' : 'now' }));
    this.planNext();
  }

  /** What the show is allowed to do to the app: every method is one the operator also has, none touches flash safety or the emergency bypass. */
  private showHost(): ShowHost {
    const patchLayerConfig = (id: LayerId, patch: Partial<LayerConfig>) => this.setLayerConfig(id, patch);
    return {
      now: () => Date.now(),
      beat: () => { const p = this.snapshot.program; return { bpm: p.bpm, anchorMs: p.beatAnchorMs, ...(this.phraseAnchorMs !== null && this.snapshot.tempoSource === 'link' ? { phraseAnchorMs: this.phraseAnchorMs } : {}), verified: p.bpm > 0 && (this.snapshot.tempoSource !== 'audio' || this.snapshot.detectedBpm !== null) }; },
      log: (text) => this.showApplyLog(text),
      currentPresetId: () => this.snapshot.program.presetId,
      selectPreset: (id) => this.selectPreset(id),
      setVariation: (presetId, variationId) => this.playVariation(presetId, variationId),
      recallLook: (id, when, fadeSec) => this.looks.recall(id, { when, crossfadeSec: fadeSec }).ok,
      applyAtmosphere: (name, fadeSec) => this.applyAtmosphere(name, { fadeSec, exclusive: true, remember: true }),
      loadChain: (name) => { if (!this.savedRackMap()[name]) return false; this.loadRack(name); return true; },
      addEffect: (id, params) => {
        if (!effectById(id)) return null;
        let key: string | null = null;
        this.editRack((rack) => { const r = addRackEffect(rack, id, params ?? {}); key = r.key; return r.rack; }, 'Show added an effect');
        return key;
      },
      removeEffect: (key) => { this.editRack((rack) => removeEffect(rack, key), 'Show removed an effect'); return true; },
      setEffectParam: (keyOrId, param, value) => {
        const e = this.liveRack().effects.find((x) => (x.uid ?? x.id) === keyOrId) ?? this.liveRack().effects.find((x) => x.id === keyOrId);
        const def = e && effectById(e.id); const spec = def?.params.find((p) => p.id === param);
        if (!e || !spec || spec.type !== 'float') return false;
        const lo = spec.min ?? 0; const hi = spec.max ?? 1; const v = lo + Math.min(1, Math.max(0, value)) * (hi - lo);
        this.editRack((rack) => patchEffect(rack, e.uid ?? e.id, { params: { [param]: v } }), 'Show changed a parameter'); return true;
      },
      addOverlayConfig: (configId) => {
        const config = this.snapshot.overlayLibrary.configs.find((c) => c.id === configId); if (!config) return null;
        const copies = config.items.map((o) => ({ ...structuredClone(o), id: `ov-${crypto.randomUUID().slice(0, 12)}` }));
        this.editOverlays((all) => [...all, ...copies].slice(0, MAX_OVERLAYS)); return copies.map((o) => o.id);
      },
      removeOverlays: (ids) => { const set = new Set(ids); this.editOverlays((all) => all.filter((o) => !set.has(o.id))); },
      setLayer: (id, patch) => this.setLayer(id, patch),
      setBackdrop: (name) => { if (!/^(black|midnight|violet)$/.test(name)) return false; patchLayerConfig('L1', { backdrop: name }); return true; },
      setForegroundStyle: (style) => { if (!['spectrum', 'waveform', 'ring', 'particles'].includes(style)) return false; patchLayerConfig('L3', { reactiveStyle: style as NonNullable<LayerConfig['reactiveStyle']> }); return true; },
      applyProfile: (id) => {
        const profile = this.snapshot.modulation.profiles.find((p) => p.id === id); if (!profile) return false;
        const targets = { pulse: 'overlay:all:scale', accent: 'overlay:all:opacity', glow: 'overlay:all:glowIntensity', motion: 'overlay:all:speed', wash: 'overlay:all:energy', edge: 'overlay:all:edgeFeather' } as const;
        for (const a of assignmentsFor(profile, targets)) this.addAssignment(a); return true;
      },
      setRate: (rate) => this.setRate(rate),
      setCrossfade: (sec) => this.setTransitionDefaults({ crossfadeSec: Math.min(20, Math.max(0, sec)) }),
      blackoutOn: () => this.snapshot.program.showBlackout,
      setBlackout: (on) => this.setShowBlackout(on),
      setDirector: (mode) => { this.setDirectorMode(mode as DirectorMode); return true; },
    };
  }
  private showActing<T>(fn: () => T): T { const was = this.directorActing; this.directorActing = true; try { return fn(); } finally { this.directorActing = was; } }
  // ------------------------------------------------------------------ off-air visual rehearsal (engine/rehearsal.ts): its own program, channel and window
  private rehearsalService: Rehearsal | null = null;
  private get rehearsalEngine(): Rehearsal {
    if (this.rehearsalService) return this.rehearsalService;
    const r = new Rehearsal({
      channelName: `${CHANNEL_NAME}.rehearsal`, hostId: `${this.hostId}-rehearsal`,
      liveProgram: () => this.snapshot.program, liveRack: () => this.liveRack(), levels: () => this.levels.current,
      palette: (id) => (id ? this.profileFor(id)?.palette ?? this.preset(id)?.palette ?? [] : []),
      media: {
        key: (id) => this.library.mediaKey(id), revision: (id) => this.library.revision(id), ready: (id) => this.isReady(id), sessionFile: (id) => this.library.sessionFile(id),
        hasVariation: (id, v) => Boolean(this.library.variations.entry(id)?.variations.some((x) => x.id === v)),
        durationSec: (id, v) => this.library.variations.find(id, v)?.durationSec ?? this.library.variations.active(id)?.durationSec ?? 0,
      },
      lookPlan: (id) => this.looks.plan(id), savedRack: (name) => this.savedRackMap()[name], atmosphere: (name) => loadAtmosphereConfigs()[name],
      overlayConfig: (id) => this.snapshot.overlayLibrary.configs.find((c) => c.id === id), profileKnown: (id) => this.snapshot.modulation.profiles.some((p) => p.id === id),
      tempoVerified: () => this.snapshot.program.bpm > 0 && (this.snapshot.tempoSource !== 'audio' || this.snapshot.detectedBpm !== null),
    });
    r.onChange = () => { if (!this.disposed) this.set({ rehearsal: r.view() }); };
    return (this.rehearsalService = r);
  }
  /** Opens the rehearsal window (a separate window on a separate channel; never the projector). */
  openRehearsalWindow(url: string): void {
    this.rehearsalEngine.open();
    const w = window.open(url, 'bearcubz-signal-rehearsal', 'popup=yes,width=960,height=540');
    if (!w) this.notify('The browser blocked the rehearsal window. Allow pop-ups for this site, then try again.', 'error'); else w.focus();
    this.set({ rehearsal: this.rehearsalEngine.view() });
  }
  rehearse(action: 'play' | 'play-cue' | 'pause' | 'resume' | 'stop' | 'next' | 'previous' | 'close' | { jump: number } | { speed: number } | { from: number }): void {
    const show = this.activeShow(); const e = this.rehearsalEngine;
    if (typeof action === 'object') { if ('speed' in action) e.setSpeed(action.speed); else if ('jump' in action) e.jumpRehearsal(action.jump); else if (show) e.play(show, action.from, false, 'automatic'); }
    else if (action === 'play') { if (show) e.play(show, 0, false, 'automatic'); }
    else if (action === 'play-cue') { if (show) e.play(show, Math.max(0, this.rehearsalCue), true, 'automatic'); }
    else if (action === 'pause') e.pauseRehearsal(); else if (action === 'resume') e.resumeRehearsal(); else if (action === 'stop') e.stopRehearsal();
    else if (action === 'next') e.nextRehearsal(); else if (action === 'previous') e.previousRehearsal(); else if (action === 'close') { e.close(); this.rehearsalService = null; this.set({ rehearsal: OFF_REHEARSAL }); return; }
    this.set({ rehearsal: e.view() });
  }
  /** The cue the Show Builder has selected, for "rehearse this cue". */
  rehearsalCue = 0;

  /** Explicit action only: puts a custom cue's scene on air, waits for it to settle, and saves what is on air as a new look. It never overwrites a look or the cinematic. */
  async saveCueSceneAsLook(showId: string, cueId: string, name: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    const show = this.snapshot.shows.library.find((s) => s.id === showId); const index = show?.cues.findIndex((c) => c.id === cueId) ?? -1;
    if (!show || index < 0) return { ok: false, error: 'That cue is not there.' };
    if (this.snapshot.shows.runner.state === 'playing') return { ok: false, error: 'Pause or stop the show first: saving a look puts the scene on air.' };
    this.enterShowCue(show, index);
    await new Promise((resolve) => window.setTimeout(resolve, 900));
    const result = await this.looks.save(name, 'full');
    if (result.ok) this.showApplyLog(`saved the scene of cue ${index + 1} as the look “${name}”`);
    return result.ok ? { ok: true, id: result.id } : { ok: false, error: result.error };
  }
  /** Rehearsal: what would happen, listed, without touching the picture. */
  rehearseShow(): { atSec: number; text: string }[] { const s = this.activeShow(); return s ? dryRunShow(s) : []; }

  // ------------------------------------------------------------------ the Intelligent Visual Director (off by default)
  /** Marks a hand on the controls: the director stands down for a while. Its own actions do not count. */
  private noteManual(): void {
    this.noteHand();
    // Automatic mode keeps going after a move by hand (that is what makes it automatic); every other mode stands down.
    if (this.directorActing || this.snapshot.director.mode === 'off' || this.snapshot.director.mode === 'automatic') return;
    pauseDirector(this.directorState, Date.now(), 60);
    this.set({ director: { ...this.snapshot.director, paused: true, suggestion: null } });
  }

  setDirectorMode(mode: DirectorMode): void {
    this.directorState = newDirector();
    this.kickTimes = [];
    this.set({ director: { ...this.snapshot.director, mode, paused: false, suggestion: null, section: 'unknown', confidence: 0, reasons: [], intensity: null, last: null } });
    write(DIRECTOR_KEY, { mode: 'off', prefs: this.snapshot.director.prefs });
    this.logEvent(`director: ${mode}`);
  }

  setDirectorPrefs(patch: Partial<Preferences>): void {
    const prefs = normalizePreferences({ ...this.snapshot.director.prefs, ...patch, allowed: { ...this.snapshot.director.prefs.allowed, ...(patch.allowed ?? {}) } });
    write(DIRECTOR_KEY, { mode: 'off', prefs });
    this.set({ director: { ...this.snapshot.director, prefs } });
  }

  /** A short, readable account of what the director saw and did, newest first (kept for this session, 60 entries). */
  private pushDirectorHistory(e: Omit<DirectorHistoryEntry, 'at' | 'mode'>): void {
    const entry: DirectorHistoryEntry = { at: Date.now(), mode: this.snapshot.director.mode, ...e };
    this.set({ director: { ...this.snapshot.director, history: [entry, ...this.snapshot.director.history].slice(0, 60) } });
  }

  resumeDirector(): void { this.directorState.pausedUntil = 0; this.set({ director: { ...this.snapshot.director, paused: false } }); }

  dismissSuggestion(): void {
    const sg = this.snapshot.director.suggestion;
    if (sg) this.pushDirectorHistory({ section: sg.section, confidence: sg.confidence, kind: sg.kind, id: sg.id, why: 'you chose not to', result: 'dismissed' });
    this.set({ director: { ...this.snapshot.director, suggestion: null } });
  }

  /** Performs one suggestion: now for a beat, on the next bar line for a bar (the existing quantised recall does the waiting). */
  performSuggestion(sg: Suggestion): boolean {
    const how = { when: sg.when, crossfadeSec: 2 } as const;
    this.directorActing = true;
    try {
      let ok = false;
      if (sg.kind === 'look') { this.directorLookApplied = false; ok = this.looks.recall(sg.id, how).ok; if (ok && !this.directorLookApplied) this.directorPending += 1; }
      else if (sg.kind === 'cinematic') ok = this.selectPreset(sg.id);
      else if (sg.kind === 'effects') { this.loadRack(sg.id); ok = true; }
      else if (sg.kind === 'atmosphere') { const r = this.applyAtmosphere(sg.id, { fadeSec: 4, exclusive: true, remember: true }); ok = r.ok; if (!r.ok) this.notify(r.why ?? 'That atmosphere could not be applied.', 'warn'); }
      else ok = this.performDirectorLayer(sg.kind, sg.id);
      this.pushDirectorHistory({ section: sg.section, confidence: sg.confidence, kind: sg.kind, id: sg.id, why: sg.why, result: ok ? 'done' : 'refused' });
      if (ok) { noteAction(this.directorState, sg, Date.now()); this.set({ director: { ...this.snapshot.director, suggestion: null, last: `${sg.kind === 'effects' ? 'FX chain' : sg.kind} “${this.directorNameOf(sg.kind, sg.id)}” for a ${sg.section}${sg.when === 'bar' ? ' on the next bar' : ''}: ${sg.why}` } }); this.logEvent(`director: ${sg.kind} ${sg.id} (${sg.section})`); }
      return ok;
    } finally { this.directorActing = false; }
  }

  /** What the operator knows a choice by (a variation by its label, a look or overlay configuration by its name), never an internal id. */
  private directorNameOf(kind: ActionKind, id: string): string {
    switch (kind) {
      case 'look': return this.looks.snapshot.configs.find((x) => x.id === id)?.name ?? id;
      case 'cinematic': return this.snapshot.presets.find((p) => p.id === id)?.name ?? id;
      case 'variation': { const [preset, variation] = id.split('/'); const p = this.snapshot.presets.find((x) => x.id === preset); const v = this.variationsOf(preset ?? '').find((x) => x.id === variation); return p && v ? `${p.name} · ${v.name}` : id; }
      case 'overlay': return this.snapshot.overlayLibrary.configs.find((x) => x.id === id)?.name ?? id;
      case 'external': return this.customEffects.getSnapshot().find((x) => x.id === id)?.name ?? id;
      default: return id;
    }
  }
  private directorOverlayIds: string[] = [];
  private directorExternalKey: string | null = null;
  /** Whether an asset the Director may choose exists and can be used right now: a missing or broken one is never chosen. */
  private directorEligible(kind: ActionKind, id: string): boolean {
    switch (kind) {
      case 'look': return this.looks.snapshot.configs.some((c) => c.id === id);
      case 'cinematic': return this.snapshot.presets.some((p) => p.id === id) && this.library.variations.active(id) !== null;
      case 'variation': { const [preset, variation] = id.split('/'); return Boolean(preset && variation && this.library.variations.entry(preset)?.variations.some((v) => v.id === variation)); }
      case 'overlay': return this.snapshot.overlayLibrary.configs.some((c) => c.id === id);
      case 'atmosphere': return id in loadAtmosphereConfigs();
      case 'effects': return id in this.savedRackMap();
      case 'external': return this.customEffects.getSnapshot().some((x) => x.id === id && x.status === 'tested') && Boolean(effectById(id));
      case 'background': return /^(black|midnight|violet)$/.test(id);
      case 'foreground': return ['spectrum', 'waveform', 'ring', 'particles'].includes(id);
      case 'transition': return ['cut', 'quick', 'slow'].includes(id);
    }
  }
  /** What the families are judged against: the cinematic on air, its variation, and what the Director itself added. */
  private directorContext(): SuggestContext {
    const p = this.snapshot.program; const onAir: string[] = [];
    if (p.presetId) { onAir.push(`cinematic:${p.presetId}`); if (p.variationId) onAir.push(`variation:${p.presetId}/${p.variationId}`); }
    return { eligible: (k, id) => this.directorEligible(k, id), onAir: [...onAir, ...Object.entries(this.directorState.onAir).filter(([k]) => k !== 'cinematic' && k !== 'variation' && k !== 'look').map(([k, v]) => `${k}:${v}`)] };
  }
  /** The Director's own layers: it replaces what it added before (overlays, one external effect) rather than piling them up, and never touches the operator's. */
  private performDirectorLayer(kind: ActionKind, id: string): boolean {
    if (!this.directorEligible(kind, id)) return false;
    switch (kind) {
      case 'variation': { const [preset, variation] = id.split('/'); void this.playVariation(preset, variation); return true; }
      case 'background': this.setLayerConfig('L1', { backdrop: id }); return true;
      case 'foreground': this.setLayer('L3', { visible: true }); this.setLayerConfig('L3', { reactiveStyle: id as NonNullable<LayerConfig['reactiveStyle']> }); return true;
      case 'transition': this.setTransitionDefaults({ crossfadeSec: id === 'cut' ? 0 : id === 'quick' ? 0.8 : 4 }); return true;
      case 'overlay': {
        const config = this.snapshot.overlayLibrary.configs.find((c) => c.id === id); if (!config) return false;
        const old = new Set(this.directorOverlayIds); const copies = config.items.map((o) => ({ ...structuredClone(o), id: `ov-${crypto.randomUUID().slice(0, 12)}` }));
        this.editOverlays((all) => [...all.filter((o) => !old.has(o.id)), ...copies].slice(0, MAX_OVERLAYS)); this.directorOverlayIds = copies.map((o) => o.id); return true;
      }
      case 'external': {
        let key: string | null = null; const old = this.directorExternalKey;
        this.editRack((rack) => { const base = old ? removeEffect(rack, old) : rack; const r = addRackEffect(base, id, {}); key = r.key; return r.rack; }, 'Director changed an imported effect');
        this.directorExternalKey = key; return key !== null;
      }
      default: return false;
    }
  }
  /** Makes a variation the cinematic's active one (a stored change) and plays it. */
  private async playVariation(presetId: string, variationId: string): Promise<boolean> {
    const entry = this.library.variations.entry(presetId);
    if (!entry || !entry.variations.some((v) => v.id === variationId)) return false;
    if (entry.activeId !== variationId) { await this.library.variations.save({ ...entry, activeId: variationId }); this.library.bump(presetId); }
    return this.showActing(() => this.selectPreset(presetId));
  }

  private runDirector(now: number): void {
    const dir = this.snapshot.director;
    if (dir.mode === 'off') return;
    const f = this.features.current;
    if (f?.hits.kick) this.kickTimes.push(now);
    while (this.kickTimes.length && now - this.kickTimes[0] > 4000) this.kickTimes.shift();
    if (this.tickCount % 8 !== 0) return;
    const input = { nowMs: now, hasInput: Boolean(f), loudness: f?.values.loudness ?? 0, bass: f?.values.bass ?? 0, kickPerSec: this.kickTimes.length / 4, flux: f?.values.flux ?? 0 };
    const r = stepDirector(this.directorState, input);
    const paused = now < this.directorState.pausedUntil;
    // A blackout, or the emergency bypass, is the operator's word: the director neither acts nor suggests while either is on.
    // While a show is running the show owns the picture: the Director waits unless an event in the show asked for it.
    const showOwns = this.snapshot.shows.runner.state === 'playing' && !this.performer.directorAllowed;
    const held = isBlack(this.snapshot.program) || this.snapshot.program.fxBypass || showOwns;
    let suggestion = dir.suggestion;
    const sg = paused || held || dir.mode === 'manual' ? null : suggest(this.directorState, r.section, r.confidence, r.changed, r.reasons, dir.prefs, now, undefined, this.directorContext());
    if (sg) {
      if (dir.mode === 'automatic' || dir.mode === 'hybrid') { this.performSuggestion(sg); suggestion = null; } else { suggestion = sg; this.pushDirectorHistory({ section: sg.section, confidence: sg.confidence, kind: sg.kind, id: sg.id, why: sg.why, result: 'suggested' }); }
    }
    if (r.changed && r.section !== 'unknown' && !sg) this.pushDirectorHistory({ section: r.section, confidence: r.confidence, kind: null, id: null, why: held ? 'held: blackout or bypass is on' : paused ? 'paused after a move by hand' : dir.mode === 'manual' ? 'manual mode: watching only' : r.reasons.join('; '), result: 'noted' });
    const intensity = r.section === 'unknown' ? null : suggestedIntensity(r.section, r.sinceMs, dir.prefs);
    // In automatic and hybrid mode the master intensity eases toward the suggestion (at most 0.04 each time) while the estimate is confident.
    if ((dir.mode === 'automatic' || dir.mode === 'hybrid') && !paused && !held && intensity !== null && r.confidence >= dir.prefs.minConfidence) {
      const cur = this.snapshot.program.intensity;
      if (Math.abs(intensity - cur) > 0.02) { this.directorActing = true; try { this.setIntensity(cur + Math.sign(intensity - cur) * Math.min(0.04, Math.abs(intensity - cur))); } finally { this.directorActing = false; } }
    }
    const roundedConfidence = Math.round(r.confidence * 20) / 20;
    if (r.section !== dir.section || roundedConfidence !== dir.confidence || paused !== dir.paused || suggestion !== dir.suggestion || intensity !== dir.intensity || r.reasons[0] !== dir.reasons[0]) {
      this.set({ director: { ...this.snapshot.director, section: r.section, confidence: roundedConfidence, reasons: [...r.reasons], paused, suggestion, intensity } });
    }
  }

  // ------------------------------------------------------------------ MIDI controllers (listen-only)
  /** Connect after a user gesture (the browser asks permission). Only the ports the operator switches on are read. */
  async connectMidi(): Promise<void> {
    this.set({ midi: { ...this.snapshot.midi, state: 'requesting', error: null } });
    this.midi.onMessage = (port, data, at) => this.onMidiMessage(port, data, at);
    this.midi.onChange = () => this.refreshMidi();
    const result = await this.midi.connect(this.snapshot.midi.enabledPorts);
    this.set({ midi: { ...this.snapshot.midi, state: result.state, error: result.error, ports: this.midi.ports() } });
    if (result.state === 'on') this.logEvent('MIDI connected (listen only)');
  }

  disconnectMidi(): void {
    this.midi.disconnect();
    this.learnState = idleLearn();
    this.midiValues = {};
    this.set({ midi: { ...this.snapshot.midi, state: 'off', error: null, ports: [], learn: null, guard: null } });
  }

  private refreshMidi(): void { this.set({ midi: { ...this.snapshot.midi, ports: this.midi.ports() } }); }

  private saveMidi(patch: Partial<Pick<ShowSnapshot['midi'], 'bindings' | 'enabledPorts'>>): void {
    const next = { ...this.snapshot.midi, ...patch };
    write(MIDI_KEY, { bindings: next.bindings, enabledPorts: next.enabledPorts });
    this.set({ midi: next });
  }

  setMidiPort(name: string, on: boolean): void {
    this.midi.setEnabled(name, on);
    this.saveMidi({ enabledPorts: this.midi.enabledNames() });
    this.refreshMidi();
  }

  /** Arm MIDI Learn for one target: the next message from an enabled port is bound to it. */
  learnMidi(target: string, mode: ControlMode): void {
    const info = midiTarget(target);
    if (!info) return;
    this.learnState = armLearn(target, info.label, mode, this.midi.enabledNames());
    this.set({ midi: { ...this.snapshot.midi, learn: this.learnState.armed ? { target, label: info.label } : null, guard: null } });
  }

  cancelLearn(): void { this.learnState = idleLearn(); this.set({ midi: { ...this.snapshot.midi, learn: null } }); }

  updateBinding(id: string, patch: Partial<Omit<Binding, 'id'>>): void {
    this.saveMidi({ bindings: normalizeBindings(this.snapshot.midi.bindings.map((b) => (b.id === id ? { ...b, ...patch } : b))) });
  }
  removeBinding(id: string): void { this.midiValues = {}; this.saveMidi({ bindings: this.snapshot.midi.bindings.filter((b) => b.id !== id) }); }
  clearBindings(): void { this.midiValues = {}; this.saveMidi({ bindings: [] }); }

  exportMidiProfile(name: string): string { return exportMidiProfile(name || 'Controller', this.snapshot.midi.bindings, this.snapshot.midi.enabledPorts[0] ?? ''); }
  /** Reads a mapping file and binds it to the chosen port; nothing is replaced. */
  importMidiProfile(text: string, port: string): { ok: boolean; message: string } {
    const result = importMidiProfile(text, port);
    if (!result.ok) return { ok: false, message: result.error };
    const room = MAX_BINDINGS - this.snapshot.midi.bindings.length;
    this.saveMidi({ bindings: normalizeBindings([...this.snapshot.midi.bindings, ...result.bindings.slice(0, room)]) });
    return { ok: true, message: `Added ${Math.min(room, result.bindings.length)} mapping${result.bindings.length === 1 ? '' : 's'} for ${port}${result.skipped ? `; ${result.skipped} skipped because they were not valid` : ''}.` };
  }

  private onMidiMessage(port: string, data: readonly number[], _at: number): void {
    const now = Date.now();
    const status = data[0] ?? 0;
    // Timing messages: always tracked (so the tempo policy can see that MIDI clock is alive); only FOLLOWED when it is the tempo source.
    if (status >= 0xf8 || status === 0xf2) {
      this.midiClock = midiClockMessage(this.midiClock, status, now, data.slice(1));
      if (this.snapshot.tempoSource !== 'midi') { if (status === 0xf8) this.midiClockAt = now; return; }
      if (status === 0xf8) {
        this.midiClockAt = now;
        this.midiClockTicks += 1;
        if (now - this.midiLastShown > 500) { this.midiLastShown = now; this.set({ midi: { ...this.snapshot.midi, clock: { bpm: this.midiClock.bpm > 0 ? Math.round(this.midiClock.bpm * 10) / 10 : null, running: this.midiClock.running, lastMs: now, port } } }); }
        if (this.midiClock.bpm > 0 && this.midiClockTicks % 24 === 0) {
          const prefs = this.snapshot.timing.prefs; const bpm = clampBpm(this.midiClock.bpm * timingFactor(prefs.interpret));
          const p = this.snapshot.program;
          if (Math.abs(bpm - p.bpm) >= 0.4 || this.midiClock.beatAtMs !== null) this.setProgram({ bpm, ...(this.midiClock.beatAtMs !== null ? { beatAnchorMs: withLatency(this.midiClock.beatAtMs, prefs.latencyMs) } : {}) }, false);
        }
      } else if (status === 0xfa) this.midiClockTicks = 0;
      return;
    }
    const event = parseMidi(port, data);
    if (!event) return;
    // At most about 7 updates a second reach the screen, and the newest message is always the one shown last.
    this.midiLastText = `${port}: ${event.kind} ${event.number} = ${event.value}${event.kind === 'note' ? (event.on ? ' on' : ' off') : ''}`;
    if (now - this.midiLastShown > 150) { this.midiLastShown = now; this.set({ midi: { ...this.snapshot.midi, last: this.midiLastText } }); }
    else if (this.midiLastTimer === null) this.midiLastTimer = window.setTimeout(() => { this.midiLastTimer = null; this.midiLastShown = Date.now(); this.set({ midi: { ...this.snapshot.midi, last: this.midiLastText } }); }, 160);
    if (this.learnState.armed) {
      const learned = learn(this.learnState, event);
      this.learnState = learned.state;
      if (learned.binding) {
        const binding = { ...learned.binding, id: newBindingId() };
        this.saveMidi({ bindings: normalizeBindings([...this.snapshot.midi.bindings, binding]) });
        this.set({ midi: { ...this.snapshot.midi, learn: null, guard: null } });
        this.notify(`Mapped ${binding.label} to ${port} ${binding.kind} ${binding.number}.`);
      }
      return;
    }
    const actions = interpret(this.snapshot.midi.bindings, event, this.midiMemory, now, (target) => this.midiCurrent(target));
    for (const action of actions) this.performMidi(action);
  }

  /** Where a control's target is on screen, for pickup. Only a parameter with its own slider has one; a parameter that only this
   *  control drives has nothing to pick up, so it follows the control at once. */
  private midiCurrent(target: string): number | null {
    return target === 'fx:reactive' ? this.snapshot.program.reactive.intensity : null;
  }

  private performMidi(action: MidiAction): void {
    const target = action.target;    const set = (value: number) => {
      const v = Math.min(1, Math.max(0, value));
      if (target === 'fx:reactive') { this.setReactive({ intensity: v }); return; }
      const matrix = matrixTargetOf(target);
      if (matrix) this.midiValues = { ...this.midiValues, [matrix]: v };
    };
    switch (action.type) {
      case 'set': set(action.value); return;
      case 'nudge': { const m = matrixTargetOf(target); set((this.midiCurrent(target) ?? (m ? this.midiValues[m] : undefined) ?? 0.5) + action.delta); return; }
      case 'guarded': this.set({ midi: { ...this.snapshot.midi, guard: `${midiTarget(target)?.label ?? target}: ${action.need === 'hold' ? 'hold the button a little longer' : 'press again to confirm'}` } }); window.setTimeout(() => { if (this.snapshot.midi.guard) this.set({ midi: { ...this.snapshot.midi, guard: null } }); }, 2500); return;
      case 'hold': case 'toggle': case 'fire': {
        if (this.snapshot.midi.guard) this.set({ midi: { ...this.snapshot.midi, guard: null } });
        const on = action.type === 'hold' ? action.down : action.type === 'toggle' ? undefined : true;
        if (target === 'action:blackout') this.setBlackout(on ?? !this.snapshot.program.blackout);
        else if (target === 'action:bypass') this.setFxBypass(on ?? !this.snapshot.program.fxBypass);
        else if (target === 'action:next-cue') { if (action.type !== 'hold' || action.down) this.takeNext(); }
        else if (target === 'action:play') { if (action.type !== 'hold' || action.down) this.togglePlay(); }
        else if (target.startsWith('bank:pad-')) { if (action.type !== 'hold' || action.down) this.quickKey(Number(target.slice(9))); }
        else if (target.startsWith('action:take-')) { if (action.type !== 'hold' || action.down) this.selectPreset(target.slice(12)); }
        return;
      }
    }
  }

  // ------------------------------------------------------------------ the modulation matrix
  private directorState: DirectorState = newDirector();
  private kickTimes: number[] = [];
  private directorActing = false;
  private directorLookApplied = false;
  private directorPending = 0;
  private runMatrix(now: number): void {
    const list = this.snapshot.modulation.assignments;
    if (!list.length) { if (Object.keys(this.matrixOut.current).length) this.matrixOut.current = {}; return; }
    const dt = this.matrixAt ? Math.min(250, now - this.matrixAt) : 33;
    this.matrixAt = now;
    const p = this.snapshot.program;
    const beatMs = 60000 / Math.max(30, p.bpm);
    const f = this.features.current;
    const sources: SourceValues = {
      ...(f ? f.values : {}),
      beat: p.playing ? pulseEnvelope(now, p.beatAnchorMs, p.bpm) : 0,
      barPhase: (((now - p.beatAnchorMs) / (beatMs * 4)) % 1 + 1) % 1,
      manual: this.snapshot.overlayManual,
    };
    // With no audio input running, assignments that listen to audio step aside: the parameter keeps the operator's own value
    // (a lost input must not blank the picture). Beat, bar and manual sources need no audio and keep working.
    const live = f ? list : list.filter((a) => a.source === 'beat' || a.source === 'barPhase' || a.source === 'manual');
    this.matrixOut.current = evaluateMatrix(live, sources, this.matrixMemory, now, dt);
  }

  /** The matrix's results as plain 0..1 numbers for the overlay resolver. */
  private matrixValues(): Record<string, number> | undefined {
    const out = this.matrixOut.current; const keys = Object.keys(out);
    const midiKeys = Object.keys(this.midiValues);
    if (!keys.length && !midiKeys.length) return undefined;
    const flat: Record<string, number> = {};
    for (const k of keys) flat[k] = out[k].value;
    // A MIDI control the operator is holding wins over an assignment on the same parameter.
    for (const k of midiKeys) flat[k] = this.midiValues[k];
    return flat;
  }

  setAssignments(next: Assignment[]): void {
    const clean = normalizeAssignments(next);
    write(MATRIX_KEY, clean);
    this.set({ modulation: { ...this.snapshot.modulation, assignments: clean } });
    this.logEvent(`modulation matrix: ${clean.length} assignment${clean.length === 1 ? '' : 's'}`);
  }

  addAssignment(partial: Partial<Assignment> & { target: string }): string | null {
    if (this.snapshot.modulation.assignments.length >= MAX_ASSIGNMENTS) { this.notify(`The matrix holds ${MAX_ASSIGNMENTS} assignments at most.`, 'warn'); return null; }
    const id = newAssignmentId();
    const made = normalizeAssignment({ id, label: partial.label ?? partial.target, source: partial.source ?? 'bass', target: partial.target, shaping: partial.shaping ?? DEFAULT_SHAPING, combine: partial.combine ?? 'max', enabled: true });
    if (!made) { this.notify('That assignment is not valid.', 'warn'); return null; }
    this.setAssignments([...this.snapshot.modulation.assignments, made]);
    return id;
  }

  updateAssignment(id: string, patch: Partial<Omit<Assignment, 'id' | 'shaping'>> & { shaping?: Partial<Shaping> }): void {
    this.setAssignments(this.snapshot.modulation.assignments.map((a) => (a.id === id ? { ...a, ...patch, shaping: normalizeShaping({ ...a.shaping, ...(patch.shaping ?? {}) }) } : a)));
  }

  // Profiles: the twelve built-in ones are read-only; custom ones are saved on this machine and can be edited.
  private storeProfiles(all: ModulationProfile[]): void {
    write(MOD_PROFILES_KEY, all.filter((p) => !p.builtin));
    this.set({ modulation: { ...this.snapshot.modulation, profiles: all } });
  }
  duplicateModProfile(id: string, name: string): string | null {
    const from = this.snapshot.modulation.profiles.find((p) => p.id === id);
    if (!from) return null;
    const copy = duplicateProfile(from, name, this.snapshot.modulation.profiles.map((p) => p.name));
    this.storeProfiles([...this.snapshot.modulation.profiles, copy]);
    return copy.id;
  }
  updateModProfile(profile: ModulationProfile): void {
    const clean = normalizeProfile({ ...profile, builtin: false });
    if (!clean || this.snapshot.modulation.profiles.find((p) => p.id === profile.id)?.builtin) return;
    this.storeProfiles(this.snapshot.modulation.profiles.map((p) => (p.id === clean.id ? clean : p)));
  }
  deleteModProfile(id: string): void { this.storeProfiles(this.snapshot.modulation.profiles.filter((p) => p.id !== id || p.builtin)); }
  exportModProfiles(): string { return exportProfiles(this.snapshot.modulation.profiles.filter((p) => !p.builtin)); }
  importModProfiles(text: string): { ok: boolean; message: string } {
    const result = importProfiles(text, this.snapshot.modulation.profiles.map((p) => p.name));
    if (!result.ok) return { ok: false, message: result.error };
    this.storeProfiles([...this.snapshot.modulation.profiles, ...result.profiles]);
    return { ok: true, message: `Imported ${result.profiles.length} profile${result.profiles.length === 1 ? '' : 's'}${result.skipped ? `; ${result.skipped} skipped because they were not valid` : ''}.` };
  }

  removeAssignment(id: string): void { this.setAssignments(this.snapshot.modulation.assignments.filter((a) => a.id !== id)); }

  duplicateAssignment(id: string): void {
    const a = this.snapshot.modulation.assignments.find((x) => x.id === id);
    if (a) this.addAssignment({ ...a, label: `${a.label} copy` });
  }

  /** Peak, clipping and gate state of the input, read by the meters every frame (not React state). */
  get audioMeter(): AudioEngine['meter'] { return this.audio.meter; }

  /** Gain and gate for whatever is the input now (a real device or the test signal). Saved on this machine. */
  setAudioInput(patch: Partial<AudioInputSettings>): void {
    const next = normalizeAudioInput({ ...this.snapshot.audioInput, ...patch });
    this.audio.setInput(next);
    write(AUDIO_INPUT_KEY, next);
    this.set({ audioInput: { ...next, test: this.snapshot.audioInput.test } });
  }

  /** SIMULATED input: a synthetic signal through the same chain, for checking the show without hardware. Never a real device. */
  async startAudioTest(id: TestSignalId): Promise<void> {
    if (this.audioRetry !== null) window.clearTimeout(this.audioRetry);
    this.audioRetry = null;
    this.audio.setInput(normalizeAudioInput(this.snapshot.audioInput));
    try {
      const started = await this.audio.startTest(id, this.snapshot.program.bpm);
      this.set({ audio: { state: 'on', error: null, deviceId: '', label: started.label, devices: this.snapshot.audio.devices }, audioInput: { ...this.snapshot.audioInput, test: id } });
      this.logEvent(`simulated audio test signal started: ${id}`);
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return;
      this.set({ audio: { ...this.snapshot.audio, state: 'error', error: 'The test signal could not be started in this browser.' } });
    }
  }

  private audioInterrupted(): void {
    this.levels.current = null;
    this.resolveEffects(Date.now());
    this.logEvent('audio input interrupted');
    this.audioAttempt = 0;
    this.set({ audio: { ...this.snapshot.audio, state: 'reconnecting', error: 'The audio input was interrupted. Reconnecting to the same device…' }, detectedBpm: null });
    this.notify('Audio input interrupted — reconnecting. The visuals keep playing.', 'warn');
    this.retryAudio(AUDIO_RETRY_MS[0]);
  }

  /** Retries the SAME device only: silently falling back to a different input could feed the show the wrong sound. */
  private retryAudio(delayMs: number): void {
    if (this.audioRetry !== null) window.clearTimeout(this.audioRetry);
    this.audioRetry = window.setTimeout(async () => {
      this.audioRetry = null;
      if (this.disposed || this.snapshot.audio.state !== 'reconnecting') return;
      try {
        const started = await this.audio.start(this.snapshot.audio.deviceId || undefined);
        if (this.disposed || this.snapshot.audio.state !== 'reconnecting') { this.audio.stop(); return; }
        this.set({ audio: { state: 'on', error: null, deviceId: started.deviceId, label: started.label, devices: started.devices } });
        this.logEvent('audio input recovered');
        this.notify('Audio input reconnected.');
      } catch {
        if (this.snapshot.audio.state !== 'reconnecting') return;
        this.audioAttempt += 1;
        if (this.audioAttempt < AUDIO_RETRY_MS.length) this.retryAudio(AUDIO_RETRY_MS[this.audioAttempt]);
        else this.set({ audio: { ...this.snapshot.audio, error: 'Still waiting for the same audio device. It will reconnect when it reappears, or choose another input.' } });
      }
    }, delayMs);
  }

  stopAudio(): void {
    if (this.audioRetry !== null) window.clearTimeout(this.audioRetry);
    this.audioRetry = null;
    this.audio.stop();
    this.levels.current = null;
    this.resolveEffects(Date.now());
    this.set({ audio: { ...this.snapshot.audio, state: 'off', error: null, label: '' }, audioInput: { ...this.snapshot.audioInput, test: null }, detectedBpm: null });
  }

  // ------------------------------------------------------------------ sets and cues
  private updateSet(set: CueSet): void {
    this.set({ set });
    write(WORKING_SET_KEY, set);
  }

  addCue(presetId?: string): void {
    const s = this.snapshot;
    const id = presetId ?? s.focusedId;
    const cue = normalizeCue({ id: newId(), presetId: id, label: this.preset(id)?.shortName ?? '', bpm: s.program.bpm, durationSec: s.sceneDurationSec, transitionSec: s.crossfadeSec, transitionType: 'crossfade', intensity: null, reactive: 'keep' }, newId());
    if (cue) this.updateSet({ ...s.set, cues: [...s.set.cues, cue] });
  }

  updateCue(cueId: string, patch: Partial<Cue>): void {
    const set = this.snapshot.set;
    this.updateSet({ ...set, cues: set.cues.map((c) => (c.id === cueId ? normalizeCue({ ...c, ...patch, id: c.id }, c.id) ?? c : c)) });
  }

  duplicateCue(cueId: string): void {
    const set = this.snapshot.set;
    const at = set.cues.findIndex((c) => c.id === cueId);
    if (at < 0) return;
    const cues = [...set.cues];
    cues.splice(at + 1, 0, { ...set.cues[at], id: newId() });
    this.updateSet({ ...set, cues });
  }

  removeCue(cueId: string): void {
    const set = this.snapshot.set;
    this.updateSet({ ...set, cues: set.cues.filter((c) => c.id !== cueId) });
    if (!this.snapshot.set.cues.length) this.stopSequence();
  }

  moveCue(from: number, to: number): void {
    this.updateSet({ ...this.snapshot.set, cues: moveItem(this.snapshot.set.cues, from, to) });
  }

  setSetMeta(patch: Partial<Pick<CueSet, 'name' | 'loop'>>): void {
    this.updateSet({ ...this.snapshot.set, ...patch });
  }

  newSet(): void {
    this.stopSequence();
    this.updateSet(emptySet());
  }

  private savedSets(): Record<string, CueSet> {
    return read<Record<string, CueSet>>(SETS_KEY) ?? {};
  }

  private storeSets(sets: Record<string, CueSet>): boolean {
    const ok = write(SETS_KEY, sets);
    this.set({ savedSetNames: Object.keys(this.savedSets()).sort() });
    return ok;
  }

  saveSet(): boolean {
    const name = this.snapshot.set.name.trim() || 'Untitled set';
    const saved: CueSet = { ...this.snapshot.set, name, savedAt: new Date().toISOString() };
    const ok = this.storeSets({ ...this.savedSets(), [name]: saved });
    if (ok) { this.updateSet(saved); this.notify(`Set “${name}” saved on this machine.`); }
    else this.notify('Could not save: browser storage is blocked or full. Export the set to a file instead.', 'error');
    return ok;
  }

  loadSet(name: string): void {
    const parsed = parseCueSet(this.savedSets()[name]);
    if (!parsed.ok) { this.notify(parsed.error, 'error'); return; }
    this.stopSequence();
    this.updateSet(parsed.set);
  }

  duplicateSet(): void {
    const name = copyName(this.snapshot.set.name, this.snapshot.savedSetNames);
    this.stopSequence();
    this.updateSet({ ...this.snapshot.set, name, cues: this.snapshot.set.cues.map((c) => ({ ...c, id: newId() })) });
    this.saveSet();
  }

  deleteSavedSet(name: string): void {
    const sets = this.savedSets();
    delete sets[name];
    this.storeSets(sets);
  }

  importSet(text: string): boolean {
    const parsed = parseCueSet(text);
    if (!parsed.ok) { this.notify(parsed.error, 'error'); return false; }
    this.stopSequence();
    this.updateSet(parsed.set);
    this.notify(`Imported “${parsed.set.name}” (${parsed.set.cues.length} cues). Save it to keep it on this machine.`);
    return true;
  }

  exportSet(): string {
    return `${JSON.stringify(this.snapshot.set, null, 2)}\n`;
  }

  // ------------------------------------------------------------------ modes and sequence
  setMode(mode: PerformanceMode): void {
    if (mode === 'manual') this.stopSequence();
    this.set({ mode, override: mode === 'hybrid' ? this.snapshot.override : false });
    if (mode === 'sequence' && this.sequenceState) this.applyCurrentCue();
    this.persist();
  }

  startSequence(index = 0): void {
    if (this.snapshot.mode === 'manual') { this.notify('Switch to Automatic or Hybrid to run the set. In Manual, trigger cues one at a time.', 'warn'); return; }
    const state = startSequence(this.snapshot.set.cues, Date.now(), index);
    if (!state) { this.notify('Add at least one cue first.', 'warn'); return; }
    this.sequenceState = state;
    this.set({ override: false });
    if (!this.snapshot.program.playing) { this.setProgram({ playing: true }, false); this.deck?.setPlaying(true); }
    const cue = this.snapshot.set.cues.find((c) => c.id === state.cueId);
    if (cue) this.applyCue(cue, false);
    this.set({ sequence: this.sequenceView(Date.now()) });
  }

  stopSequence(): void {
    this.sequenceState = null;
    if (this.pendingCueTimer !== null) window.clearTimeout(this.pendingCueTimer);
    this.pendingCueTimer = null;
    this.set({ sequence: null, override: false });
  }

  /** Manual cue trigger. While a set is running this also moves the schedule to that cue. */
  triggerCue(cueId: string): void {
    const index = this.snapshot.set.cues.findIndex((c) => c.id === cueId);
    if (index < 0) return;
    if (this.sequenceState) { this.startSequence(index); return; }
    this.applyCue(this.snapshot.set.cues[index], false);
  }

  releaseOverride(): void {
    this.set({ override: false });
    this.applyCurrentCue();
  }

  private applyCurrentCue(): void {
    const cue = this.snapshot.set.cues.find((c) => c.id === this.sequenceState?.cueId);
    if (cue) this.applyCue(cue, false);
  }

  private applyCue(cue: Cue, onSchedule: boolean): void {
    if (this.pendingCueTimer !== null) window.clearTimeout(this.pendingCueTimer);
    this.pendingCueTimer = null;
    const go = () => {
      this.pendingCueTimer = null;
      this.setProgram({ bpm: cue.bpm, beatAnchorMs: Date.now() }, false);
      // In Hybrid with an override active, the schedule keeps its tempo but leaves the operator's picture and look alone.
      if (this.snapshot.override) return;
      // A cue's transition is explicit, so it wins over the preset's. Its look is applied after the preset's own.
      if (this.isReady(cue.presetId)) this.goToPreset(cue.presetId, cue.transitionSec, cue.transitionType);
      else this.notify(`Cue “${cue.label || cue.presetId}” has no video yet — holding the current visual.`, 'warn');
      const look: Partial<ProgramState> = {};
      if (cue.intensity !== null) look.intensity = cue.intensity;
      if (cue.reactive !== 'keep') look.layers = this.snapshot.program.layers.map((l) => (l.id === 'L3' ? { ...l, config: { ...l.config, reactiveStyle: cue.reactive as ReactiveStyle } } : l));
      if (Object.keys(look).length) this.setProgram(look, false);
    };
    // With Beat Sync on, a scheduled change lands on the next beat.
    const wait = onSchedule && this.snapshot.program.beatSync ? msToNextBeat(Date.now(), this.snapshot.program.beatAnchorMs, this.snapshot.program.bpm) : 0;
    if (wait > 0) this.pendingCueTimer = window.setTimeout(go, wait); else go();
  }

  private tickSequenceClock(now: number): void {
    if (!this.sequenceState) return;
    const result = tickSequence(this.sequenceState, this.snapshot.set.cues, this.snapshot.set.loop, now);
    this.sequenceState = result.state;
    if (result.finished) { this.stopSequence(); this.notify('Set finished. The last visual keeps playing.'); return; }
    if (result.entered) { this.applyCue(result.entered, true); this.set({ sequence: this.sequenceView(now) }); }
  }

  private sequenceView(now: number): ShowSnapshot['sequence'] {
    return this.sequenceState ? { cueId: this.sequenceState.cueId, elapsedSec: elapsedSec(this.sequenceState, now), paused: this.sequenceState.pausedAtMs !== null } : null;
  }

  // ------------------------------------------------------------------ projector link
  openOutput(url: string): void {
    // Reuses the named window if it already exists; a closed or lost output is simply opened again.
    const opened = window.open(url, OUTPUT_WINDOW_NAME, 'popup=yes,width=960,height=540');
    if (!opened) { this.set({ output: { state: 'blocked', status: null } }); this.notify('The browser blocked the projector window. Allow pop-ups for this site, then press Open Projector again.', 'error'); return; }
    this.outputWindow = opened;
    opened.focus();
    if (this.snapshot.output.state !== 'connected') this.set({ output: { state: 'opening', status: null } });
  }

  closeOutput(): void {
    this.post({ from: 'host', type: 'close-output', hostId: this.hostId });
    this.outputWindow?.close();
    this.outputWindow = null;
    this.outputSeenAt = null;
    this.outputId = null;
    this.set({ output: { state: 'closed', status: null } });
  }

  // ------------------------------------------------------------------ which display the projector is on, and recovery (lib/displayRecovery.ts)
  private screenDetails: { screens: ScreenLike[]; addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void } | null = null;
  private displayRecovery = initialDisplayRecovery(readTarget(read(DISPLAY_KEY)));
  private onScreensChange = (): void => { this.lookAtDisplays(); };
  private screensOf(): DisplayScreen[] { return (this.screenDetails?.screens ?? []).map((s) => ({ id: `${s.left ?? 0}:${s.top ?? 0}:${s.width}x${s.height}:${s.label ?? ''}`, label: s.label ?? '', left: s.left ?? s.availLeft ?? 0, top: s.top ?? s.availTop ?? 0, width: s.width, height: s.height, primary: Boolean(s.isPrimary), scale: s.devicePixelRatio ?? 1 })); }
  /** Asks the browser for the displays (it shows its own permission prompt) and starts watching them. Nothing is moved. */
  async enableDisplays(): Promise<void> {
    const api = (window as unknown as { getScreenDetails?: () => Promise<NonNullable<ShowController['screenDetails']>> }).getScreenDetails;
    if (!api) { this.set({ display: { ...this.snapshot.display, supported: false, note: 'This browser cannot list displays. Drag the projector window to the projector and press F.' } }); return; }
    try {
      const details = await api.call(window); this.screenDetails?.removeEventListener?.('screenschange', this.onScreensChange); this.screenDetails = details; details.addEventListener?.('screenschange', this.onScreensChange);
      this.set({ display: { ...this.snapshot.display, supported: true, enabled: true, note: null } }); this.lookAtDisplays();
    } catch { this.set({ display: { ...this.snapshot.display, supported: true, enabled: false, note: 'Display access was not allowed. Allow window management for this site, or drag the projector window to the projector and press F.' } }); }
  }
  /** Chooses the display the projector belongs on (null: none, the old drag-and-press-F way) and sends the projector window there. */
  chooseDisplay(id: string | null): void {
    const screen = id ? this.screensOf().find((s) => s.id === id) ?? null : null;
    const target = screen ? targetOfScreen(screen) : null; write(DISPLAY_KEY, target);
    this.displayRecovery = initialDisplayRecovery(target);
    this.set({ display: { ...this.snapshot.display, target } });
    if (screen) this.placeProjector(windowRectFor(screen), 'chosen display');
    this.lookAtDisplays();
  }
  /** Opens the projector window on a rectangle, or moves the open one there. The browser lets the page that opened a window move and size it; fullscreen still needs one key press in it. */
  private placeProjector(r: DisplayRect, why: string): void {
    const w = this.outputWindow;
    if (w && !w.closed) { try { w.moveTo(r.left, r.top); w.resizeTo(r.width, r.height); w.focus(); } catch { /* the browser refused */ } this.logEvent(`projector window moved (${why})`); return; }
    const opened = window.open(`${import.meta.env.BASE_URL}signal-control/output`, OUTPUT_WINDOW_NAME, `popup=yes,left=${r.left},top=${r.top},width=${r.width},height=${r.height}`);
    if (!opened) { this.set({ output: { state: 'blocked', status: null } }); this.notify('The browser blocked the projector window. Allow pop-ups for this site, then choose the display again.', 'error'); return; }
    this.outputWindow = opened; try { opened.moveTo(r.left, r.top); opened.resizeTo(r.width, r.height); } catch { /* the browser refused */ }
    // A move asked for the instant a window opens can be ignored before its page has loaded: ask once more a moment later (the open features already carry the position in a real browser).
    window.setTimeout(() => { if (this.outputWindow === opened && !opened.closed) { try { opened.moveTo(r.left, r.top); opened.resizeTo(r.width, r.height); } catch { /* the browser refused */ } } }, 1500);
    this.set({ output: { state: 'opening', status: null } }); this.logEvent(`projector window opened (${why})`);
  }
  /** About once a second and on every change of displays: what is attached, where the projector window is, and what to do about any change. */
  private lookAtDisplays(): void {
    if (!this.screenDetails) return;
    const screens = this.screensOf(); const w = this.outputWindow; const open = Boolean(w && !w.closed);
    const rect = open && w ? { left: w.screenX ?? 0, top: w.screenY ?? 0, width: w.outerWidth ?? 960, height: w.outerHeight ?? 540 } : null;
    const r = recoverDisplays(this.displayRecovery, screens, rect, open, Boolean(this.snapshot.output.status?.fullscreen));
    this.displayRecovery = r.state;
    for (const a of r.actions) {
      if (a.kind === 'notify') { this.notify(a.text, a.level); this.logEvent(`display: ${a.text.slice(0, 80)}`); }
      else if (a.kind === 'move-window' || a.kind === 'reopen-window') this.placeProjector(a.kind === 'move-window' ? a.to : a.at, a.why);
      else if (a.kind === 'ask-fullscreen') this.set({ display: { ...this.snapshot.display, askFullscreen: a.text } });
    }
    const d = this.snapshot.display; const key = JSON.stringify([screens.map((s) => s.id), r.state.windowScreen, r.state.targetPresent, d.askFullscreen]);
    if (key !== this.lastDisplayKey) { this.lastDisplayKey = key; this.set({ display: { ...d, screens, present: r.state.targetPresent, windowScreen: r.state.windowScreen, askFullscreen: this.snapshot.output.status?.fullscreen ? null : d.askFullscreen } }); }
  }
  private lastDisplayKey = '';

  private checkOutput(now: number): void {
    if (this.tickCount % 30 === 0) { this.lookAtDisplays(); void this.runNetAudio(now); }
    const { state } = this.snapshot.output;
    if (state === 'connected' && isLost(this.outputSeenAt, now)) {
      this.set({ output: { state: 'lost', status: this.snapshot.output.status } });
      this.logEvent('projector window stopped responding');
      this.notify('Projector window is not responding. Press Open Projector to reopen it — the show continues here.', 'warn');
    }
    const other = this.otherHostSeenAt !== null && !isLost(this.otherHostSeenAt, now);
    if (other !== this.snapshot.otherWorkstation) this.set({ otherWorkstation: other });
  }

  // ------------------------------------------------------------------ the FX engine
  private resolveEffects(now: number): void {
    const p = this.snapshot.program;
    const levels = this.levels.current;
    const l4 = p.layers.find((l) => l.id === 'L4');
    this.fxFrame.current = resolveFrame({
      ...(this.matrixValues() ? { matrix: this.matrixValues() } : {}),
      rack: this.liveRack(), held: this.fxHeld, fired: this.fxFired, bypass: p.fxBypass, strobeArmed: this.snapshot.strobeArmed, flashSafety: p.reactive.flashSafety, audioDepth: p.reactive.intensity,
      levels, playing: p.playing, bpm: p.bpm, beatAnchorMs: p.beatAnchorMs, palette: this.livePalette(),
      wantGlow: l4?.visible && l4.config.bassGlow && levels ? levels.bass * p.reactive.intensity : 0,
      wantPulse: l4?.visible && l4.config.beatPulse && p.beatSync && p.playing ? pulseEnvelope(now, p.beatAnchorMs, p.bpm) : 0,
      nowMs: now,
    }, this.fxMemory);
    // A cued preset with its own chain: its effects are prepared before it is taken.
    const cued = p.next ? this.profileFor(p.next.presetId)?.fx : undefined;
    if (cued && !p.fxBypass) this.fxFrame.current.warm = [...new Set([...(this.fxFrame.current.warm ?? []), ...cued.effects.filter((e) => e.enabled).map((e) => e.id)])];
    // After the effects, sharing their flash governor: together they stay within one allowance of rises.
    this.overlayFrame.current = resolveOverlayFrame({
      items: p.overlays, control: p.overlayControl, flashSafety: p.reactive.flashSafety, audioDepth: p.reactive.intensity, levels, bpm: p.bpm, beatAnchorMs: p.beatAnchorMs,
      manual: this.snapshot.overlayManual, fadeSec: now - this.overlaySwitch.atMs < 100 ? this.overlaySwitch.sec : 0.25, strobing: this.fxFrame.current.strobing, nowMs: now,
      ...(this.matrixValues() ? { matrix: this.matrixValues() } : {}),
      ...(p.mediaSync || p.overlays.some((o) => o.sync) ? { syncGlobal: p.mediaSync, media: (item) => this.overlayMediaFacts(item) } : {}),
    }, this.overlayMemory, this.fxMemory.flash);
    this.post({ from: 'host', type: 'levels', hostId: this.hostId, levels, fx: this.fxFrame.current, overlays: this.overlayFrame.current });
  }

  /** Once a second: surface what either window's pipeline reports, and stop using a GPU that keeps resetting. */
  private watchEffects(): void {
    const report = this.fxReport.current;
    const output = this.snapshot.output.state === 'connected' ? this.snapshot.output.status : null;
    this.set({ fxStatus: report });
    for (const [where, failures] of [['preview', report.failed], ['projector', output?.fxFailed ?? {}]] as const) {
      for (const [id, why] of Object.entries(failures)) {
        const key = `${where}:${id}`;
        if (this.reportedFailures.has(key)) continue;
        this.reportedFailures.add(key);
        this.logEvent(`effect ${id} disabled in the ${where}: ${why.slice(0, 80)}`);
        this.notify(`The ${id} effect could not run in the ${where} and was switched off there. The other effects continue.`, 'warn');
      }
    }
    if (report.level !== this.reportedLevel) {
      this.logEvent(`preview performance budget step ${this.reportedLevel} -> ${report.level}`);
      this.reportedLevel = report.level;
    }
    if (report.unstable && !this.snapshot.program.fxBypass) {
      this.setFxBypass(true);
      this.notify('The graphics processor reset repeatedly, so effects are bypassed. The video keeps playing. Re-enable them when ready.', 'error');
    }
  }

  liveRack(): FxRack {
    return this.profileFor(this.snapshot.program.presetId)?.fx ?? this.snapshot.fx;
  }

  livePalette(): readonly string[] {
    const id = this.snapshot.program.presetId;
    return this.profileFor(id)?.palette ?? this.preset(id)?.palette ?? [];
  }

  /** Edits go to the live preset's own chain when it has one, otherwise to the global chain. */
  editRack(change: (rack: FxRack) => FxRack, undoLabel?: string): void {
    // A hand on the rack stops an atmosphere that is still easing in or out: the ramp must never fight the operator.
    if (!this.atmosphereStepping) this.atmosphereToken += 1;
    const id = this.snapshot.program.presetId;
    const profile = this.profileFor(id);
    const scope = id && profile?.fx ? id : null;
    const before = this.liveRack();
    const after = change(before);
    if (undoLabel && after !== before) {
      // Only changes that can lose work are undoable; ordinary slider moves are not recorded.
      this.rackUndo.push({ scope, label: undoLabel, before });
      if (this.rackUndo.length > MAX_RACK_UNDO) this.rackUndo.shift();
      this.set({ fxUndo: undoLabel });
    }
    this.putRack(scope, after);
    this.resolveEffects(Date.now());
  }

  private putRack(scope: string | null, rack: FxRack): void {
    const profile = scope ? this.profileFor(scope) : null;
    if (scope && profile) this.storeProfile(scope, { ...profile, fx: rack });
    else {
      this.set({ fx: rack });
      if (!write(FX_KEY, this.snapshot.fx)) this.notify('Browser storage is blocked: export the FX configuration to keep it.', 'warn');
      this.keepShadow();
    }
  }

  /** Puts back the chain as it was before the last removal, clear or disable-all. Several steps back are kept. */
  undoRack(): void {
    const step = this.rackUndo.pop();
    if (!step) return;
    this.set({ fxUndo: this.rackUndo.at(-1)?.label ?? null });
    // If the chain this belonged to has since lost its own chain, the global chain takes it back instead.
    const scope = step.scope && this.profileFor(step.scope)?.fx ? step.scope : null;
    this.putRack(scope, step.before);
    this.notify(`Undone: ${step.label}.`, 'info');
    this.resolveEffects(Date.now());
  }

  /** A "hold to activate" button: on while it is down. */
  holdEffect(key: string, down: boolean): void {
    if (down === this.fxHeld.has(key)) return;
    if (down) this.fxHeld.add(key); else this.fxHeld.delete(key);
    this.resolveEffects(Date.now());
  }

  /** A "timed press": runs the effect for its set length from now. */
  fireEffect(key: string): void {
    this.fxFired.set(key, Date.now());
    this.resolveEffects(Date.now());
  }

  releaseAllEffects(): void {
    if (!this.fxHeld.size) return;
    this.fxHeld.clear();
    this.resolveEffects(Date.now());
  }

  setFxBypass(fxBypass: boolean): void {
    this.noteHand();
    this.noteManual();
    // Emergency bypass also drops every held button and timed press: nothing comes back on its own afterwards.
    if (fxBypass) { this.fxHeld.clear(); this.fxFired.clear(); }
    this.setProgram({ fxBypass }, false);
    this.logEvent(fxBypass ? 'FX bypassed' : 'FX restored');
    this.resolveEffects(Date.now());
  }

  /** The strobe runs only after this, and the arming is never saved. */
  armStrobe(strobeArmed: boolean): void {
    this.set({ strobeArmed });
    this.resolveEffects(Date.now());
  }

  setBudget(patch: Partial<BudgetSettings>): void {
    const budget = sanitizeBudget({ ...this.snapshot.program.budget, ...patch });
    write(BUDGET_KEY, budget);
    this.setProgram({ budget }, false);
  }

  private savedRackMap(): Record<string, unknown> {
    const stored = read<Record<string, unknown>>(RACKS_KEY) ?? {};
    // A chain the earlier build deleted stays deleted; one it only shortened is brought back whole.
    const all = { ...stored };
    for (const level of LEVELS) {
      const copies = parseShadow(read<unknown>(SHADOW_KEYS[level]))?.saved;
      if (!copies) continue;
      for (const [name, copy] of Object.entries(copies)) if (name in stored) all[name] = reconcile(copy, all[name], level).rack;
    }
    return all;
  }

  /** Keeps a complete copy of every chain an earlier build could not hold, under a name that build never touches. */
  private keepShadow(): void {
    const profiles = Object.fromEntries(Object.entries(this.snapshot.profiles).map(([id, p]) => [id, p.fx]));
    const saved = this.savedRackMap();
    for (const level of LEVELS) {
      const shadow = buildShadow({ fx: this.snapshot.fx, saved, profiles }, level);
      try {
        if (shadow) window.localStorage.setItem(scopedName(SHADOW_KEYS[level]), JSON.stringify(shadow));
        else window.localStorage.removeItem(scopedName(SHADOW_KEYS[level]));
      } catch { /* storage blocked or full: the chain's own warning already says so */ }
    }
  }

  /** A saved chain is replaced only when the caller says so: `overwrite` is set after the operator confirmed. */
  saveRack(name: string, overwrite = false): boolean {
    const trimmed = name.trim().slice(0, 60);
    const all = this.savedRackMap();
    if (!trimmed || trimmed === '__proto__') return false;
    if (Object.hasOwn(all, trimmed) && !overwrite) { this.notify(`“${trimmed}” is already saved. Nothing was changed; confirm to replace it or choose another name.`, 'warn'); return false; }
    if (!(trimmed in all) && Object.keys(all).length >= MAX_SAVED_RACKS) { this.notify(`Up to ${MAX_SAVED_RACKS} FX configurations can be saved here. Delete one or export instead.`, 'warn'); return false; }
    const ok = write(RACKS_KEY, { ...all, [trimmed]: this.liveRack() });
    this.keepShadow();
    this.set({ savedRacks: Object.keys(this.savedRackMap()).sort() });
    this.notify(ok ? `FX configuration “${trimmed}” saved on this machine.` : 'Could not save: browser storage is blocked or full.', ok ? 'info' : 'error');
    return ok;
  }

  loadRack(name: string): void {
    this.noteManual();
    const saved = this.savedRackMap()[name];
    if (!saved) return;
    const { rack, warnings } = normalizeRack(saved);
    this.editRack(() => rack, `Loaded “${name}”`);
    this.notify(warnings.length ? warnings.join(' ') : `Loaded “${name}”.`, warnings.length ? 'warn' : 'info');
  }

  deleteRack(name: string): void {
    const all = this.savedRackMap();
    delete all[name];
    write(RACKS_KEY, all);
    this.keepShadow();
    this.set({ savedRacks: Object.keys(this.savedRackMap()).sort() });
  }

  exportRack(name: string): string {
    return `${serializeRack(this.liveRack(), name)}\n`;
  }

  /** A saved chain's own file, rather than the live chain's. */
  exportSavedRack(name: string): string | null {
    const saved = this.savedRackMap()[name];
    return saved ? `${serializeRack(normalizeRack(saved).rack, name)}\n` : null;
  }

  /** Every saved chain in one file. */
  exportAllRacks(): string {
    const all = Object.fromEntries(Object.entries(this.savedRackMap()).map(([name, raw]) => [name, normalizeRack(raw).rack]));
    return serializeBundle(all);
  }

  /** Renames a saved chain. It never replaces another chain: a taken name is refused. */
  renameRack(from: string, to: string): boolean {
    const wanted = to.trim().slice(0, MAX_CHAIN_NAME);
    const all = this.savedRackMap();
    if (!Object.hasOwn(all, from) || !wanted || wanted === '__proto__') return false;
    if (wanted === from) return true;
    if (Object.hasOwn(all, wanted)) { this.notify(`There is already a saved chain called “${wanted}”.`, 'warn'); return false; }
    const renamed: Record<string, unknown> = {};
    for (const [name, rack] of Object.entries(all)) renamed[name === from ? wanted : name] = rack;
    const ok = write(RACKS_KEY, renamed);
    this.keepShadow();
    this.set({ savedRacks: Object.keys(this.savedRackMap()).sort() });
    this.notify(ok ? `Renamed “${from}” to “${wanted}”.` : 'Could not save: browser storage is blocked or full.', ok ? 'info' : 'error');
    return ok;
  }

  /** A copy of a saved chain, named after it. Returns the new name. */
  duplicateRack(name: string): string | null {
    const all = this.savedRackMap();
    if (!Object.hasOwn(all, name)) return null;
    if (Object.keys(all).length >= MAX_SAVED_RACKS) { this.notify(`Up to ${MAX_SAVED_RACKS} FX configurations can be saved here. Delete one or export instead.`, 'warn'); return null; }
    const copy = uniqueName(`${name} copy`, Object.keys(all));
    const ok = write(RACKS_KEY, { ...all, [copy]: normalizeRack(all[name]).rack });
    this.keepShadow();
    this.set({ savedRacks: Object.keys(this.savedRackMap()).sort() });
    this.notify(ok ? `Saved a copy as “${copy}”.` : 'Could not save: browser storage is blocked or full.', ok ? 'info' : 'error');
    return ok ? copy : null;
  }

  /** A single-chain file loads into the live chain; a bundle adds its chains to the saved list without replacing any. */
  importRack(text: string): boolean {
    if (text.includes(BUNDLE_FILE_KIND)) {
      const bundle = parseBundleFile(text);
      if (bundle.ok) return this.addBundle(bundle.chains, bundle.warnings);
    }
    const parsed = parseRackFile(text);
    if (!parsed.ok) { this.notify(parsed.error, 'error'); return false; }
    this.editRack(() => parsed.rack, `Imported “${parsed.name}”`);
    this.notify(parsed.warnings.length ? `Imported “${parsed.name}”. ${parsed.warnings.join(' ')}` : `Imported “${parsed.name}”.`, parsed.warnings.length ? 'warn' : 'info');
    return true;
  }

  private addBundle(chains: Record<string, FxRack>, warnings: string[]): boolean {
    const all = this.savedRackMap();
    const next: Record<string, unknown> = { ...all };
    let added = 0; let renamed = 0; let skipped = 0;
    for (const [name, rack] of Object.entries(chains)) {
      if (Object.keys(next).length >= MAX_SAVED_RACKS) { skipped += 1; continue; }
      const final = uniqueName(name, Object.keys(next));
      if (final !== name) renamed += 1;
      next[final] = rack;
      added += 1;
    }
    const ok = added > 0 && write(RACKS_KEY, next);
    this.keepShadow();
    this.set({ savedRacks: Object.keys(this.savedRackMap()).sort() });
    const parts = [`Added ${added} saved chain${added === 1 ? '' : 's'}.`];
    if (renamed) parts.push(`${renamed} took a new name because that name was already in use; nothing was replaced.`);
    if (skipped) parts.push(`${skipped} did not fit: up to ${MAX_SAVED_RACKS} can be saved here.`);
    if (warnings.length) parts.push(warnings.slice(0, 3).join(' '));
    this.notify(parts.join(' '), ok && !skipped && !warnings.length ? 'info' : 'warn');
    return ok;
  }

  resetRack(): void {
    this.editRack(() => defaultRack(), 'Reset chain');
  }

  // ------------------------------------------------------------------ graphic overlays
  /** The self-service overlay library: artwork, saved configurations and bundles. */
  get studio(): OverlayStudio {
    return (this.overlayStudio ??= new OverlayStudio({
      folder: () => this.library.folder,
      publish: (overlayLibrary) => { if (!this.disposed) this.set({ overlayLibrary }); },
      libraryChanged: () => { if (!this.disposed) this.reloadArtwork(); },
      configsChanged: (configs) => { if (!this.disposed) this.configsChanged(configs); },
      rewriteLooks: (change) => this.rewriteLooks(change),
      presetLooks: () => Object.fromEntries(Object.entries(this.snapshot.profiles).flatMap(([presetId, profile]) => (profile.overlays ? [[presetId, profile.overlays]] : []))),
      setPresetLooks: (looks) => { for (const [presetId, items] of Object.entries(looks)) this.setPresetOverlays(presetId, items); },
      notify: (text, kind) => this.notify(text, kind),
    }));
  }

  /** This window's supply of overlay artwork. */
  get artwork(): OverlayMedia {
    return (this.artworkSupply ??= new OverlayMedia(() => this.library.folder, () => { if (!this.disposed) this.set({ overlayMediaVersion: this.snapshot.overlayMediaVersion + 1 }); }));
  }

  overlayArtwork = (assetId: string | undefined, variationId?: string) => this.artwork.artwork(assetId, variationId);

  private needArtwork(): void {
    const p = this.snapshot.program;
    this.artwork.need([...referencedAssets(p.overlays), ...referencedAssets(this.overlayFrame.current.leaving), ...p.nextArtwork, ...this.previewArtwork]);
  }

  /** An off-air editor says which artwork it is showing (an empty list when it closes). */
  showOffAir(refs: { assetId: string; variationId: string }[]): void {
    this.previewArtwork = refs;
    this.needArtwork();
  }

  /** A preset's own overlays, else the global ones. */
  baseOverlays(presetId: string | null): OverlayItem[] {
    return this.profileFor(presetId)?.overlays ?? this.snapshot.overlays;
  }

  /** What the editor edits: the look on air, without the quick overlays layered above it. */
  liveOverlays(): OverlayItem[] {
    return this.baseOverlays(this.snapshot.program.presetId);
  }

  private composed(base: OverlayItem[]): OverlayItem[] {
    const quick = this.snapshot.quickActive.flatMap((configId) => {
      const config = this.snapshot.overlayLibrary.configs.find((c) => c.id === configId);
      return config ? [{ key: config.id.slice(3, 11), order: config.quickSlot ?? 99, items: config.items }] : [];
    });
    // Whether a picture is a video (and so costs a decoder) is a fact about the artwork shown, not about the overlay.
    return composeStack(base, quick).map((item) => {
      if (item.kind !== 'image' && item.kind !== 'video') return item;
      const variation = variationFor(this.snapshot.overlayLibrary.assets.find((a) => a.id === item.assetId), item.variationId);
      const kind = variation ? (variation.kind === 'video' ? 'video' : 'image') : item.kind;
      return kind === item.kind ? item : { ...item, kind };
    });
  }

  /** Brings the program's overlay stack in line after anything that feeds it changed. */
  private refreshOverlays(): void {
    const next = this.composed(this.liveOverlays());
    if (JSON.stringify(next) !== JSON.stringify(this.snapshot.program.overlays)) { this.setProgram({ overlays: next }, false); this.needArtwork(); }
  }

  private configsChanged(configs: OverlayConfig[]): void {
    const quickActive = this.snapshot.quickActive.filter((configId) => configs.some((c) => c.id === configId));
    if (quickActive.length !== this.snapshot.quickActive.length) this.set({ quickActive });
    this.refreshOverlays();
    this.planNext();
  }

  /** Applies a change to every stored look outside the overlay library: the global one and each preset's own. */
  private rewriteLooks(change: (items: OverlayItem[]) => OverlayItem[]): void {
    const global = change(this.snapshot.overlays);
    if (JSON.stringify(global) !== JSON.stringify(this.snapshot.overlays)) { this.set({ overlays: global }); write(OVERLAYS_KEY, global); }
    for (const [id, profile] of Object.entries(this.snapshot.profiles)) {
      if (!profile.overlays) continue;
      const next = change(profile.overlays);
      if (JSON.stringify(next) !== JSON.stringify(profile.overlays)) this.storeProfile(id, { ...profile, overlays: next });
    }
    this.refreshOverlays();
  }

  private editOverlays(change: (list: OverlayItem[]) => OverlayItem[]): void {
    const id = this.snapshot.program.presetId;
    const profile = this.profileFor(id);
    const next = normalizeOverlays(change(this.liveOverlays()));
    if (id && profile?.overlays) this.storeProfile(id, { ...profile, overlays: next });
    else {
      this.set({ overlays: next });
      if (!write(OVERLAYS_KEY, next)) this.notify('Browser storage is blocked: overlay changes will not survive a reload.', 'warn');
    }
    this.setProgram({ overlays: this.composed(next) }, false);
    this.needArtwork();
  }

  addOverlay(kind: OverlayKind, patch: Partial<OverlayItem> = {}): string | null {
    const list = this.liveOverlays();
    if (list.length >= MAX_OVERLAYS) { this.notify(`A look can hold ${MAX_OVERLAYS} overlays.`, 'warn'); return null; }
    if (kind === 'video' && list.filter((o) => o.kind === 'video').length >= MAX_VIDEO_OVERLAYS) { this.notify(`At most ${MAX_VIDEO_OVERLAYS} overlay videos: each one is another video decoder.`, 'warn'); return null; }
    if (kind === 'generator' && list.filter((o) => o.kind === 'generator').length >= MAX_GENERATOR_OVERLAYS) { this.notify(`A look can hold ${MAX_GENERATOR_OVERLAYS} generators.`, 'warn'); return null; }
    const item = newOverlay(kind, `ov-${crypto.randomUUID().slice(0, 12)}`, patch);
    if (!normalizeOverlay(item)) return null;
    this.editOverlays((all) => [...all, item]);
    const held = heldByLimits(this.snapshot.program.overlays, this.snapshot.program.overlayControl)[item.id];
    if (held) this.notify(`${item.name} is added but held back by the ${held === 'video-limit' ? 'overlay video' : 'generator'} limit (Overlay Studio → Performance limits).`, 'warn');
    return item.id;
  }

  /** What an overlay's media is, for tempo-synchronised playback: one pass in seconds (0 for a still or when not known) and its kind. */
  private overlayMediaFacts(item: OverlayItem): { durationSec: number; kind: 'video' | 'animation' | 'generator' } {
    if (item.kind === 'generator') return { durationSec: 0, kind: 'generator' };
    const asset = item.assetId ? this.studio.asset(item.assetId) : undefined;
    const variation = asset ? variationFor(asset, item.variationId) : undefined;
    return { durationSec: variation && (variation.kind === 'video' || variation.kind === 'animation') ? variation.durationSec : 0, kind: variation?.kind === 'video' ? 'video' : 'animation' };
  }

  /** Places a library asset on the look on air. */
  placeAsset(assetId: string, patch: Partial<OverlayItem> = {}): string | null {
    const asset = this.studio.asset(assetId);
    const variation = variationFor(asset, patch.variationId);
    if (!asset || !variation) return null;
    return this.addOverlay(variation.kind === 'video' ? 'video' : 'image', { assetId, name: asset.name, blend: 'normal', ...patch });
  }

  /** Imports files into the library and places each on the picture. */
  async importAndPlace(files: readonly File[]): Promise<string | null> {
    const result = await this.studio.importFiles(files);
    if (!result.ok) return null;
    let placed: string | null = null;
    for (const assetId of result.ids) placed = this.placeAsset(assetId) ?? placed;
    return placed;
  }

  updateOverlay(id: string, patch: Partial<OverlayItem>): void {
    this.editOverlays((all) => all.map((o) => (o.id === id ? { ...o, ...patch, id: o.id, kind: o.kind } : o)));
  }

  removeOverlay(id: string): void {
    this.editOverlays((all) => all.filter((o) => o.id !== id));
  }

  duplicateOverlay(id: string): string | null {
    const source = this.liveOverlays().find((o) => o.id === id);
    return source ? this.addOverlay(source.kind, { ...structuredClone(source), name: `${source.name} copy`.slice(0, 60) }) : null;
  }

  moveOverlay(id: string, delta: -1 | 1): void {
    this.editOverlays((all) => {
      const from = all.findIndex((o) => o.id === id);
      return from < 0 ? all : moveItem(all, from, Math.min(all.length - 1, Math.max(0, from + delta)));
    });
  }

  /** Puts a set of overlays on the look on air, in place of it or on top of it. */
  applyOverlays(items: readonly OverlayItem[], how: 'replace' | 'add'): void {
    const copies = items.map((o) => ({ ...structuredClone(o), id: `ov-${crypto.randomUUID().slice(0, 12)}` }));
    this.editOverlays((all) => (how === 'replace' ? copies : [...all, ...copies]));
  }

  /** Gives a preset its own copy of these overlays (null returns it to the global look). */
  setPresetOverlays(presetId: string, items: readonly OverlayItem[] | null, from?: string): void {
    const profile = this.profileFor(presetId) ?? {};
    this.storeProfile(presetId, { ...profile, overlays: items ? normalizeOverlays(structuredClone(items)) : undefined, overlaySet: items ? from : undefined });
    if (this.snapshot.program.presetId === presetId) this.refreshOverlays();
    this.planNext();
  }

  setOverlayControl(patch: Partial<OverlayControl>): void {
    const control = sanitizeOverlayControl({ ...this.snapshot.program.overlayControl, ...patch });
    if (!write(OVERLAY_CONTROL_KEY, { ...control, bypass: false })) this.notify('Browser storage is blocked: overlay limits will not survive a reload.', 'warn');
    if (control.bypass !== this.snapshot.program.overlayControl.bypass) this.logEvent(control.bypass ? 'overlays bypassed' : 'overlays restored');
    this.setProgram({ overlayControl: control }, false);
  }

  toggleOverlayBypass(): void {
    this.setOverlayControl({ bypass: !this.snapshot.program.overlayControl.bypass });
  }

  setOverlayManual(value: number): void {
    this.set({ overlayManual: Math.min(1, Math.max(0, value)) });
    this.resolveEffects(Date.now());
  }

  /** Switches a saved configuration on or off above the look on air. Nothing saved is changed. */
  toggleQuick(configId: string): void {
    this.noteHand();
    const config = this.studio.config(configId);
    if (!config) return;
    const on = this.snapshot.quickActive.includes(configId);
    this.set({ quickActive: on ? this.snapshot.quickActive.filter((x) => x !== configId) : [...this.snapshot.quickActive, configId] });
    this.overlaySwitch = { atMs: 0, sec: 0 };
    this.logEvent(`quick overlay ${on ? 'off' : 'on'}: ${config.name}`);
    this.refreshOverlays();
    if (!on && this.snapshot.program.overlayControl.bypass) this.notify('Overlays are bypassed: press O to show them.', 'warn');
  }

  /** The number keys. */
  quickKey(slot: number): boolean {
    this.noteManual();
    const config = this.snapshot.overlayLibrary.configs.find((c) => c.quickSlot === slot);
    if (config) this.toggleQuick(config.id);
    return Boolean(config);
  }

  clearQuick(): void {
    this.set({ quickActive: [] });
    this.refreshOverlays();
  }

  /** Once a second: report overlays a window had to switch off, and help the projector with files it cannot read. */
  private watchOverlays(): void {
    const own = this.overlayReport.current;
    this.set({ overlayStatus: own });
    const output = this.snapshot.output.state === 'connected' ? this.snapshot.output.status : null;
    for (const [where, failures] of [['preview', own.failed], ['projector', output?.overlays.failed ?? {}]] as const) {
      for (const [id, why] of Object.entries(failures)) {
        const key = `overlay:${where}:${id}`;
        if (this.reportedFailures.has(key)) continue;
        this.reportedFailures.add(key);
        const name = this.snapshot.program.overlays.find((o) => o.id === id)?.name ?? id;
        this.logEvent(`overlay ${name} disabled in the ${where}: ${why.slice(0, 80)}`);
        this.notify(`The overlay “${name}” could not be drawn in the ${where} and was switched off there. Everything else continues.`, 'warn');
      }
    }
    // Artwork on air that this window cannot show: say it once, plainly.
    for (const item of this.snapshot.program.overlays) {
      if (!item.assetId || !item.visible) continue;
      const art = this.artwork.artwork(item.assetId, item.variationId);
      const about = `${item.assetId}:${item.variationId ?? ''}:`;
      // Showing again: if it is lost a second time, that is news a second time.
      if (art.state === 'ready') for (const key of this.reportedArtwork) if (key.startsWith(about)) this.reportedArtwork.delete(key);
      if (art.state === 'ready' || art.state === 'loading' || !this.snapshot.overlayLibrary.loaded) continue;
      const key = `${about}${art.state}`;
      if (this.reportedArtwork.has(key)) continue;
      this.reportedArtwork.add(key);
      this.logEvent(`overlay artwork unavailable (${art.state}): ${item.name}`);
      this.notify(`Overlay “${item.name}” is not showing. ${art.error} The video and other overlays continue.`, 'warn');
    }
    for (const missing of output?.overlays.unavailable ?? []) {
      const art = this.artwork.artwork(missing.assetId, missing.variationId || undefined);
      const sentKey = `${this.outputId}:${missing.variationId}`;
      if (art.state !== 'ready' || !art.blob || !art.variation || this.sentArtwork.has(sentKey)) continue;
      this.sentArtwork.add(sentKey);
      this.post({ from: 'host', type: 'artwork', hostId: this.hostId, variationId: art.variation.id, file: art.blob });
    }
  }

  // ------------------------------------------------------------------ what each preset owns
  /** Switching a part on copies what the preset shows now; switching it off returns it to the global look. */
  setPresetOwn(presetId: string, part: Exclude<OwnedPart, 'reactive'>, own: boolean): void {
    const profile = this.profileFor(presetId) ?? {};
    const s = this.snapshot;
    const copy = {
      fx: () => structuredClone(profile.fx ?? s.fx),
      overlays: () => structuredClone(profile.overlays ?? s.overlays),
      palette: () => [...(profile.palette ?? this.preset(presetId)?.palette ?? ['#05050b', '#7928ff'])],
      intensity: () => profile.intensity ?? s.globalIntensity,
      branding: () => structuredClone(profile.branding ?? s.globalBranding),
    };
    this.storeProfile(presetId, { ...profile, [part]: own ? copy[part]() : undefined });
    if (s.program.presetId === presetId) { this.applyPreset(presetId); this.resolveEffects(Date.now()); }
  }

  updatePresetLook(presetId: string, patch: Partial<Pick<PresetProfile, 'palette' | 'intensity'>>): void {
    const profile = this.profileFor(presetId) ?? {};
    this.storeProfile(presetId, {
      ...profile,
      ...(patch.palette ? { palette: normalizePalette(patch.palette) ?? profile.palette } : {}),
      ...(patch.intensity !== undefined ? { intensity: Math.min(1, Math.max(0, patch.intensity)) } : {}),
    });
    if (this.snapshot.program.presetId === presetId) this.applyPreset(presetId);
  }

  exportProfiles(): string {
    return `${JSON.stringify({ kind: PROFILE_FILE_KIND, schema: 1, profiles: this.snapshot.profiles }, null, 2)}\n`;
  }

  importProfiles(text: string): boolean {
    let data: { kind?: unknown; schema?: unknown; profiles?: unknown };
    try { data = text.length > 2_000_000 ? {} : JSON.parse(text); } catch { data = {}; }
    if (data.kind !== PROFILE_FILE_KIND || data.schema !== 1 || !data.profiles || typeof data.profiles !== 'object') { this.notify('That file is not a Signal Control preset configuration.', 'error'); return false; }
    let count = 0;
    for (const [id, raw] of Object.entries(data.profiles as Record<string, unknown>).slice(0, 999)) {
      if (!/^\d{3}$/.test(id)) continue;
      this.storeProfile(id, ShowController.cleanProfile(raw, this.snapshot.global, this.snapshot.globalBranding));
      count += 1;
    }
    this.applyPreset(this.snapshot.program.presetId);
    this.notify(`Imported settings for ${count} preset${count === 1 ? '' : 's'}. This file holds no overlay artwork: use an overlay bundle (Engine → Overlays) to move artwork too.`, 'info');
    return true;
  }

  private post(message: HostMessage): void {
    try { this.channel?.postMessage(message); } catch { /* the channel is closing */ }
  }

  private broadcastShow(includeSessionFile = false, includeNextFile = false): void {
    // Under tempo-synchronised playback the projector is told the speed the cinematic is actually running at, not the manual one,
    // so its own player runs at that speed and does not have to be pulled back into step by seeking.
    const program = this.mediaRate !== null ? { ...this.snapshot.program, rate: this.mediaRate } : this.snapshot.program;
    const file = includeSessionFile && program.presetId ? this.library.sessionFile(program.presetId) : null;
    const nextFile = (includeNextFile || includeSessionFile) && program.next ? this.library.sessionFile(program.next.presetId) : null;
    this.post({
      from: 'host', type: 'show', hostId: this.hostId, seq: ++this.seq, program, clock: this.clock,
      ...(file && program.presetId ? { sessionFile: { presetId: program.presetId, variationId: this.library.mediaKey(program.presetId), file } } : {}),
      ...(nextFile && program.next ? { nextFile: { presetId: program.next.presetId, variationId: program.next.variationId, file: nextFile } } : {}),
    });
  }

  private receive(message: ChannelMessage): void {
    if (message.from === 'host') { if (message.hostId !== this.hostId && message.type === 'show') this.otherHostSeenAt = Date.now(); return; }
    if (message.type === 'hello') {
      this.outputId = message.outputId;
      this.outputSeenAt = Date.now();
      this.updateClock(false);
      this.broadcastShow(true);
      this.set({ output: { state: 'connected', status: this.snapshot.output.status } });
    } else if (message.type === 'status') {
      const reconnected = this.outputId !== message.outputId || this.snapshot.output.state !== 'connected';
      this.outputId = message.outputId;
      this.outputSeenAt = Date.now();
      this.set({ output: { state: 'connected', status: message.status } });
      // A projector that lacks a session-only file asks implicitly by reporting no media.
      if (reconnected || (message.status.status === 'error' && this.snapshot.program.presetId && this.library.sessionFile(this.snapshot.program.presetId))) this.broadcastShow(true);
    } else if (message.type === 'blackout') {
      this.setBlackout(message.blackout);
    } else if (message.type === 'bye' && message.outputId === this.outputId) {
      this.outputSeenAt = null;
      this.outputId = null;
      this.set({ output: { state: 'closed', status: null } });
    }
  }
}
