import type { OverlayItem } from '../lib/graphics';

/**
 * Lets a control deep inside an overlay's settings open the off-air preview that the Overlays page owns. The page registers
 * `open` while it is on screen; elsewhere (for example My Atmospheres) `open` is null and the button says where to go.
 */
export const previewBus: { open: ((items: OverlayItem[]) => void) | null } = { open: null };
