// The configurable local-media manifest: which file in the operator's linked folder belongs to which preset.
// Pure — unit-tested in tests/security/signalControlEngine.test.mjs.
//
// {
//   "schema": 1,
//   "presets": {
//     "001": { "video": "LIQUID_MOTION/1129.mov", "artwork": "artwork/001.jpg", "loopOverlapSec": 1.5,
//              "transition": { "type": "crossfade", "durationSec": 4 }, "reactive": { "intensity": 0.65 } }
//   }
// }
// Paths are relative to the linked folder only. Nothing outside that folder can be named.

export const MANIFEST_FILE_NAME = 'signal-control.manifest.json';
/** Media the linked folder is scanned for. A GIF counts: it is converted to a playable video when it is added. PNG, JPEG and
 *  WebP do not: in a folder they are preset artwork (below), and can still be added one by one with the file picker. */
export const VIDEO_EXTENSIONS = /\.(mp4|mov|m4v|webm|gif)$/i;
export const ARTWORK_EXTENSIONS = /\.(jpe?g|png|webp)$/i;
/** Everything the file pickers and drag and drop accept as a cinematic file. Pictures are converted to video locally. */
export const PICKER_EXTENSIONS = /\.(mp4|mov|m4v|webm|gif|webp|apng|png|jpe?g)$/i;

export type ManifestEntry = { video?: string; artwork?: string; loopOverlapSec?: number; transition?: unknown; reactive?: unknown };
export type MediaManifest = { schema: 1; presets: Record<string, ManifestEntry> };

/** Splits a relative path into segments, or null when it could escape the linked folder or is not a plain path. */
export function safeRelativePath(path: unknown): string[] | null {
  if (typeof path !== 'string' || !path || path.length > 400) return null;
  if (path.startsWith('/') || path.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(path) || [...path].some((c) => c.charCodeAt(0) < 32)) return null;
  const parts = path.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..') ? parts : null;
}

export function parseMediaManifest(raw: unknown): { ok: true; manifest: MediaManifest } | { ok: false; error: string } {
  let data = raw;
  if (typeof raw === 'string') { try { data = JSON.parse(raw); } catch { return { ok: false, error: 'The manifest is not valid JSON.' }; } }
  const m = data as Partial<MediaManifest> | null;
  if (!m || typeof m !== 'object' || m.schema !== 1 || !m.presets || typeof m.presets !== 'object') return { ok: false, error: 'That is not a Signal Control media manifest (schema 1).' };
  const presets: Record<string, ManifestEntry> = {};
  for (const [id, entry] of Object.entries(m.presets)) {
    if (!/^\d{3}$/.test(id)) return { ok: false, error: `“${id.slice(0, 20)}” is not a preset number.` };
    if (!entry || typeof entry !== 'object') return { ok: false, error: `Preset ${id} has no settings.` };
    for (const key of ['video', 'artwork'] as const) {
      const value = entry[key];
      if (value === undefined || value === null || value === '') continue;
      if (!safeRelativePath(value)) return { ok: false, error: `Preset ${id}: “${key}” must be a path inside the linked folder.` };
      if (!(key === 'video' ? VIDEO_EXTENSIONS : ARTWORK_EXTENSIONS).test(value)) return { ok: false, error: `Preset ${id}: “${key}” has an unsupported file type.` };
    }
    presets[id] = {
      video: entry.video || undefined,
      artwork: entry.artwork || undefined,
      loopOverlapSec: typeof entry.loopOverlapSec === 'number' && entry.loopOverlapSec >= 0 && entry.loopOverlapSec <= 10 ? entry.loopOverlapSec : undefined,
      transition: entry.transition,
      reactive: entry.reactive,
    };
  }
  return { ok: true, manifest: { schema: 1, presets } };
}

/** A fill-in-the-blanks manifest listing every preset. */
export function manifestTemplate(presets: readonly { id: string; name: string }[]): string {
  return `${JSON.stringify({ schema: 1, presets: Object.fromEntries(presets.map((p) => [p.id, { name: p.name, video: '', artwork: '', loopOverlapSec: 1.5 }])) }, null, 2)}\n`;
}

export type FolderFile = { path: string; size: number };
export type KnownMaster = { id: string; sizes: number[] };

/**
 * Without a manifest: a file is offered to a preset when its name starts with the preset number ("002 Submerged.mov"),
 * or when its size equals a known master or runtime copy (the caller then confirms the fingerprint).
 */
export function autoMatch(files: readonly FolderFile[], known: readonly KnownMaster[], presetIds: readonly string[]): { videos: Record<string, string[]>; artwork: Record<string, string> } {
  const videos: Record<string, string[]> = {};
  const artwork: Record<string, string> = {};
  const sorted = [...files].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  for (const file of sorted) {
    const name = file.path.split('/').pop() ?? '';
    const numbered = /^(\d{3})(?=[\s._-])/.exec(name)?.[1];
    if (VIDEO_EXTENSIONS.test(name)) {
      const bySize = known.filter((k) => k.sizes.includes(file.size)).map((k) => k.id);
      for (const id of new Set([...bySize, ...(numbered && presetIds.includes(numbered) ? [numbered] : [])])) (videos[id] ??= []).push(file.path);
    } else if (ARTWORK_EXTENSIONS.test(name) && numbered && presetIds.includes(numbered) && !artwork[numbered]) artwork[numbered] = file.path;
  }
  return { videos, artwork };
}
