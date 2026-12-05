import { assert, importCompiled, report } from './runner.mjs';
const lib = (name) => importCompiled(new URL(`../../src/features/signal-control/lib/${name}.ts`, import.meta.url).pathname);
const [tempo, audio, loop, sync, layers, seq, access] = await Promise.all(['tempo', 'analysis', 'loopPlan', 'syncProtocol', 'layers', 'sequence', 'access'].map(lib));

// ---- tempo
let taps = [];
let bpm = null;
for (let i = 0; i < 6; i += 1) ({ taps, bpm } = tempo.registerTap(taps, 10_000 + i * 500));
assert('tap tempo: 500 ms taps => 120 BPM', bpm === 120);
({ taps, bpm } = tempo.registerTap(taps, 10_000 + 6 * 500 + 180));
assert('tap tempo: one sloppy tap does not drag the median', bpm === 120);
assert('tap tempo: a long pause starts again', tempo.registerTap(taps, 99_000).taps.length === 1);
assert('tap tempo: out-of-range intervals give no BPM', tempo.registerTap([0], 100).bpm === null);
assert('BPM is clamped to 40..240', tempo.clampBpm(10) === 40 && tempo.clampBpm(999) === 240 && tempo.clampBpm(NaN) === 120);
assert('beat position counts from the downbeat', tempo.beatPosition(2_250, 0, 120).beat === 4 && tempo.beatPosition(2_250, 0, 120).beatInBar === 0 && Math.abs(tempo.beatPosition(2_250, 0, 120).phase - 0.5) < 1e-9);
assert('time to next beat', Math.abs(tempo.msToNextBeat(1_200, 0, 120) - 300) < 1e-9 && tempo.msToNextBeat(1_500, 0, 120) === 0);
let capOk = true;
for (let b = 40; b <= 240; b += 1) if (b / 60 / tempo.beatsPerPulse(b) > tempo.MAX_PULSE_HZ + 1e-9) capOk = false;
assert('no tempo from 40 to 240 BPM ever pulses more than 3 times a second', capOk);

// ---- audio analysis and flash safety
const rate = 48_000;
const bins = new Uint8Array(1024);
const hz = rate / 2048;
for (let i = 0; i < bins.length; i += 1) if (i * hz >= 60 && i * hz < 250) bins[i] = 255;
const band = (k) => audio.bandLevel(bins, rate, ...audio.BANDS[k]);
assert('a bass-only spectrum reads as bass, not mid or high', band('bass') > 0.8 && band('mid') < 0.1 && band('high') === 0);
assert('silence gives an all-zero spectrum', audio.logSpectrum(new Uint8Array(1024), rate).every((v) => v === 0));
assert('waveform maps byte silence (128) to 0', audio.waveformPoints(new Uint8Array(2048).fill(128)).every((v) => v === 0));
let level = 0;
let ms = 0;
while (level < 1) { level = audio.slewLimit(level, 1, 16, true); ms += 16; }
assert('flash safety: a full-scale brightness rise takes at least 160 ms', ms >= 160);
assert('flash safety caps full-frame effect opacity at 0.22', audio.flashAlphaCap(true) === 0.22 && audio.flashAlphaCap(false) <= 0.4);
assert('a stalled frame cannot jump the envelope (dt capped at 100 ms)', audio.slewLimit(0, 1, 5_000, true) <= 0.61);
const detector = audio.newBeatDetector();
let beats = 0;
for (let t = 0; t < 8_000; t += 33) if (audio.detectBeat(detector, t % 500 < 90 ? 0.9 : 0.05, t)) beats += 1;
assert('beat detector finds a 120 BPM kick pattern', beats >= 13 && beats <= 17);
const estimate = audio.estimateBpm(detector, 8_000);
assert(`beat detector estimates ~120 BPM (got ${estimate})`, estimate !== null && Math.abs(estimate - 120) <= 6);
const quiet = audio.newBeatDetector();
let ghosts = 0;
for (let t = 0; t < 6_000; t += 33) if (audio.detectBeat(quiet, 0.3, t)) ghosts += 1;
assert('a steady tone is not mistaken for beats (at most the initial onset)', ghosts <= 1 && audio.estimateBpm(quiet, 6_000) === null);
const routing = audio.defaultRouting();
routing.opacity = { source: 'high', amount: 1 };
const mod = audio.modulationFrom(routing, { ...audio.SILENT_LEVELS, bass: 1, high: 0.5 }, 1);
assert('routing drives only the assigned targets', Math.abs(mod.opacity - 0.5) < 1e-9 && mod.particles === 0);
assert('with no audio input nothing is modulated', Object.values(audio.modulationFrom(routing, null, 1)).every((v) => v === 0));
const forced = audio.normalizeRouting({ opacity: { source: 'nope', amount: 1 }, particles: { source: 'beat', amount: 7 } });
assert('invalid routing values are reset or clamped', forced.opacity.source === 'off' && forced.particles.source === 'beat' && forced.particles.amount === 1);

// ---- loop planning
assert('Liquid Motion: preload starts before the 1.5 s overlap', loop.loopAction(289.0, 294.433, 1.5) === 'preload' && loop.loopAction(293.0, 294.433, 1.5) === 'fade' && loop.loopAction(100, 294.433, 1.5) === 'none');
assert('loop period shortens by the overlap', Math.abs(loop.loopPeriod(294.433, 1.5) - 292.933) < 1e-9);
assert('overlap never exceeds a third of a short clip', loop.effectiveOverlap(3, 10) === 1);

// ---- projector sync
const clock = { presetId: '001', timeSec: 292.7, atMs: 1_000, playing: true, durationSec: 294.433, periodSec: 292.933, rate: 1, fading: false };
assert('expected time wraps across the loop boundary', Math.abs(sync.expectedTime(clock, 1_500, true) - 0.267) < 0.002);
assert('expected time honours playback speed', Math.abs(sync.expectedTime({ ...clock, timeSec: 10, rate: 1.5 }, 3_000, true) - 13) < 1e-9);
assert('a paused clock does not advance', sync.expectedTime({ ...clock, timeSec: 10, playing: false }, 9_000, true) === 10);
assert('drift takes the short way round the loop', Math.abs(sync.wrappedDrift(292.9, 0.05, 292.933, true) - -0.083) < 0.002);
assert('tiny drift is ignored', sync.correctionFor(0.03, true).kind === 'none');
assert('ahead => slow down slightly', sync.correctionFor(0.2, true).kind === 'rate' && sync.correctionFor(0.2, true).rate < 1 && sync.correctionFor(0.2, true).rate >= 0.94);
assert('behind => speed up slightly', sync.correctionFor(-0.2, true).rate > 1);
assert('large drift => seek', sync.correctionFor(0.8, true).kind === 'seek');
assert('silence for more than 2.5 s means the other window is lost', sync.isLost(1_000, 3_600) && !sync.isLost(1_000, 3_000) && sync.isLost(null, 0));

// ---- layers
const restored = layers.normalizeLayers([{ id: 'L3', opacity: 9, blend: 'burn', visible: false }, { id: 'L9' }, { id: 'L1', config: { backdrop: 'url(javascript:x)' } }]);
assert('persisted layers are rebuilt as exactly L5..L1', restored.map((l) => l.id).join() === 'L5,L4,L3,L2,L1');
assert('invalid values are clamped or reset', restored[2].opacity === 1 && restored[2].blend === 'screen' && restored[2].visible === false && restored[4].config.backdrop === 'black');
assert('branding starts hidden so the original animation is untouched', layers.defaultLayers()[0].visible === false);

// ---- sets and sequences
const cues = [10, 20, 30].map((d, i) => seq.normalizeCue({ id: `c${i}`, presetId: `00${i + 1}`, bpm: 128 + i, durationSec: d, transitionSec: 4 }, `c${i}`));
assert('a transition never outlasts half its scene', seq.normalizeCue({ presetId: '001', durationSec: 4, transitionSec: 20 }, 'x').transitionSec === 2);
assert('a cue without a valid preset is rejected', seq.normalizeCue({ presetId: '../..' }, 'x') === null);
let state = seq.startSequence(cues, 0);
let tick = seq.tickSequence(state, cues, true, 9_999);
assert('no advance before the scene ends', tick.entered === null);
tick = seq.tickSequence(state, cues, true, 10_000);
assert('advances exactly at the scene boundary', tick.entered.id === 'c1' && tick.state.startedAtMs === 10_000);
tick = seq.tickSequence(state, cues, true, 61_500);
assert('after a long gap it lands on the right cue and keeps schedule timing', tick.state.cueId === 'c0' && tick.state.startedAtMs === 60_000);
assert('a non-looping set finishes', seq.tickSequence(state, cues, false, 60_000).finished === true);
tick = seq.tickSequence(state, cues, true, 60_000 * 1000 + 15_000);
assert('hours of throttling resolve to the correct cue without iterating every pass', tick.state.cueId === 'c1');
let paused = seq.pauseSequence(state, 4_000);
assert('pause freezes elapsed time', seq.elapsedSec(paused, 50_000) === 4 && seq.tickSequence(paused, cues, true, 50_000).entered === null);
paused = seq.resumeSequence(paused, 50_000);
assert('resume continues where it paused', seq.elapsedSec(paused, 52_000) === 6);
assert('reordering never loses the live cue', seq.tickSequence(state, seq.moveItem(cues, 0, 2), true, 1_000).state.cueId === 'c0');
assert('deleting the live cue restarts cleanly', seq.tickSequence(state, cues.slice(1), true, 1_000).entered.id === 'c1');
const saved = { schema: 1, name: 'Liquid Hour', loop: false, cues: Array.from({ length: 30 }, (_, i) => ({ id: 'same', presetId: '001', bpm: 140, durationSec: 120, transitionSec: 6, transitionType: 'dip', intensity: 0.5, reactive: 'particles', label: `Scene ${i}` })) };
const parsed = seq.parseCueSet(JSON.stringify(saved));
assert('a one-hour, 30-cue set round-trips', parsed.ok && seq.totalDurationSec(parsed.set.cues) === 3600 && parsed.set.loop === false && parsed.set.cues[0].transitionType === 'dip' && parsed.set.cues[0].reactive === 'particles' && parsed.set.cues[0].intensity === 0.5);
assert('duplicate cue ids are made unique', new Set(parsed.set.cues.map((c) => c.id)).size === 30);
assert('invalid files are refused, never half-loaded', !seq.parseCueSet('nope').ok && !seq.parseCueSet({ schema: 2, cues: [] }).ok && !seq.parseCueSet({ schema: 1, cues: [{ presetId: 'x' }] }).ok && !seq.parseCueSet({ schema: 1, cues: new Array(201).fill({ presetId: '001' }) }).ok);
assert('duplicate set names never overwrite', seq.copyName('Night', []) === 'Night copy' && seq.copyName('Night copy', ['Night copy']) === 'Night copy 2');
assert('clock formatting', seq.formatClock(294.4) === '04:54');

// ---- authorization decisions
assert('only an explicit true grants access', access.nextAccess('checking', { data: true, error: null }).state === 'allowed' && [false, null, 'true', 1, {}].every((v) => access.nextAccess('checking', { data: v, error: null }).state === 'denied'));
assert('a revocation takes effect on the next check', access.nextAccess('allowed', { data: false, error: null }).state === 'denied');
assert('missing database function => unavailable (closed), even for a previously allowed page', access.nextAccess('allowed', { data: null, error: { code: 'PGRST202' } }).state === 'unavailable');
assert('permission error => denied', access.nextAccess('allowed', { data: null, error: { code: '42501' } }).state === 'denied');
assert('a network blip keeps an already verified show running, marked stale', JSON.stringify(access.nextAccess('allowed', { data: null, error: { message: 'Failed to fetch' } })) === JSON.stringify({ state: 'allowed', stale: true }));
assert('a network error never grants access', ['checking', 'denied', 'error', 'unavailable'].every((p) => access.nextAccess(p, { data: null, error: { message: 'Failed to fetch' } }).state === 'error'));
report('signalControlCore');
