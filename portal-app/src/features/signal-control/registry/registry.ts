// Joins the catalogue with whatever the import tool has recorded (one manifest per preset id). No artwork or video is
// bundled: this repository and the website are public, so both are loaded from the operator's Mac.
// A manifest says "a master was imported and verified"; it does NOT make a preset video-ready. That happens only at
// runtime, once the actual media is found on this machine or in private storage (see media/mediaLibrary.ts).
import { CATALOG, type CatalogEntry, type Energy } from './catalog.ts';

export type VideoManifest = {
  id: string;
  version: number;
  fileName: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  fingerprint: string;
  durationSec: number;
  width: number;
  height: number;
  frameRate: number;
  codec: string;
  profile: string;
  pixelFormat: string;
  bitRate: number;
  /** 'original': the approved master plays as it is. */
  runtimeMethod: 'remux' | 'transcode' | 'original';
  loop: { mode: 'crossfade' | 'native'; crossfadeSec: number; seamSsim: number | null };
  /** The untouched master this record was made from. */
  source?: { fileName: string; bytes: number; fingerprint: string };
};

export type Preset = {
  id: string;
  name: string;
  shortName: string;
  mood: string;
  energy: Energy;
  palette: string[];
  thumbnail: string | null;
  /** The imported master's record, or null while the animation has not been produced yet. */
  video: VideoManifest | null;
  durationSec: number | null;
  resolution: { width: number; height: number } | null;
  frameRate: number | null;
  loop: { mode: 'crossfade' | 'native'; overlapSec: number };
  transition: { type: 'crossfade'; durationSec: number };
  /** Starting values for the audio-reactive engine when this preset is live; null = keep the operator's settings. */
  reactive: { intensity?: number; style?: 'spectrum' | 'waveform' | 'ring' } | null;
  assetVersion: number;
  custom: boolean;
  /** The operator's own grouping; '' = none. */
  category: string;
  /** The name of variation 001 where the approved master has one. */
  masterLabel: string | null;
};

const manifests = import.meta.glob<VideoManifest>('./manifests/*.json', { eager: true, import: 'default' });
const byId = <T>(files: Record<string, T>): Map<string, T> => new Map(Object.entries(files).map(([path, value]) => [/(\d{3})\.\w+$/.exec(path)?.[1] ?? path, value]));
const manifestById = byId(manifests);

export function buildPreset(entry: CatalogEntry, custom = false): Preset {
  const video = manifestById.get(entry.id) ?? null;
  return {
    id: entry.id,
    name: entry.name,
    shortName: entry.shortName ?? entry.name,
    mood: entry.mood,
    energy: entry.energy,
    palette: entry.palette,
    thumbnail: null,
    video,
    durationSec: video?.durationSec ?? null,
    resolution: video ? { width: video.width, height: video.height } : null,
    frameRate: video?.frameRate ?? null,
    loop: { mode: video?.loop.mode ?? 'crossfade', overlapSec: video?.loop.crossfadeSec ?? 1.5 },
    transition: { type: 'crossfade', durationSec: 4 },
    reactive: null,
    assetVersion: video?.version ?? 0,
    custom,
    category: '',
    masterLabel: entry.masterLabel ?? null,
  };
}

export const OFFICIAL_PRESETS: readonly Preset[] = CATALOG.map((entry) => buildPreset(entry));

/** Operator-added presets are numbered after the official ones and live only on this machine. */
export function customPreset(id: string, name: string): Preset {
  return buildPreset({ id, name: name.slice(0, 40) || `Custom ${id}`, mood: 'Added on this machine', energy: 'unclassified', palette: ['#0B0D19', '#00BFFF', '#D946EF'] }, true);
}

/** What the library may change about a preset. The official numbers, order and loop records stay as they are. */
export type PresetOverride = { presetId: string; custom: boolean; name?: string; mood?: string; palette?: string[]; category?: string; order?: number };

/** The official presets (renamed where the operator chose to), then the operator's own: in their chosen order, else by number. */
export function presetList(entries: readonly PresetOverride[], previous: readonly Preset[] = []): Preset[] {
  const before = new Map(previous.map((p) => [p.id, p]));
  /** An unchanged preset keeps its object, so the interface does not redraw it. */
  const keep = (next: Preset): Preset => {
    const old = before.get(next.id);
    return old && old.name === next.name && old.mood === next.mood && old.custom === next.custom && old.category === next.category && old.palette.join() === next.palette.join() ? old : next;
  };
  const byNumber = new Map(entries.map((e) => [e.presetId, e]));
  const official = OFFICIAL_PRESETS.map((preset) => {
    const own = byNumber.get(preset.id);
    if (!own?.name && !own?.category) return preset;
    return { ...preset, ...(own.name ? { name: own.name, shortName: own.name } : {}), category: own.category ?? '' };
  });
  const place = (e: PresetOverride) => e.order ?? Number(e.presetId);
  const added = entries.filter((e) => e.custom && Number(e.presetId) > CATALOG.length).sort((a, b) => place(a) - place(b) || a.presetId.localeCompare(b.presetId)).map((e) => {
    const preset = customPreset(e.presetId, e.name ?? '');
    return { ...preset, mood: e.mood ?? preset.mood, palette: e.palette ?? preset.palette, category: e.category ?? '' };
  });
  return [...official, ...added].map(keep);
}

export const officialName = (presetId: string): string | null => CATALOG.find((e) => e.id === presetId)?.name ?? null;
