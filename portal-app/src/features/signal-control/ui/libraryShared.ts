// Words and pickers shared by the Library tab's parts.
import { pickerId } from '../lib/accountScope';
import type { Availability } from '../media/mediaLibrary';
import type { Variation, VariationState } from '../lib/assetLibrary';
import type { Preset } from '../registry/registry';
import type { Pick } from '../engine/assetManager';
import type { PermissionedDirectory } from '../media/linkedStore';

export const ORIGIN = {
  linked: 'original file in the linked folder', local: 'copy stored in this browser', session: 'chosen file, this session only',
  cloud: 'private cloud', file: 'original file where you picked it',
} as const;

export type Tone = 'ready' | 'warn' | 'error' | 'pending';

export function describe(preset: Preset, availability: Availability | undefined): { tone: Tone; text: string } {
  const named = availability?.label ? `“${availability.label}” · ` : '';
  if (availability?.kind === 'ready') return { tone: 'ready', text: `Video ready · ${named}${availability.verification === 'verified' ? 'verified master' : 'operator-supplied'} · ${ORIGIN[availability.origin]}` };
  switch (availability?.reason) {
    case 'variation-missing': return { tone: 'error', text: `Missing: ${named}the file on air was moved or deleted. Relink it.` };
    case 'variation-changed': return { tone: 'error', text: `Changed: ${named}the file is no longer the one that was added. Relink or replace it.` };
    case 'variation-permission': return { tone: 'warn', text: `${named}remembered: press “Reconnect local media”.` };
    case 'variation-session': return { tone: 'error', text: `Missing: ${named}was chosen for an earlier session only. Relink it.` };
    case 'copy-lost': return { tone: 'error', text: 'Missing: the stored copy is gone or incomplete. Import it again.' };
    case 'needs-permission': return { tone: 'warn', text: 'Linked file remembered: press “Reconnect local media”.' };
    case 'link-lost': return { tone: 'error', text: 'Missing: the linked original was moved, changed or its folder is unavailable.' };
    default: return preset.video ? { tone: 'warn', text: 'Awaiting media: the approved master is on record. Link its folder or choose the file on this machine.' } : { tone: 'pending', text: 'Awaiting media: no video linked on this computer yet.' };
  }
}

export const STATE_TEXT: Record<VariationState, { tone: Tone; text: string }> = {
  ready: { tone: 'ready', text: 'Ready' },
  'needs-permission': { tone: 'warn', text: 'Needs permission' },
  missing: { tone: 'error', text: 'Missing' },
  changed: { tone: 'error', text: 'File changed' },
  'session-ended': { tone: 'error', text: 'Session ended' },
  unchecked: { tone: 'pending', text: 'Not checked' },
};

export const SOURCE_TEXT: Record<Variation['source']['kind'], string> = {
  file: 'original file, where you picked it', folder: 'linked folder', copy: 'copy in this browser', session: 'this session only', cloud: 'private cloud',
};

export const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

/** Video, and pictures (GIF, WebP, PNG, JPEG), which are converted to video on this machine when they are added. */
export const VIDEO_ACCEPT = 'video/mp4,video/webm,video/quicktime,image/gif,image/webp,image/png,image/jpeg,.mp4,.m4v,.mov,.webm,.gif,.webp,.apng,.png,.jpg,.jpeg';
export const MEDIA_PICKER_TYPES = [
  { description: 'Video (MP4, MOV, WebM)', accept: { 'video/mp4': ['.mp4', '.m4v'], 'video/quicktime': ['.mov'], 'video/webm': ['.webm'] } },
  { description: 'Pictures (GIF, WebP, PNG, JPEG), converted to video here', accept: { 'image/gif': ['.gif'], 'image/webp': ['.webp'], 'image/png': ['.png', '.apng'], 'image/jpeg': ['.jpg', '.jpeg'] } },
];

type OpenPicker = (options: unknown) => Promise<FileSystemFileHandle[]>;

/** Chrome can remember a read-only reference to a picked file, so nothing has to be copied. */
export const canReferenceFiles = (): boolean => typeof window !== 'undefined' && 'showOpenFilePicker' in window;

/** Must run from a click. Returns [] if the operator cancels. */
export async function pickVideos(multiple: boolean): Promise<Pick[]> {
  const picker = (window as unknown as { showOpenFilePicker?: OpenPicker }).showOpenFilePicker;
  if (!picker) return [];
  let handles: FileSystemFileHandle[];
  try {
    handles = await picker({ multiple, id: pickerId('video'), types: MEDIA_PICKER_TYPES });
  } catch {
    return [];
  }
  return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
}

export async function pickSearchFolder(): Promise<PermissionedDirectory | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (options: unknown) => Promise<PermissionedDirectory> }).showDirectoryPicker;
  if (!picker) return null;
  try { return await picker({ mode: 'read', id: pickerId('media') }); } catch { return null; }
}
