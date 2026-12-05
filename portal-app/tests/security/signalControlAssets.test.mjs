// Registry integrity, media identity (browser/importer parity) and repository hygiene for Signal Control.
import { existsSync, openAsBlob, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assert, importCompiled, report } from './runner.mjs';

const feature = new URL('../../src/features/signal-control/', import.meta.url).pathname;
const { CATALOG } = await importCompiled(join(feature, 'registry/catalog.ts'));
const media = await importCompiled(join(feature, 'lib/mediaCheck.ts'));
const { safeReturnTo } = await importCompiled(new URL('../../src/features/auth/authLinkErrors.ts', import.meta.url).pathname);

const OFFICIAL = ['Liquid Motion', 'Submerged', 'Hyperdrive', 'Liquid Chrome', 'Signal Corrupted', 'Celestial Frequency', 'Peak Frequency', 'End Transmission', 'The Core', 'Black Signal', 'Machine Language', 'Altered State', 'Moon Racers', 'Liquid Hour Signature I', 'Liquid Hour Signature II'];
assert('exactly 16 official presets: the original fifteen unchanged in order, then Neo Tokyo', CATALOG.map((p) => p.name).join('|') === [...OFFICIAL, 'Neo Tokyo'].join('|'));
assert('ids are 001..016', CATALOG.map((p) => p.id).join() === Array.from({ length: 16 }, (_, i) => String(i + 1).padStart(3, '0')).join());
assert('no artwork is bundled with the app (the repository and website are public)', !existsSync(join(feature, 'assets')));

const manifests = readdirSync(join(feature, 'registry/manifests')).filter((f) => f.endsWith('.json'));
assert('only Liquid Motion and Neo Tokyo have a recorded master (no invented video for the other 14)', manifests.sort().join() === '001.json,016.json');
const neoText = readFileSync(join(feature, 'registry/manifests/016.json'), 'utf8');
const neo = JSON.parse(neoText);
const neoEntry = CATALOG.find((p) => p.id === '016');
assert('Neo Tokyo: variation 001 is SQUADRON, and the catalogue names the same master as its manifest', neoEntry.masterLabel === 'SQUADRON' && neoEntry.masterFingerprint === neo.source.fingerprint && neo.fingerprint === neo.source.fingerprint && neo.bytes === 66112372 && neo.source.fileName === 'neotokyo.mov');
assert('Neo Tokyo: the approved master plays as it is (H.264 1934x1080 30 fps, 44.1 s)', neo.runtimeMethod === 'original' && neo.codec === 'h264' && neo.width === 1934 && neo.height === 1080 && neo.frameRate === 30 && neo.durationSec === 44.1);
assert('Neo Tokyo: the record holds no absolute local path', !/\/Users\/|\/Volumes\/|file:\/\//.test(neoText));
const text = readFileSync(join(feature, 'registry/manifests/001.json'), 'utf8');
const m = JSON.parse(text);
assert('manifest holds no absolute local path', !/\/Users\/|\/Volumes\/|file:\/\/|[A-Z]:\\\\/.test(text));
assert('runtime: H.264 yuv420p 1934x1080 30 fps, ~4:54', m.codec === 'h264' && m.pixelFormat === 'yuv420p' && m.width === 1934 && m.height === 1080 && m.frameRate === 30 && Math.abs(m.durationSec - 294.433) < 0.01);
assert('runtime was remuxed bit-exact with fast start and no audio', m.runtimeMethod === 'remux' && m.checks.videoStreamBitExact && m.checks.fastStart && m.checks.noAudioTrack && m.checks.frameCountPreserved);
assert('the measured seam is discontinuous, so an overlapping loop is configured', m.loop.mode === 'crossfade' && m.loop.crossfadeSec > 0 && m.loop.seamSsim < 0.5);
assert('manifest records the supplied master with its fingerprint', m.source.fileName === '1129.mov' && m.source.bytes === 443151350 && /^[0-9a-f]{64}$/.test(m.source.fingerprint));

const runtime = join(process.env.SIGNAL_CONTROL_MEDIA_DIR ?? join(homedir(), 'Movies', 'SignalControl_Media'), '001', m.fileName);
if (existsSync(runtime)) {
  const blob = await openAsBlob(runtime);
  const print = await media.fingerprintBlob(blob);
  assert('browser fingerprint code matches the importer on the real runtime file', print === m.fingerprint && statSync(runtime).size === m.bytes);
  const expected = { bytes: m.bytes, fingerprint: m.fingerprint, durationSec: m.durationSec, width: m.width, height: m.height };
  assert('the real file is judged verified', media.judgeVideo({ ...expected, fingerprint: print }, expected).verification === 'verified');
} else console.log('NOT RUN real-runtime parity: runtime file not present on this machine');

const master = process.env.SIGNAL_CONTROL_MASTER ?? '';
if (master && existsSync(master)) {
  const print = await media.fingerprintBlob(await openAsBlob(master));
  assert('browser fingerprint code recognises the real untouched master', print === m.source.fingerprint && statSync(master).size === m.source.bytes);
} else console.log('NOT RUN real-master recognition: set SIGNAL_CONTROL_MASTER to the master on this machine');

const expected = { bytes: 100, fingerprint: 'aa', durationSec: 294.4, width: 1934, height: 1080 };
const other = media.judgeVideo({ bytes: 99, fingerprint: 'bb', durationSec: 293.4, width: 640, height: 356 }, expected);
assert('a different export is never labelled verified, and says why', other.ok && other.verification === 'operator' && /Does NOT match/.test(other.notes[0]) && other.notes.some((n) => /Low resolution/.test(n)));
assert('an unplayable file is refused', !media.judgeVideo({ bytes: 1, fingerprint: 'x', durationSec: 0, width: 0, height: 0 }, null).ok);
assert('fingerprint changes with content and with size', (await media.fingerprintBlob(new Blob(['abc']))) !== (await media.fingerprintBlob(new Blob(['abd']))) && (await media.fingerprintBlob(new Blob(['abc']))) !== (await media.fingerprintBlob(new Blob(['abcc']))));

assert('sign-in can return to the Signal Control tabs', ['/signal-control', '/signal-control/library', '/signal-control/sets', '/signal-control/engine'].every((p) => safeReturnTo(p) === p));
assert('…but nothing else under that prefix, and never off-site', [null, '/signal-control/output', '/signal-control/../admin', '/signal-controlx', '//evil.example/signal-control', 'https://evil.example/signal-control'].every((p) => safeReturnTo(p) === null));

const sources = [];
const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx|css|json)$/.test(e.name)) sources.push(readFileSync(p, 'utf8')); } };
walk(feature);
assert('no browser code contains a local filesystem path', sources.every((s) => !/\/Users\/|\/Volumes\/|image_asset_bible/i.test(s)));
assert('no browser code creates public media URLs', sources.every((s) => !/getPublicUrl/.test(s)));
const repoRoot = new URL('../../../', import.meta.url).pathname;
const candidates = execFileSync('git', ['-C', repoRoot, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n');
const ours = candidates.filter((f) => /signal-?control/i.test(f));
const heavy = ours.filter((f) => /\.(mp4|mov|webm|zip|mkv)$/i.test(f) || (existsSync(join(repoRoot, f)) && statSync(join(repoRoot, f)).size > 3_000_000));
assert('no video, archive or file over 3 MB would enter Git', heavy.length === 0);
const pictures = ours.filter((f) => /\.(jpe?g|png|webp|gif|heic|tiff?)$/i.test(f));
assert(`no Signal Control artwork or screenshot would enter the public repository (found ${pictures.length})`, pictures.length === 0);
const privateDocs = ours.filter((f) => /docs\/signal-control\/(private|screenshots)\//.test(f));
assert('review reports with private details stay out of Git', privateDocs.length === 0);
report('signalControlAssets');
