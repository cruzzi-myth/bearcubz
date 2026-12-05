// A small WebM (Matroska) writer for video the browser has already encoded. Pure; unit-tested in
// tests/security/signalControlAnimation.test.mjs, and its output is played by real Chrome in the browser tests.
//
// It keeps each frame's own time and length, so a GIF's variable frame delays survive exactly. A frame may carry a
// second, "alpha" picture (VP8/VP9 keep transparency that way), written as the Matroska block addition that Chrome reads.
// Seek points (cues) come BEFORE the clusters, so that the file can be seeked as soon as it is opened.

export type WebmFrame = {
  /** When the frame appears, in milliseconds from the start. */
  timeMs: number;
  /** How long it stays, in milliseconds. */
  durationMs: number;
  key: boolean;
  data: Uint8Array;
  /** The alpha picture of this frame, already encoded the same way, if the video has transparency. */
  alpha?: Uint8Array;
};
export type WebmVideo = { codec: 'V_VP9' | 'V_VP8'; width: number; height: number; alpha: boolean };

const ID = {
  EBML: 0x1a45dfa3, EBMLVersion: 0x4286, EBMLReadVersion: 0x42f7, EBMLMaxIDLength: 0x42f2, EBMLMaxSizeLength: 0x42f3, DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
  Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Duration: 0x4489, MuxingApp: 0x4d80, WritingApp: 0x5741,
  Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackUID: 0x73c5, TrackType: 0x83, FlagLacing: 0x9c, CodecID: 0x86, Video: 0xe0, PixelWidth: 0xb0, PixelHeight: 0xba, AlphaMode: 0x53c0,
  Cluster: 0x1f43b675, Timecode: 0xe7, BlockGroup: 0xa0, Block: 0xa1, BlockDuration: 0x9b, ReferenceBlock: 0xfb, BlockAdditions: 0x75a1, BlockMore: 0xa6, BlockAddID: 0xee, BlockAdditional: 0xa5,
  Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueTrack: 0xf7, CueClusterPosition: 0xf1,
} as const;

/** A cluster holds at most this much time (block timecodes are 16-bit) and at most this many frames. */
export const MAX_CLUSTER_MS = 20_000;
export const MAX_CLUSTER_FRAMES = 300;

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

const idBytes = (id: number): Uint8Array => {
  const bytes: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Uint8Array.from(bytes);
};

/** A size as an EBML variable-length integer, in the fewest bytes (or exactly `width` when given). */
export function sizeBytes(size: number, width?: number): Uint8Array {
  let n = width ?? 1;
  while (!width && size >= 2 ** (7 * n) - 1) n += 1;
  if (n > 8) throw new Error('element too large');
  const out = new Uint8Array(n);
  let v = size;
  for (let i = n - 1; i >= 0; i -= 1) { out[i] = v % 256; v = Math.floor(v / 256); }
  out[0] |= 1 << (8 - n);
  return out;
}

const element = (id: number, payload: Uint8Array | Uint8Array[], width?: number): Uint8Array => {
  const body = Array.isArray(payload) ? concat(payload) : payload;
  return concat([idBytes(id), sizeBytes(body.length, width), body]);
};
const uint = (id: number, value: number, width?: number): Uint8Array => {
  let n = width ?? 1;
  while (!width && value >= 2 ** (8 * n)) n += 1;
  const out = new Uint8Array(n);
  let v = value;
  for (let i = n - 1; i >= 0; i -= 1) { out[i] = v % 256; v = Math.floor(v / 256); }
  return element(id, out);
};
const signed = (id: number, value: number): Uint8Array => {
  // Two bytes are always enough for a relative timecode.
  const v = value < 0 ? value + 65536 : value;
  return element(id, Uint8Array.of(Math.floor(v / 256) % 256, v % 256));
};
const float64 = (id: number, value: number): Uint8Array => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return element(id, new Uint8Array(view.buffer));
};
const text = (id: number, value: string): Uint8Array => element(id, new TextEncoder().encode(value));

type Planned = { startMs: number; frames: { frame: WebmFrame; index: number }[] };

/** Splits the frames into clusters that start on a key frame whenever one is near, and never grow past the limits. */
export function planClusters(frames: readonly WebmFrame[]): Planned[] {
  const clusters: Planned[] = [];
  let current: Planned | null = null;
  frames.forEach((frame, index) => {
    const full = current && (frame.timeMs - current.startMs >= MAX_CLUSTER_MS || current.frames.length >= MAX_CLUSTER_FRAMES);
    if (!current || full || (frame.key && current.frames.length > 0 && frame.timeMs - current.startMs > MAX_CLUSTER_MS / 4)) {
      current = { startMs: frame.timeMs, frames: [] };
      clusters.push(current);
    }
    current.frames.push({ frame, index });
  });
  return clusters;
}

function blockGroup(frame: WebmFrame, clusterStartMs: number, previous: WebmFrame | undefined): Uint8Array {
  const relative = Math.round(frame.timeMs - clusterStartMs);
  const header = Uint8Array.of(0x81, Math.floor((relative < 0 ? relative + 65536 : relative) / 256) % 256, (relative < 0 ? relative + 65536 : relative) % 256, 0x00);
  const parts: Uint8Array[] = [element(ID.Block, [header, frame.data]), uint(ID.BlockDuration, Math.max(1, Math.round(frame.durationMs)))];
  if (frame.alpha) parts.push(element(ID.BlockAdditions, element(ID.BlockMore, [uint(ID.BlockAddID, 1), element(ID.BlockAdditional, frame.alpha)])));
  // Without a reference, a block group is taken to be a key frame.
  if (!frame.key && previous) parts.push(signed(ID.ReferenceBlock, Math.round(previous.timeMs - frame.timeMs)));
  return element(ID.BlockGroup, parts);
}

/** The finished file as a list of byte arrays (join them, or hand them to a Blob). */
export function writeWebm(video: WebmVideo, frames: readonly WebmFrame[]): Uint8Array[] {
  if (!frames.length) throw new Error('no frames to write');
  const last = frames[frames.length - 1];
  const durationMs = last.timeMs + last.durationMs;

  const header = element(ID.EBML, [uint(ID.EBMLVersion, 1), uint(ID.EBMLReadVersion, 1), uint(ID.EBMLMaxIDLength, 4), uint(ID.EBMLMaxSizeLength, 8), text(ID.DocType, 'webm'), uint(ID.DocTypeVersion, 4), uint(ID.DocTypeReadVersion, 2)]);
  const info = element(ID.Info, [uint(ID.TimecodeScale, 1_000_000), float64(ID.Duration, durationMs), text(ID.MuxingApp, 'Signal Control'), text(ID.WritingApp, 'Signal Control')]);
  const tracks = element(ID.Tracks, element(ID.TrackEntry, [
    uint(ID.TrackNumber, 1), uint(ID.TrackUID, 1), uint(ID.TrackType, 1), uint(ID.FlagLacing, 0), text(ID.CodecID, video.codec),
    element(ID.Video, [uint(ID.PixelWidth, video.width), uint(ID.PixelHeight, video.height), ...(video.alpha ? [uint(ID.AlphaMode, 1)] : [])]),
  ]));

  const planned = planClusters(frames);
  const clusters = planned.map((c) => element(ID.Cluster, [uint(ID.Timecode, Math.round(c.startMs)), ...c.frames.map(({ frame, index }) => blockGroup(frame, c.startMs, frames[index - 1]))]));

  // One seek point per cluster. Positions are written at a fixed width, so the size of the cues is known before the
  // positions are: the clusters then start at a known place.
  const cuePoint = (timeMs: number, position: number): Uint8Array => element(ID.CuePoint, [uint(ID.CueTime, Math.round(timeMs), 4), element(ID.CueTrackPositions, [uint(ID.CueTrack, 1), uint(ID.CueClusterPosition, position, 4)])]);
  const cuesSize = element(ID.Cues, planned.map((c) => cuePoint(c.startMs, 0))).length;
  let position = info.length + tracks.length + cuesSize;
  const cues = element(ID.Cues, planned.map((c, i) => { const point = cuePoint(c.startMs, position); position += clusters[i].length; return point; }));

  const segmentBody = [info, tracks, cues, ...clusters];
  const size = segmentBody.reduce((n, p) => n + p.length, 0);
  // The segment's size is written at a fixed 8 bytes so that nothing before it depends on the total.
  const segment = concat([idBytes(ID.Segment), sizeBytes(size, 8)]);
  return [header, segment, ...segmentBody];
}

export const webmBlob = (video: WebmVideo, frames: readonly WebmFrame[]): Blob => new Blob(writeWebm(video, frames) as BlobPart[], { type: 'video/webm' });
