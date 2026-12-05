// The private cloud library's layout and which catalogue row a preset plays. Pure, so it is unit-tested. The database
// decides what a person may read; nothing here can widen that.

/** u/<owner id>/presets/NNN/file, or the older presets/NNN/file layout that belongs to the administrators. */
export const CLOUD_PATH = /^(u\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)?presets\/\d{3}\/[A-Za-z0-9._-]+$/;

export const ownFolder = (userId: string, presetId: string) => `u/${userId}/presets/${presetId}`;

/** True for a file in the preset folder of any library. */
export const inPresetFolder = (path: string, presetId: string) => CLOUD_PATH.test(path) && path.split('/').slice(-3, -1).join('/') === `presets/${presetId}`;

export const presetOfPath = (path: string) => (CLOUD_PATH.test(path) ? path.split('/').slice(-2)[0] : null);

type Row = { preset_id: string; owner_id: string; video_path: string | null; thumbnail_path: string | null };

/**
 * One catalogue row per preset. A person's own row always wins. Otherwise a row shared with them is used. An
 * administrator can see every library, so for them another person's folder never becomes their preset: only the
 * administrators' older layout fills a gap.
 */
export function pickCloudRows<T extends Row>(rows: T[], userId: string, isAdmin: boolean): T[] {
  const chosen = new Map<string, T>();
  const usable = (row: T) => row.owner_id === userId || !isAdmin || [row.video_path, row.thumbnail_path].every((p) => p === null || p.startsWith('presets/'));
  for (const row of [...rows].sort((a, b) => a.owner_id.localeCompare(b.owner_id))) {
    if (!usable(row)) continue;
    const held = chosen.get(row.preset_id);
    if (!held || (row.owner_id === userId && held.owner_id !== userId)) chosen.set(row.preset_id, row);
  }
  return [...chosen.values()];
}
