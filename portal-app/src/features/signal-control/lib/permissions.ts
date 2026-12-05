// Permission levels as the Command Center shows and edits them. Pure, so it is unit-tested. The database decides:
// these rules only keep the screen from offering what the server would refuse.

export type PermissionLevel = 'owner' | 'operator' | 'artist' | 'restricted';

export const LEVEL_LABELS: Record<PermissionLevel, string> = {
  owner: 'Owner / administrator',
  operator: 'Authorized visual operator',
  artist: 'Authorized artist',
  restricted: 'Restricted (no access)',
};

export type PermissionRow = { userId: string; email: string; name: string; level: PermissionLevel; isArtist: boolean; suspended: boolean; sharedFiles: number };

const isLevel = (v: unknown): v is PermissionLevel => v === 'owner' || v === 'operator' || v === 'artist' || v === 'restricted';

/** Reads the server's answer. A row that cannot be understood is shown as restricted, never as more. */
export function parsePermissionRows(data: unknown): PermissionRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const r = raw as Record<string, unknown>;
    if (typeof r?.user_id !== 'string') return [];
    const email = typeof r.email === 'string' ? r.email : '';
    const level = isLevel(r.level) ? r.level : 'restricted';
    return [{ userId: r.user_id, email, name: typeof r.display_name === 'string' && r.display_name ? r.display_name : email, level, isArtist: r.is_artist === true, suspended: r.suspended === true, sharedFiles: Math.max(0, Number(r.shared_files) || 0) }];
  });
}

/** The levels that can be chosen for a person. An owner's level is fixed; "artist" needs an active collaboration. */
export function choosableLevels(row: Pick<PermissionRow, 'level' | 'isArtist'>): PermissionLevel[] {
  if (row.level === 'owner') return [];
  return row.isArtist || row.level === 'artist' ? ['restricted', 'artist', 'operator'] : ['restricted', 'operator'];
}

export function permissionError(message: string): string {
  if (/NOT_ADMIN/.test(message)) return 'Only a portal administrator can change Signal Control permissions.';
  if (/NOT_AN_ARTIST/.test(message)) return 'That person has no active collaboration, so they cannot be an authorized artist.';
  if (/OWNER_IS_FIXED/.test(message)) return 'An administrator always has full access. It cannot be changed here.';
  if (/NO_SUCH_ACCOUNT/.test(message)) return 'That account no longer exists.';
  if (/NO_ACCESS/.test(message)) return 'Give that person Signal Control access before sharing a file with them.';
  if (/NO_SUCH_FILE/.test(message)) return 'That file is no longer in the private cloud library.';
  return 'The change was not saved. Check your connection and try again.';
}

export type SharedMedia = { objectId: string; path: string; bytes: number; ownerEmail: string | null; sharedWith: string[] };

export function parseSharedMedia(data: unknown): SharedMedia[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const r = raw as Record<string, unknown>;
    if (typeof r?.object_id !== 'string' || typeof r.path !== 'string') return [];
    return [{ objectId: r.object_id, path: r.path, bytes: Math.max(0, Number(r.bytes) || 0), ownerEmail: typeof r.owner_email === 'string' && r.owner_email ? r.owner_email : null, sharedWith: Array.isArray(r.shared_with) ? r.shared_with.filter((v): v is string => typeof v === 'string') : [] }];
  });
}

/** A path as a person reads it: the owner's id is shown as the library's owner instead. */
export const readablePath = (path: string) => path.replace(/^u\/[^/]+\//, '');

/** Who a file can be shared with: people who have access now, and do not have this file already. */
export const shareTargets = (rows: PermissionRow[], file: Pick<SharedMedia, 'sharedWith'>) =>
  rows.filter((r) => (r.level === 'operator' || r.level === 'artist') && !r.suspended && !file.sharedWith.includes(r.userId));

/** True when the permission functions are not installed in this database. */
export const permissionsMissing = (error: { code?: string; message?: string }) =>
  error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? '');
