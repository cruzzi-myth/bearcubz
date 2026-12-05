// Each account gets its own videos, overlays, effects, sets and settings in this browser. Pure, so it is unit-tested.
//
// Every storage name carries the account's id. No account ever uses a name without one, so there is no shared or
// "first user" store for another account to inherit.
//
// This SEPARATES accounts; it does not secure them from each other. Browser storage can be read by whoever controls
// the browser profile. People who must not see each other's files need separate computer or Chrome profiles.
// Cloud media is different: the database enforces who may read it.

let bound: string | null = null;

/**
 * Must run before any Signal Control storage is opened. Returns false when this page already belongs to another
 * account: the caller then reloads, so nothing still running for that account can write into this one.
 */
export function bindStorageAccount(userId: string): boolean {
  if (!/^[0-9a-z-]{1,64}$/i.test(userId)) return false;
  if (bound !== null) return bound === userId;
  bound = userId;
  return true;
}

function account(): string {
  if (bound === null) throw new Error('Signal Control storage was used before an account was set.');
  return bound;
}

/** The name to use for a database, folder, settings key or window channel. Refuses to guess when no account is bound. */
export function scopedName(name: string): string {
  return `${name}~${account()}`;
}

/** Chrome remembers each file chooser's last folder by this id, so it is per account too (32 characters at most). */
export function pickerId(kind: 'video' | 'media'): string {
  return `sc-${kind}-${account().replace(/-/g, '').slice(0, 20)}`;
}
