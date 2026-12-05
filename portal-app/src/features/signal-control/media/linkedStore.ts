// "Local Performance Mode": the operator links the folder that holds the cinematic masters. Chrome keeps a read-only
// handle to it; videos are then played from the ORIGINAL files, where they are — nothing is copied or uploaded, and
// the browser cannot write to that folder. After a browser restart Chrome may ask to confirm access again.
import { pickerId } from '../lib/accountScope';
import { autoMatch, parseMediaManifest, safeRelativePath, MANIFEST_FILE_NAME, ARTWORK_EXTENSIONS, VIDEO_EXTENSIONS, type FolderFile, type KnownMaster, type MediaManifest } from '../lib/mediaManifest';
import type { Verification } from '../lib/mediaCheck';
import { deleteLink, getLink, putLink } from './localStore';

/** The parts of the File System Access API used here (not yet in TypeScript's DOM library). */
export type PermissionedDirectory = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  values: () => AsyncIterable<FileSystemHandle & { kind: 'file' | 'directory' }>;
};
type Picker = (options: { mode: 'read'; id: string }) => Promise<PermissionedDirectory>;

export type LinkedEntry = {
  path: string; fileName: string; bytes: number; fingerprint: string; durationSec: number; width: number; height: number;
  verification: Verification; notes: string[];
};
type LinkRecord = { key: 'folder'; handle: PermissionedDirectory; name: string; entries: Record<string, LinkedEntry>; manifest: MediaManifest | null; linkedAt: string };

export type FolderState =
  | { kind: 'unsupported' }
  | { kind: 'none' }
  | { kind: 'needs-permission'; name: string }
  | { kind: 'ready'; name: string; matched: number; manifestUsed: boolean }
  | { kind: 'unreadable'; name: string };

export const linkedFoldersSupported = (): boolean => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

const MAX_DEPTH = 4;
const MAX_FILES = 4000;

/** `also` adds file types to the usual video, artwork and manifest ones. */
export async function listFiles(directory: PermissionedDirectory, prefix = '', depth = 0, out: FolderFile[] = [], also?: RegExp): Promise<FolderFile[]> {
  for await (const child of directory.values()) {
    if (out.length >= MAX_FILES || child.name.startsWith('.')) continue;
    if (child.kind === 'directory') {
      if (depth < MAX_DEPTH) await listFiles(child as unknown as PermissionedDirectory, `${prefix}${child.name}/`, depth + 1, out, also);
    } else if (VIDEO_EXTENSIONS.test(child.name) || ARTWORK_EXTENSIONS.test(child.name) || child.name === MANIFEST_FILE_NAME || also?.test(child.name)) {
      const file = await (child as unknown as FileSystemFileHandle).getFile();
      out.push({ path: `${prefix}${child.name}`, size: file.size });
    }
  }
  return out;
}

async function fileAt(directory: FileSystemDirectoryHandle, path: string): Promise<File | null> {
  const parts = safeRelativePath(path);
  if (!parts) return null;
  try {
    let folder = directory;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    return await (await folder.getFileHandle(parts[parts.length - 1])).getFile();
  } catch {
    return null;
  }
}

export type Candidate = { presetId: string; paths: string[] };
export type ScanResult = { videos: Candidate[]; artwork: Record<string, string>; manifest: MediaManifest | null; manifestError: string | null };

export class LinkedFolder {
  private record: LinkRecord | null = null;
  state: FolderState = linkedFoldersSupported() ? { kind: 'none' } : { kind: 'unsupported' };
  private lost = new Set<string>();

  /** Reads the saved link and checks, without prompting, whether Chrome still allows it. */
  async load(): Promise<void> {
    this.record = (await getLink<LinkRecord>('folder').catch(() => undefined)) ?? null;
    this.lost.clear();
    if (!this.record) { this.state = linkedFoldersSupported() ? { kind: 'none' } : { kind: 'unsupported' }; return; }
    const permission = (await this.record.handle.queryPermission?.({ mode: 'read' }).catch(() => 'prompt' as const)) ?? 'granted';
    if (permission !== 'granted') { this.state = { kind: 'needs-permission', name: this.record.name }; return; }
    try {
      for (const [id, entry] of Object.entries(this.record.entries)) {
        const file = await fileAt(this.record.handle, entry.path);
        if (!file || file.size !== entry.bytes) this.lost.add(id);
      }
      await this.record.handle.values()[Symbol.asyncIterator]().next(); // fails if the folder itself is gone
      this.state = { kind: 'ready', name: this.record.name, matched: Object.keys(this.record.entries).length - this.lost.size, manifestUsed: this.record.manifest !== null };
    } catch {
      this.state = { kind: 'unreadable', name: this.record.name };
    }
  }

  /** Must run from a click: this is where Chrome shows its permission prompt. */
  async reconnect(): Promise<boolean> {
    if (!this.record) return false;
    const answer = (await this.record.handle.requestPermission?.({ mode: 'read' })) ?? 'granted';
    await this.load();
    return answer === 'granted';
  }

  /** Must run from a click: opens Chrome's folder chooser (read-only). Returns null if the operator cancels. */
  async choose(): Promise<PermissionedDirectory | null> {
    const picker = (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker;
    if (!picker) return null;
    try { return await picker({ mode: 'read', id: pickerId('media') }); } catch { return null; }
  }

  async scan(handle: PermissionedDirectory, known: readonly KnownMaster[], presetIds: readonly string[], importedManifest: MediaManifest | null): Promise<ScanResult> {
    const files = await listFiles(handle);
    let manifest = importedManifest;
    let manifestError: string | null = null;
    if (!manifest && files.some((f) => f.path === MANIFEST_FILE_NAME)) {
      const file = await fileAt(handle, MANIFEST_FILE_NAME);
      const parsed = parseMediaManifest(file ? await file.text() : '');
      if (parsed.ok) manifest = parsed.manifest; else manifestError = parsed.error;
    }
    const auto = autoMatch(files, known, presetIds);
    const videos: Candidate[] = [];
    const artwork: Record<string, string> = { ...auto.artwork };
    for (const id of presetIds) {
      const named = manifest?.presets[id];
      const paths = named?.video ? [named.video] : auto.videos[id] ?? [];
      if (paths.length) videos.push({ presetId: id, paths });
      if (named?.artwork) artwork[id] = named.artwork;
    }
    return { videos, artwork, manifest, manifestError };
  }

  read(handle: FileSystemDirectoryHandle, path: string): Promise<File | null> {
    return fileAt(handle, path);
  }

  async save(handle: PermissionedDirectory, entries: Record<string, LinkedEntry>, manifest: MediaManifest | null): Promise<void> {
    await putLink({ key: 'folder', handle, name: handle.name, entries, manifest, linkedAt: new Date().toISOString() });
    await this.load();
  }

  async unlink(): Promise<void> {
    await deleteLink('folder').catch(() => undefined);
    await this.load();
  }

  entry(presetId: string): LinkedEntry | null {
    return this.state.kind === 'ready' && !this.lost.has(presetId) ? this.record?.entries[presetId] ?? null : null;
  }

  /** Linked, but not usable right now. */
  problem(presetId: string): 'needs-permission' | 'link-lost' | null {
    if (!this.record?.entries[presetId]) return null;
    if (this.state.kind === 'needs-permission') return 'needs-permission';
    return this.state.kind === 'unreadable' || this.lost.has(presetId) ? 'link-lost' : null;
  }

  manifestEntry(presetId: string) {
    return this.record?.manifest?.presets[presetId] ?? null;
  }

  /** The linked folder itself, or null when it cannot be read right now. */
  async directory(): Promise<PermissionedDirectory | null> {
    return this.state.kind === 'ready' && this.record ? this.record.handle : null;
  }

  /** A file at a relative path inside the linked folder, or null. Needs the folder to be readable right now. */
  async fileAtPath(path: string): Promise<File | null> {
    return this.state.kind === 'ready' && this.record ? fileAt(this.record.handle, path) : null;
  }

  async handleAtPath(path: string): Promise<FileSystemFileHandle | null> {
    const parts = safeRelativePath(path);
    if (!parts || this.state.kind !== 'ready' || !this.record) return null;
    try {
      let folder: FileSystemDirectoryHandle = this.record.handle;
      for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
      return await folder.getFileHandle(parts[parts.length - 1]);
    } catch {
      return null;
    }
  }

  /** If a picked file lies inside the linked folder, its path there: one folder permission then covers it. */
  async relativePath(handle: FileSystemHandle): Promise<string | null> {
    if (this.state.kind !== 'ready' || !this.record) return null;
    try {
      const parts = await this.record.handle.resolve(handle);
      const path = parts?.join('/') ?? '';
      return path && safeRelativePath(path) ? path : null;
    } catch {
      return null;
    }
  }

  /** Video files in the linked folder, for adding as variations. */
  async videoFiles(): Promise<FolderFile[]> {
    if (this.state.kind !== 'ready' || !this.record) return [];
    return (await listFiles(this.record.handle)).filter((f) => VIDEO_EXTENSIONS.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The original file on disk, fresh each time so a replaced file is picked up. */
  async file(presetId: string): Promise<File | null> {
    const entry = this.entry(presetId);
    return entry && this.record ? fileAt(this.record.handle, entry.path) : null;
  }
}
