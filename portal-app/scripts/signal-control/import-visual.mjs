#!/usr/bin/env node
// SIGNAL CONTROL — repeatable visual-asset import.
//
//   node scripts/signal-control/import-visual.mjs --id 001 --source <master video> [--thumbnail <image>] [options]
//   node scripts/signal-control/import-visual.mjs --id 002 --thumbnail <image>        (thumbnail only)
//
// Options: --out <media dir>            default $SIGNAL_CONTROL_MEDIA_DIR or ~/Movies/SignalControl_Media
//          --crossfade <seconds>        loop / transition overlap recorded for this preset (default 1.5)
//          --thumb-crop-bottom <px>     trim baked-in captions from a supplied thumbnail
//          --force-transcode            re-encode even when the video stream is already browser-safe
//
// Guarantees:
//   * The source is only ever read. Its SHA-256 is taken before and after, and the two must match.
//   * Nothing is written inside the source folder or inside a Git working tree, except the small, path-free
//     registry/manifests/<id>.json. Artwork goes to <media dir>/artwork/<id>.jpg: this repository is public, so
//     artwork is loaded by the app from the operator's Mac (Library → Import artwork).
//   * A browser-safe H.264/yuv420p master is REMUXED (video stream copied bit for bit, verified by stream hash).
//     Anything else is transcoded at CRF 16 with the original frame rate and resolution.
//   * The manifest holds file NAMES only — never an absolute local path.
// Requires ffmpeg + ffprobe on PATH.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, openSync, readSync, closeSync, readFileSync, renameSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

const APP_ROOT = resolve(import.meta.dirname, '..', '..');
const FEATURE = join(APP_ROOT, 'src', 'features', 'signal-control');
const FINGERPRINT_CHUNK = 1024 * 1024; // must match src/features/signal-control/lib/fingerprint.ts

function fail(message) {
  console.error(`import-visual: ${message}`);
  process.exit(1);
}

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (!key.startsWith('--')) fail(`unexpected argument ${key}`);
  if (key === '--force-transcode') args.forceTranscode = true;
  else args[key.slice(2)] = process.argv[(i += 1)];
}
const id = args.id;
if (!/^\d{3}$/.test(id ?? '')) fail('--id must be three digits, e.g. 001');
if (!args.source && !args.thumbnail) fail('give --source and/or --thumbnail');
const crossfadeSec = Number(args.crossfade ?? 1.5);
if (!(crossfadeSec >= 0 && crossfadeSec <= 10)) fail('--crossfade must be 0..10 seconds');

const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const probe = (file) => JSON.parse(run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]));

function sha256File(file) {
  return new Promise((ok, bad) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', (d) => hash.update(d)).on('error', bad).on('end', () => ok(hash.digest('hex')));
  });
}

/** SHA-256 over "<size>:" + first MiB + last MiB: lets the browser recognise the exact runtime file without reading 400+ MB into memory. */
function fingerprint(file) {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    const hash = createHash('sha256').update(`${size}:`);
    const take = Math.min(FINGERPRINT_CHUNK, size);
    for (const position of [0, size - take]) {
      const buf = Buffer.alloc(take);
      readSync(fd, buf, 0, take, position);
      hash.update(buf);
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

/** Top-level MP4 box order — fast start means `moov` precedes `mdat`. */
function isFastStart(file) {
  const fd = openSync(file, 'r');
  const size = statSync(file).size;
  try {
    let offset = 0;
    const head = Buffer.alloc(16);
    while (offset < size) {
      readSync(fd, head, 0, 16, offset);
      let box = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (box === 1) box = Number(head.readBigUInt64BE(8));
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (box < 8) break;
      offset += box;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

const streamMd5 = (file) => run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'md5', '-']).trim();

function ssim(a, b) {
  const out = spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-i', b, '-lavfi', '[0][1]ssim', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = /All:([0-9.]+)/.exec(out);
  return m ? Number(m[1]) : null;
}

/** Compares the loop seam (last frame -> first frame) with ordinary adjacent-frame motion elsewhere in the file. */
function analyseLoop(file, durationSec, workDir) {
  mkdirSync(workDir, { recursive: true });
  const grab = (seekArgs, name, frames) => {
    run('ffmpeg', ['-v', 'error', '-y', ...seekArgs, '-i', file, '-frames:v', String(frames), '-vf', 'scale=480:-2', join(workDir, `${name}_%03d.png`)]);
    return (n) => join(workDir, `${name}_${String(n).padStart(3, '0')}.png`);
  };
  const first = grab([], 'first', 1)(1);
  // Decode the last second and keep overwriting one image: what remains is the true final frame.
  const last = join(workDir, 'last.png');
  run('ffmpeg', ['-v', 'error', '-y', '-sseof', '-1', '-i', file, '-vf', 'scale=480:-2', '-update', '1', last]);
  const steps = [];
  for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const f = grab(['-ss', (durationSec * fraction).toFixed(3)], `mid${Math.round(fraction * 100)}`, 2);
    const value = ssim(f(1), f(2));
    if (value !== null) steps.push(value);
  }
  const seam = ssim(last, first);
  const sorted = [...steps].sort((x, y) => x - y);
  const worstTypical = sorted[0] ?? null;
  const discontinuous = seam === null || worstTypical === null || seam < worstTypical * 0.9;
  return { seamSsim: seam, adjacentFrameSsim: steps, discontinuous };
}


mkdirSync(join(FEATURE, 'registry', 'manifests'), { recursive: true });

function insideGitTree(dir) {
  let current = dir;
  while (current !== dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    current = dirname(current);
  }
  return null;
}

const mediaRoot = resolve(args.out ?? process.env.SIGNAL_CONTROL_MEDIA_DIR ?? join(homedir(), 'Movies', 'SignalControl_Media'));
if (args.thumbnail) {
  const thumb = resolve(args.thumbnail);
  if (!existsSync(thumb)) fail(`thumbnail not found: ${basename(thumb)}`);
  if (insideGitTree(mediaRoot)) fail('refusing to write artwork inside a Git working tree');
  mkdirSync(join(mediaRoot, 'artwork'), { recursive: true });
  const crop = Number(args['thumb-crop-bottom'] ?? 0);
  const filters = [...(crop > 0 ? [`crop=iw:ih-${Math.round(crop)}:0:0`] : []), "scale='min(960,iw)':-2"];
  run('ffmpeg', ['-v', 'error', '-y', '-i', thumb, '-vf', filters.join(','), '-q:v', '2', '-map_metadata', '-1', join(mediaRoot, 'artwork', `${id}.jpg`)]);
  console.log(`artwork    -> ${join(mediaRoot, 'artwork', `${id}.jpg`)}`);
}
if (!args.source) process.exit(0);

const source = realpathSync(resolve(args.source));
const outRoot = mediaRoot;
if (outRoot === dirname(source) || outRoot.startsWith(dirname(source) + sep)) fail('refusing to write inside the source asset folder');
const gitRoot = insideGitTree(outRoot);
if (gitRoot) fail('refusing to write runtime video inside a Git working tree');

const sourceStat = statSync(source);
console.log(`source     ${basename(source)}  ${sourceStat.size} bytes — hashing…`);
const sourceSha = await sha256File(source);
const info = probe(source);
const video = info.streams.find((s) => s.codec_type === 'video') ?? fail('no video stream');
const audio = info.streams.find((s) => s.codec_type === 'audio');

const browserSafe = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && Number(video.level) <= 52 && video.width % 2 === 0 && video.height % 2 === 0;
const method = browserSafe && !args.forceTranscode ? 'remux' : 'transcode';

const manifestPath = join(FEATURE, 'registry', 'manifests', `${id}.json`);
const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
const version = previous ? (previous.source.sha256 === sourceSha ? previous.version : previous.version + 1) : 1;
const outDir = join(outRoot, id);
mkdirSync(outDir, { recursive: true });
const fileName = `signal-control-${id}.v${version}.mp4`;
const target = join(outDir, fileName);
const partial = `${target}.partial.mp4`;

// Audio is dropped: program video is always silent, and the DJ application owns the audio output.
const common = ['-v', 'error', '-y', '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-movflags', '+faststart'];
const encode = method === 'remux'
  ? ['-c:v', 'copy']
  : ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-g', '60'];
console.log(`runtime    ${method} -> ${fileName}`);
run('ffmpeg', [...common, ...encode, partial]);
renameSync(partial, target);

const out = probe(target);
const outVideo = out.streams.find((s) => s.codec_type === 'video');
const checks = {
  fastStart: isFastStart(target),
  noAudioTrack: !out.streams.some((s) => s.codec_type === 'audio'),
  yuv420p: outVideo.pix_fmt === 'yuv420p',
  frameCountPreserved: String(outVideo.nb_frames) === String(video.nb_frames),
  resolutionPreserved: outVideo.width === video.width && outVideo.height === video.height,
  videoStreamBitExact: method === 'remux' ? streamMd5(source) === streamMd5(target) : null,
};
for (const [name, ok] of Object.entries(checks)) {
  console.log(`  check ${name}: ${ok === null ? 'n/a (transcode)' : ok ? 'PASS' : 'FAIL'}`);
  if (ok === false) fail(`verification failed: ${name}`);
}

const [num, den] = String(outVideo.r_frame_rate).split('/').map(Number);
const durationSec = Number(Number(outVideo.duration ?? out.format.duration).toFixed(3));
console.log('loop       analysing seam…');
const loop = analyseLoop(target, durationSec, join(outDir, 'loop-analysis'));

const sourceShaAfter = await sha256File(source);
if (sourceShaAfter !== sourceSha) fail('SOURCE FILE CHANGED during import');
console.log('  check sourceUnmodified: PASS');

const manifest = {
  id,
  version,
  fileName,
  mimeType: 'video/mp4',
  bytes: statSync(target).size,
  sha256: await sha256File(target),
  fingerprint: fingerprint(target),
  durationSec,
  width: outVideo.width,
  height: outVideo.height,
  frameRate: Number((num / den).toFixed(3)),
  codec: outVideo.codec_name,
  profile: outVideo.profile,
  level: outVideo.level,
  pixelFormat: outVideo.pix_fmt,
  bitRate: Number(outVideo.bit_rate ?? out.format.bit_rate),
  runtimeMethod: method,
  checks,
  loop: {
    mode: loop.discontinuous ? 'crossfade' : 'native',
    crossfadeSec,
    seamSsim: loop.seamSsim,
    adjacentFrameSsim: loop.adjacentFrameSsim,
  },
  source: {
    fileName: basename(source),
    bytes: sourceStat.size,
    sha256: sourceSha,
    fingerprint: fingerprint(source),
    codec: video.codec_name,
    width: video.width,
    height: video.height,
    durationSec: Number(Number(video.duration ?? info.format.duration).toFixed(3)),
    frames: Number(video.nb_frames),
    audio: audio ? `${audio.codec_name} ${audio.channels}ch ${audio.sample_rate}Hz` : null,
  },
  importedAt: new Date().toISOString(),
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest   -> registry/manifests/${id}.json`);
console.log(`DONE. Runtime file (load it in Signal Control → Library → Import local video): ${target}`);
