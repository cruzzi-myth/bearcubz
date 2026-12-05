// The projector surface: the program picture and nothing else. It follows the workstation over BroadcastChannel,
// plays its own copy of the video from this machine, and keeps playing if the workstation goes away.
import { scopedName } from '../lib/accountScope';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { outputStore } from '../engine/outputSettings';
import { filterPlan, isDefaultOutput, patternShapes, pictureRect, safeAreaRect } from '../lib/displayConfig';
import { CHANNEL_NAME, correctionFor, expectedTime, isLost, wrappedDrift, type ChannelMessage, type MediaClock, type OutputMessage, type ProgramState } from '../lib/syncProtocol';
import { defaultLayers } from '../lib/layers';
import { DEFAULT_STANDBY, mediaKeyOf } from '../lib/standby';
import { DEFAULT_REACTIVE, defaultRouting, type AudioLevels } from '../lib/analysis';
import { MediaLibrary } from '../media/mediaLibrary';
import { OFFICIAL_PRESETS } from '../registry/registry';
import { VideoDeck } from '../engine/videoDeck';
import { NO_FX_REPORT, ProgramStage, type FxReport } from '../engine/ProgramStage';
import { EMPTY_FRAME, type FxFrame } from '../fx/resolve';
import { DEFAULT_BUDGET } from '../fx/budget';
import { OverlayMedia } from '../media/overlayMedia';
import { NO_OVERLAY_REPORT, type OverlayReport } from '../engine/overlayRuntime';
import { DEFAULT_OVERLAY_CONTROL, EMPTY_OVERLAY_FRAME, type OverlayFrame } from '../lib/overlayResolve';
import { referencedAssets, variationFor } from '../lib/overlayAssets';
import { startTicker } from '../engine/ticker';
import { CustomEffects } from '../engine/customEffects';
import '../signal-control.css';

const IDLE: ProgramState = {
  presetId: null, variationId: '', next: null, standby: DEFAULT_STANDBY, mediaRevision: 0, logoRevision: 0, playing: true, blackout: false, showBlackout: false, loop: true, loopOverlapSec: 1.5, nativeLoop: false,
  transitionSec: 0, transitionType: 'cut', rate: 1, routing: defaultRouting(), restartNonce: 0, seekNonce: 0, layers: defaultLayers(),
  intensity: 0.65, reactive: DEFAULT_REACTIVE, beatSync: false, bpm: 120, beatAnchorMs: 0,
  overlays: [], overlayControl: DEFAULT_OVERLAY_CONTROL, nextArtwork: [], graphicsRevision: -1, fxBypass: false, budget: DEFAULT_BUDGET,
};
const MIN_SEEK_GAP_MS = 1500;
const HINT_MS = 3000;

/** `rehearsal`: the same surface fed by the off-air rehearsal on its own channel. It never listens to the live channel, and says on screen that it is not on air. */
export function OutputPage({ rehearsal = false }: { rehearsal?: boolean } = {}) {
  // The projector draws the operator's custom effects too: it reads the same library (same browser storage) and follows changes made in the workstation.
  useEffect(() => {
    const lib = new CustomEffects();
    lib.load();
    const onStorage = (e: StorageEvent) => { if (!e.key || e.key.includes('sc5.custom-effects')) lib.load(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const [program, setProgram] = useState<ProgramState>(IDLE);
  const [linked, setLinked] = useState(false);
  const [hint, setHint] = useState(false);
  const [assets, setAssets] = useState<Record<string, string>>({});
  const levelsRef = useRef<AudioLevels | null>(null);
  const deckRef = useRef<VideoDeck | null>(null);
  const libraryRef = useRef<MediaLibrary | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const outputIdRef = useRef(crypto.randomUUID());
  const hostRef = useRef<{ id: string; seenAt: number; seq: number } | null>(null);
  const programRef = useRef(program);
  const clockRef = useRef<MediaClock | null>(null);
  const loadedKeyRef = useRef('');
  const lastSeekRef = useRef(0);
  const driftRef = useRef<number | null>(null);
  const logoRevisionRef = useRef(-1);
  const preparedRef = useRef('');
  const rootRef = useRef<HTMLDivElement>(null);
  const fxRef = useRef<FxFrame>(EMPTY_FRAME);
  const fxReportRef = useRef<FxReport>(NO_FX_REPORT);
  const graphicsRevisionRef = useRef(-1);
  const overlayRef = useRef<OverlayFrame>(EMPTY_OVERLAY_FRAME);
  const overlayReportRef = useRef<OverlayReport>(NO_OVERLAY_REPORT);
  const mediaRef = useRef<OverlayMedia | null>(null);
  const [, setArtworkVersion] = useState(0);

  if (!libraryRef.current) {
    libraryRef.current = new MediaLibrary();
    // The projector plays the videos the workstation has made from pictures; it never starts a conversion of its own.
    libraryRef.current.variations.canConvert = false;
  }
  /** Overlay artwork is read by this window itself; only ids travel over the channel. */
  const overlayMedia = useCallback(() => (mediaRef.current ??= new OverlayMedia(() => libraryRef.current?.folder ?? null, () => setArtworkVersion((n) => n + 1))), []);
  const needArtwork = useCallback((program: ProgramState) => {
    overlayMedia().need([...referencedAssets(program.overlays), ...referencedAssets(overlayRef.current.leaving), ...program.nextArtwork]);
  }, [overlayMedia]);

  const post = useCallback((message: OutputMessage) => { try { channelRef.current?.postMessage(message); } catch { /* closing */ } }, []);

  const loadCurrent = useCallback(async (next: ProgramState) => {
    const deck = deckRef.current;
    const library = libraryRef.current;
    if (!deck || !library || !next.presetId) return;
    const key = mediaKeyOf(next.presetId, next.variationId, next.mediaRevision);
    if (loadedKeyRef.current === key) return;
    const first = loadedKeyRef.current === '';
    loadedKeyRef.current = key;
    // After a failed change the workstation goes back to what is playing: that must not be loaded again.
    const showing = deck.report();
    if (showing.activeKey === key && !showing.loadingPresetId) return;
    const presetId = next.presetId;
    if (!deck.hasPrepared(key)) {
      await library.refresh({ checkVariations: false });
      library.follow(presetId, next.variationId);
      // Only go to the network when this machine has no copy of the preset.
      if (!(await library.urlFor(presetId))) await library.refreshCloud();
      if (loadedKeyRef.current !== key) return;
      setAssets(library.snapshot([]).thumbnails);
    }
    // With a prepared player, deck.show() below is reached without any await, so nothing can release it first.
    const clock = clockRef.current;
    const startAtSec = clock && clock.presetId === next.presetId ? expectedTime(clock, Date.now(), next.loop) : 0;
    // Joining mid-show (or switching) lands on the workstation's playhead.
    const ok = await deck.show(presetId, { transitionSec: first ? 0 : next.transitionSec, transition: first ? 'cut' : next.transitionType, startAtSec, key });
    if (!ok && loadedKeyRef.current === key) loadedKeyRef.current = ''; // retried on the next message (e.g. a session file arriving)
  }, []);

  /** Prepares the cue the workstation says comes next, and releases whatever was being prepared before. */
  const prepareNext = useCallback(async (program: ProgramState) => {
    const deck = deckRef.current;
    const library = libraryRef.current;
    if (!deck || !library) return;
    deck.setStandbyMode(program.standby);
    const wanted = program.next;
    const key = wanted ? mediaKeyOf(wanted.presetId, wanted.variationId, wanted.mediaRevision) : '';
    if (preparedRef.current === key) return;
    preparedRef.current = key;
    if (!wanted) { deck.cue(null); return; }
    library.follow(wanted.presetId, wanted.variationId);
    await library.refresh({ checkVariations: false });
    if (preparedRef.current !== key) return;
    deck.cue({ presetId: wanted.presetId, key });
  }, []);

  const follow = useCallback((next: ProgramState, clock: MediaClock) => {
    const previous = programRef.current;
    programRef.current = next;
    clockRef.current = clock;
    setProgram(next);
    const deck = deckRef.current;
    if (!deck) return;
    deck.configure({ loop: next.loop, overlapSec: next.loopOverlapSec, nativeLoop: next.nativeLoop });
    deck.setBaseRate(next.rate);
    deck.setPlaying(next.playing);
    if (next.logoRevision !== logoRevisionRef.current) {
      logoRevisionRef.current = next.logoRevision;
      void libraryRef.current?.refresh({ checkVariations: false }).then(() => setAssets(libraryRef.current?.snapshot([]).thumbnails ?? {}));
    }
    if (next.graphicsRevision !== graphicsRevisionRef.current) {
      graphicsRevisionRef.current = next.graphicsRevision;
      // The show folder link may be new in this window too, so read it before the artwork that lives in it.
      void (libraryRef.current?.folder.load() ?? Promise.resolve()).then(() => overlayMedia().reload());
    }
    needArtwork(next);
    if (!next.presetId) { loadedKeyRef.current = ''; preparedRef.current = ''; deck.clear(); return; }
    libraryRef.current?.follow(next.presetId, next.variationId);
    const changing = mediaKeyOf(next.presetId, next.variationId, next.mediaRevision) !== loadedKeyRef.current;
    if (changing) void loadCurrent(next); // first: it takes the prepared player, if there is one, straight away
    void prepareNext(next); // then: the message that takes a cue also says what (if anything) comes after it
    if (changing) return;

    const report = deck.report();
    if (report.presetId !== clock.presetId || report.loadingPresetId || !(clock.durationSec > 0)) return;
    const now = Date.now();
    const expected = expectedTime(clock, now, next.loop);
    if (next.restartNonce !== previous.restartNonce) { deck.restart(); lastSeekRef.current = now; return; }
    if (next.seekNonce !== previous.seekNonce) { deck.seek(expected); lastSeekRef.current = now; return; }
    if (report.fading || clock.fading) { deck.nudge(1); return; }
    const drift = wrappedDrift(report.timeSec, expected, clock.periodSec, next.loop);
    driftRef.current = Math.round(drift * 1000);
    const correction = correctionFor(drift, next.playing);
    // Never seek across the loop seam: the overlapping pass sorts that out by itself.
    const nearSeam = next.loop && clock.periodSec > 0 && (expected < 0.6 || expected > clock.periodSec - 0.9);
    if (correction.kind === 'seek') {
      if (!nearSeam && now - lastSeekRef.current > MIN_SEEK_GAP_MS) { lastSeekRef.current = now; deck.seek(expected); }
    } else deck.nudge(correction.kind === 'rate' ? correction.rate : 1);
  }, [loadCurrent, needArtwork, overlayMedia, prepareNext]);

  const attachVideoHost = useCallback((element: HTMLDivElement | null) => {
    if (!element || deckRef.current) return;
    deckRef.current = new VideoDeck(element, (id, fresh) => libraryRef.current!.urlFor(id, fresh), () => undefined, libraryRef.current!.links);
    void loadCurrent(programRef.current);
  }, [loadCurrent]);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = rehearsal ? 'SIGNAL REHEARSAL (not on air)' : 'SIGNAL OUTPUT';
    const channel = new BroadcastChannel(scopedName(rehearsal ? `${CHANNEL_NAME}.rehearsal` : CHANNEL_NAME));
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<ChannelMessage>) => {
      const message = event.data;
      if (message.from !== 'host') return;
      const now = Date.now();
      const host = hostRef.current;
      if (host && host.id !== message.hostId && !isLost(host.seenAt, now)) return; // stay with one workstation
      if (message.type === 'bye') { if (host?.id === message.hostId) { hostRef.current = null; setLinked(false); levelsRef.current = null; deckRef.current?.nudge(1); } return; }
      if (message.type === 'close-output') { window.close(); return; }
      if (host?.id !== message.hostId) { hostRef.current = { id: message.hostId, seenAt: now, seq: 0 }; loadedKeyRef.current = ''; preparedRef.current = ''; }
      hostRef.current!.seenAt = now;
      setLinked(true);
      if (message.type === 'levels') { levelsRef.current = message.levels; fxRef.current = message.fx; overlayRef.current = message.overlays; return; }
      if (message.type === 'artwork') { overlayMedia().offer(message.variationId, message.file); return; }
      if (message.seq <= hostRef.current!.seq) return;
      hostRef.current!.seq = message.seq;
      if (message.sessionFile) libraryRef.current?.adoptSessionFile(message.sessionFile.presetId, message.sessionFile.file, message.sessionFile.variationId);
      if (message.nextFile) libraryRef.current?.adoptSessionFile(message.nextFile.presetId, message.nextFile.file, message.nextFile.variationId);
      follow(message.program, message.clock);
      if (message.nextFile) deckRef.current?.retryCue(); // the file may be what the preparation was missing
    };
    post({ from: 'output', type: 'hello', outputId: outputIdRef.current });

    let ticks = 0;
    const stopTicker = startTicker(100, () => {
      ticks += 1;
      const deck = deckRef.current;
      deck?.tick();
      const now = Date.now();
      if (hostRef.current && isLost(hostRef.current.seenAt, now)) { hostRef.current = null; setLinked(false); levelsRef.current = null; deck?.nudge(1); }
      if (ticks % 5 !== 0 || !deck) return;
      needArtwork(programRef.current); // releases what nothing needs, and retries what failed
      const media = overlayMedia();
      const wanted = referencedAssets(programRef.current.overlays);
      const unavailable = wanted.flatMap((ref) => { const art = media.artwork(ref.assetId, ref.variationId || undefined); return art.state === 'ready' || art.state === 'loading' ? [] : [{ assetId: ref.assetId, variationId: art.variation?.id ?? variationFor(media.assets.find((a) => a.id === ref.assetId), ref.variationId || undefined)?.id ?? '', state: art.state }]; });
      const nextReady = programRef.current.nextArtwork.every((ref) => media.artwork(ref.assetId, ref.variationId || undefined).state === 'ready');
      if (rootRef.current) rootRef.current.dataset.nextArtwork = programRef.current.nextArtwork.length ? (nextReady ? 'ready' : 'loading') : 'none';
      const report = deck.report();
      const metrics = deck.metrics();
      // Whether the last change really used a prepared player (read by the diagnostics and the tests).
      if (rootRef.current && report.lastSwitch) rootRef.current.dataset.lastSwitch = `${report.lastSwitch.preloaded ? 'preloaded' : 'loaded'} ${report.lastSwitch.ms} ${report.lastSwitch.key}`;
      post({
        from: 'output', type: 'status', outputId: outputIdRef.current,
        status: {
          outputId: outputIdRef.current, atMs: now, presetId: report.presetId, timeSec: report.timeSec, driftMs: hostRef.current ? driftRef.current : null,
          status: report.error && !report.presetId ? 'error' : report.status, fullscreen: document.fullscreenElement !== null,
          width: Math.round(window.innerWidth * window.devicePixelRatio), height: Math.round(window.innerHeight * window.devicePixelRatio),
          droppedFrames: metrics.droppedFrames, totalFrames: metrics.totalFrames, maxGapMs: metrics.maxGapMs, gapsOver100: metrics.gapsOver100,
          visible: document.visibilityState === 'visible', effects: fxReportRef.current.active,
          next: report.next ? { key: report.next.key, state: report.next.state } : null, players: report.elements, limited: report.limited, lastSwitch: report.lastSwitch,
          overlays: { shown: overlayReportRef.current.shown, generators: overlayReportRef.current.generators, videos: overlayReportRef.current.videos, generatorMs: overlayReportRef.current.generatorMs, failed: overlayReportRef.current.failed, unavailable, nextReady },
          fxPasses: fxReportRef.current.passes, fxLevel: fxReportRef.current.level, fxFrameMs: fxReportRef.current.frameMs, fxExternal: fxReportRef.current.external, fxFailed: fxReportRef.current.failed, fxContextLosses: fxReportRef.current.contextLosses,
        },
      });
      // Re-announce until a workstation answers (covers the workstation reloading).
      if (!hostRef.current) post({ from: 'output', type: 'hello', outputId: outputIdRef.current });
    });

    const leave = () => post({ from: 'output', type: 'bye', outputId: outputIdRef.current });
    window.addEventListener('pagehide', leave);
    return () => {
      leave();
      window.removeEventListener('pagehide', leave);
      stopTicker();
      channel.close();
      channelRef.current = null;
      deckRef.current?.destroy();
      deckRef.current = null;
      loadedKeyRef.current = '';
      preparedRef.current = '';
      libraryRef.current?.dispose();
      mediaRef.current?.dispose();
      mediaRef.current = null;
      graphicsRevisionRef.current = -1;
      document.title = previousTitle;
    };
  }, [follow, needArtwork, overlayMedia, post, rehearsal]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }, []);

  useEffect(() => {
    let timer = 0;
    const reveal = () => { setHint(true); window.clearTimeout(timer); timer = window.setTimeout(() => setHint(false), HINT_MS); };
    const keys = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'f') toggleFullscreen();
      if (key === 'b') {
        const blackout = !programRef.current.blackout;
        programRef.current = { ...programRef.current, blackout }; // immediate, even with no workstation
        setProgram(programRef.current);
        post({ from: 'output', type: 'blackout', outputId: outputIdRef.current, blackout });
      }
    };
    window.addEventListener('mousemove', reveal);
    window.addEventListener('keydown', keys);
    return () => { window.clearTimeout(timer); window.removeEventListener('mousemove', reveal); window.removeEventListener('keydown', keys); };
  }, [post, toggleFullscreen]);

  const artwork = (id: string) => assets[id] ?? OFFICIAL_PRESETS.find((p) => p.id === id)?.thumbnail ?? null;


  // Output trim chosen on the workstation (Engine → Output): placement, brightness, contrast, gamma, colour temperature, and test patterns.
  const out = useSyncExternalStore(outputStore.subscribe, outputStore.getSnapshot);
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => { const on = () => setWin({ w: window.innerWidth, h: window.innerHeight }); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  const untouched = isDefaultOutput(out.settings);
  const plan = filterPlan(out.settings);
  const rect = pictureRect(win, out.settings);
  const frameStyle: CSSProperties | undefined = untouched ? undefined : { position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, filter: [plan.matrix || plan.gammaExponent ? 'url(#sc-out-trim)' : '', plan.css !== 'none' ? plan.css : ''].filter(Boolean).join(' ') || undefined };
  const shapes = out.pattern === 'off' ? [] : patternShapes(out.pattern, win);
  const guide = out.settings.safeAreaPct > 0 && out.pattern !== 'off' ? safeAreaRect(win, out.settings) : null;

  return (
    <div ref={rootRef} className={`sc-output${hint ? ' sc-output--hint' : ''}`} onDoubleClick={toggleFullscreen} data-testid="sc-output" data-linked={linked ? 'yes' : 'no'} data-pattern={out.pattern}>
      {(plan.matrix || plan.gammaExponent) && (
        <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
          <filter id="sc-out-trim" colorInterpolationFilters="sRGB">
            {plan.matrix && <feColorMatrix type="matrix" values={plan.matrix} />}
            {plan.gammaExponent && <feComponentTransfer><feFuncR type="gamma" exponent={plan.gammaExponent} /><feFuncG type="gamma" exponent={plan.gammaExponent} /><feFuncB type="gamma" exponent={plan.gammaExponent} /></feComponentTransfer>}
          </filter>
        </svg>
      )}
      <div className="sc-output__frame" style={frameStyle} data-testid="sc-output-frame">
        <ProgramStage program={program} levelsRef={levelsRef} fxRef={fxRef} fxReportRef={fxReportRef} overlayRef={overlayRef} overlayReportRef={overlayReportRef} overlayArtwork={(id, variation) => overlayMedia().artwork(id, variation)} videoHostRef={attachVideoHost} artwork={artwork} logoUrl={assets['brand-logo'] ?? null} />
      </div>
      {shapes.length > 0 && (
        <svg className="sc-output__pattern" data-testid="sc-output-pattern" width={win.w} height={win.h} viewBox={`0 0 ${win.w} ${win.h}`} style={{ position: 'absolute', inset: 0, zIndex: 50, pointerEvents: 'none' }} aria-hidden="true">
          {shapes.map((s, i) => (s.kind === 'rect' ? <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill={s.fill} /> : <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.stroke} strokeWidth={s.width} />))}
          {guide && <rect x={guide.x} y={guide.y} width={guide.w} height={guide.h} fill="none" stroke="#ffdd00" strokeWidth={2} strokeDasharray="12 8" />}
        </svg>
      )}
      {rehearsal && <p data-testid="sc-rehearsal-banner" style={{ position: 'absolute', top: 8, left: 8, zIndex: 60, margin: 0, padding: '4px 10px', background: '#ffdd00', color: '#000', font: '700 13px/1.2 system-ui, sans-serif', letterSpacing: '0.08em', pointerEvents: 'none' }}>REHEARSAL: NOT ON AIR</p>}
      {(hint || (!linked && !program.presetId)) && (
        <p className="sc-output__hint">{linked ? 'Drag this window to the projector, then double-click (or press F) for fullscreen · B = blackout' : 'Waiting for the Signal Control workstation…'}</p>
      )}
    </div>
  );
}
