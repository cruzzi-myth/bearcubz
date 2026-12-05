// Effects, flash safety, per-preset settings, the local-media manifest and the passive Link packet reader.
import { assert, importCompiled, report } from './runner.mjs';
import { parseLinkPacket } from '../../tools/signal-link/linkProtocol.mjs';
const lib = (name) => importCompiled(new URL(`../../src/features/signal-control/lib/${name}.ts`, import.meta.url).pathname);
const [audio, effects, profile, manifest, layers, media] = await Promise.all(['analysis', 'effects', 'presetProfile', 'mediaManifest', 'layers', 'mediaCheck'].map(lib));

// ---- routing keeps only the two targets outside the FX rack (every GPU effect is tested in signalControlFx)
const routing = audio.defaultRouting();
assert('routing holds only the opacity dip and L3 particle movement', audio.MOD_TARGETS.map((m) => m.id).join() === 'opacity,particles');
assert('with no audio input nothing is routed', Object.values(audio.modulationFrom(routing, null, 1)).every((v) => v === 0));
const loud = { ...audio.SILENT_LEVELS, bass: 0.9, mid: 0.2, high: 0.1, beat: 1 };
assert('adjustable reactive intensity scales routing down to nothing', Object.values(audio.modulationFrom(routing, loud, 0)).every((v) => v === 0));
const cleaned = audio.normalizeRouting({ opacity: { source: 'nope', amount: 9 }, liquid: { source: 'bass', amount: 1 } });
assert('invalid or retired routing values are reset or dropped', cleaned.opacity.source === 'off' && cleaned.opacity.amount === 1 && !('liquid' in cleaned));

// ---- flash safety
const governor = audio.newFlashGovernor();
let value = 0;
const rises = [];
let wasRising = false;
for (let t = 0; t < 5000; t += 16) {
  const target = Math.floor(t / 50) % 2 ? 1 : 0; // a 10 Hz square wave
  const next = audio.governRise(governor, value, target, t);
  const rising = next > value + 0.01;
  if (rising && !wasRising) rises.push(t);
  wasRising = rising;
  value = next;
}
let worst = 0;
for (const start of rises) worst = Math.max(worst, rises.filter((t) => t >= start && t < start + 1000).length);
assert(`a 10 Hz strobe input produces at most 3 brightening events in any second (got ${worst})`, worst <= 3 && rises.length >= 10);
assert('falling is never held back', audio.governRise(audio.newFlashGovernor(), 0.8, 0.1, 0) === 0.1);
{ // RC2: the spacing is 400 ms, so even with 40 ms of timing jitter on every spacing four brightening events could not land inside one second
  assert('the governor spaces rises at least 400 ms apart (RC2)', audio.MIN_RISE_INTERVAL_MS === 400);
  const g = audio.newFlashGovernor(); let v = 0; let was = false; const at = [];
  for (let t = 0; t < 20000; t += 8) { const next = audio.governRise(g, v, Math.floor(t / 20) % 2 ? 1 : 0, t); const rising = next > v + 0.01; if (rising && !was) at.push(t); was = rising; v = next; }
  const gaps = at.slice(1).map((x, k) => x - at[k]);
  assert(`rises came at most 2.5 a second and never closer than 400 ms (closest ${Math.min(...gaps)} ms, ${at.length} rises in 20 s)`, Math.min(...gaps) >= 400 && at.length <= 51 && at.length >= 40);
  assert('with 66 ms of jitter taken off every spacing, still never four in one second', Math.min(...gaps) - 66 > 1000 / 3 - 1);
}

// ---- ripple and colour maths
const ring = effects.newRippleState();
assert('no ring while the source is quiet', effects.stepRipple(ring, 0.2, 0) === 1);
assert('a ring launches when the source rises', effects.stepRipple(ring, 0.9, 100) === 0 && effects.stepRipple(ring, 0.9, 550) === 0.5);
effects.stepRipple(ring, 0.1, 560);
assert('rings are limited to about three a second', effects.stepRipple(ring, 0.9, 300 + 100 - 10) > 0);
assert('a ring ends after its lifetime', effects.stepRipple(effects.newRippleState(), 0.9, 0) === 0 && effects.stepRipple(ring, 0.1, 5000) === 1);
assert('colour follows the dominant band', effects.tintWeights(1, 0.1, 0.1)[0] > 0.9 && effects.tintWeights(0.1, 0.1, 1)[2] > 0.9 && effects.tintWeights(0, 0, 0).every((v) => v === 0));

// ---- no cropping by default
assert('the cinematic layer defaults to the whole frame (no crop, no stretch)', layers.defaultLayers().find((l) => l.id === 'L2').config.fit === 'contain');

// ---- per-preset settings
const global = { sensitivity: 1, smoothing: 0.7, intensity: 0.65, routing, style: 'spectrum' };
const own = profile.normalizePresetReactive({ intensity: 0.2, sensitivity: 99, style: 'ring', routing: { opacity: { source: 'bass', amount: 1 } } }, global, audio.normalizeRouting);
assert('a preset profile is validated and filled from the global settings', own.intensity === 0.2 && own.sensitivity === 4 && own.smoothing === 0.7 && own.style === 'ring' && own.routing.opacity.source === 'bass');
const live = profile.effectiveReactive(global, { reactive: own }, true);
assert('a preset with its own settings overrides the global ones', live.own && live.reactive.intensity === 0.2 && live.style === 'ring' && live.routing.opacity.source === 'bass');
const fallback = profile.effectiveReactive(global, undefined, false);
assert('other presets use the global settings; flash safety is never per preset', !fallback.own && fallback.reactive.intensity === 0.65 && fallback.reactive.flashSafety === false && live.reactive.flashSafety === true);
assert('a preset transition overrides the global crossfade', profile.effectiveTransition({ transition: { type: 'dip', durationSec: 2 } }, 4).type === 'dip' && profile.effectiveTransition(undefined, 4).durationSec === 4);
assert('invalid preset transitions are ignored; durations are clamped', profile.normalizeTransition({ type: 'wipe' }) === undefined && profile.normalizeTransition({ type: 'crossfade', durationSec: 999 }).durationSec === 20);

// ---- local media manifest for all presets
assert('only plain paths inside the linked folder are accepted', manifest.safeRelativePath('LIQUID_MOTION/1129.mov').length === 2 && ['../x.mov', '/Users/a.mov', 'a/../../b.mov', 'file:///a.mov', 'https://x/y.mp4', 'a\\b.mov', '', 'a//b.mov', 'C:/x.mp4'].every((p) => manifest.safeRelativePath(p) === null));
const presets = Array.from({ length: 15 }, (_, i) => ({ id: String(i + 1).padStart(3, '0'), name: `P${i + 1}` }));
const template = manifest.parseMediaManifest(manifest.manifestTemplate(presets));
assert('the template lists all 15 presets and parses', template.ok && Object.keys(template.manifest.presets).length === 15);
const full = { schema: 1, presets: Object.fromEntries(presets.map((p) => [p.id, { video: `masters/${p.id} clip.mov`, artwork: `artwork/${p.id}.jpg`, loopOverlapSec: 2 }])) };
const parsed = manifest.parseMediaManifest(JSON.stringify(full));
assert('all 15 presets can each name their own local master', parsed.ok && presets.every((p) => parsed.manifest.presets[p.id].video === `masters/${p.id} clip.mov`));
assert('a manifest that points outside the folder or at a non-video is refused', !manifest.parseMediaManifest({ schema: 1, presets: { '001': { video: '../secret.mov' } } }).ok && !manifest.parseMediaManifest({ schema: 1, presets: { '001': { video: 'notes.txt' } } }).ok && !manifest.parseMediaManifest({ schema: 2, presets: {} }).ok && !manifest.parseMediaManifest({ schema: 1, presets: { abc: {} } }).ok);
const auto = manifest.autoMatch([{ path: 'LIQUID_MOTION/1129.mov', size: 443151350 }, { path: '002 Submerged.mp4', size: 5 }, { path: 'art/003.jpg', size: 5 }, { path: '099 unknown.mp4', size: 5 }, { path: 'LIQUID_MOTION/1129-Cover.jpg', size: 5 }], [{ id: '001', sizes: [443008981, 443151350] }], presets.map((p) => p.id));
assert('without a manifest: the known master by size, others by preset number; the promotional cover is not matched', auto.videos['001'][0] === 'LIQUID_MOTION/1129.mov' && auto.videos['002'][0] === '002 Submerged.mp4' && !auto.videos['099'] && auto.artwork['003'] === 'art/003.jpg' && !auto.artwork['001']);

// ---- the untouched master is a verified source
const expected = { bytes: 100, fingerprint: 'run', durationSec: 294.4, width: 1934, height: 1080, master: { bytes: 120, fingerprint: 'orig' } };
const probed = { durationSec: 294.4, width: 1934, height: 1080 };
assert('the original master verifies, as does its runtime copy', media.judgeVideo({ ...probed, bytes: 120, fingerprint: 'orig' }, expected).matched === 'master' && media.judgeVideo({ ...probed, bytes: 100, fingerprint: 'run' }, expected).matched === 'runtime');
assert('anything else is never labelled verified', media.judgeVideo({ ...probed, bytes: 120, fingerprint: 'run' }, expected).verification === 'operator');

// ---- passive Link packet reader (synthetic packet built from the documented layout)
const entry = (key, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(key, 0); head.writeUInt32BE(body.length, 4); return Buffer.concat([head, body]); };
const timeline = Buffer.alloc(24);
timeline.writeBigInt64BE(BigInt(Math.round(60e6 / 128)), 0);
const packet = Buffer.concat([Buffer.from('_asdp_v'), Buffer.from([1, 1, 5, 0, 0]), Buffer.alloc(8, 0xab), entry(0x736d6d6d, Buffer.alloc(4)), entry(0x746d6c6e, timeline)]);
const link = parseLinkPacket(packet);
assert('reads message type, peer and tempo from a well-formed announcement', link?.type === 'alive' && link.nodeId === 'abababababababab' && Math.abs(link.timeline.bpm - 128) < 0.001);
assert('rejects foreign, truncated and oversized-field datagrams without throwing', parseLinkPacket(Buffer.from('hello world, not link at all')) === null && parseLinkPacket(packet.subarray(0, packet.length - 3)) === null && parseLinkPacket(Buffer.concat([packet, Buffer.from([0, 0, 0, 1, 255, 255, 255, 255])])) === null);
report('signalControlEngine');
