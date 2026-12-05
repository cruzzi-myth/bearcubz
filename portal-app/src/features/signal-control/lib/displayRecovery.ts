// Which display the projector belongs on, and what to do when displays come and go or the projector window is lost (Stage K), pure. It is handed the list of
// displays the browser reports, the window's rectangle and whether it is open, and the display the operator chose; it returns what changed in words and the
// actions to take. It moves nothing itself. Browser limits it respects: a window can be moved and sized by the page that opened it, but entering fullscreen
// needs a click or key in that window (so recovery puts the window back and asks for one press of F); display names are not unique, so a display is
// recognised by its label and size together and, failing that, by size and position.
export type Screen = { id: string; label: string; left: number; top: number; width: number; height: number; primary: boolean; scale: number };
export type Rect = { left: number; top: number; width: number; height: number };
/** What the operator chose: remembered by label and size, so a display that is unplugged and plugged in again is found again. */
export type Target = { label: string; width: number; height: number; left: number; top: number } | null;
export const targetOf = (s: Screen): NonNullable<Target> => ({ label: s.label, width: s.width, height: s.height, left: s.left, top: s.top });

const area = (r: Rect): number => Math.max(0, r.width) * Math.max(0, r.height);
export function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left); const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}
/** The display the window mostly sits on, or null when it is on none of them (it has been left off screen). */
export function screenOf(win: Rect, screens: readonly Screen[]): Screen | null {
  let best: Screen | null = null; let most = 0;
  for (const s of screens) { const o = overlap(win, s); if (o > most) { most = o; best = s; } }
  return best && most >= area(win) * 0.2 ? best : null;
}
/** The chosen display among those present, by label and size, else by size and position, else by size alone when only one display has that size. */
export function findTarget(target: Target, screens: readonly Screen[]): Screen | null {
  if (!target) return null;
  const sameSize = screens.filter((s) => s.width === target.width && s.height === target.height);
  return sameSize.find((s) => s.label === target.label && target.label !== '') ?? sameSize.find((s) => s.left === target.left && s.top === target.top) ?? (sameSize.length === 1 && sameSize[0].label === target.label ? sameSize[0] : null);
}

export type Action =
  | { kind: 'none' }
  | { kind: 'notify'; level: 'info' | 'warn'; text: string }
  | { kind: 'move-window'; to: Rect; why: string }
  | { kind: 'reopen-window'; at: Rect; why: string }
  | { kind: 'ask-fullscreen'; text: string };
export type RecoveryState = { target: Target; targetPresent: boolean; windowOpen: boolean; windowScreen: string | null; wasFullscreen: boolean };
export const initialRecovery = (target: Target = null): RecoveryState => ({ target, targetPresent: false, windowOpen: false, windowScreen: null, wasFullscreen: false });

/** One look at the situation. The returned state is the one to hold for the next look; the actions are what to do about what changed. */
export function recover(state: RecoveryState, screens: readonly Screen[], win: Rect | null, windowOpen: boolean, fullscreen: boolean): { state: RecoveryState; actions: Action[] } {
  const actions: Action[] = []; const target = findTarget(state.target, screens); const present = target !== null; const here = win && windowOpen ? screenOf(win, screens) : null;
  const next: RecoveryState = { ...state, targetPresent: present, windowOpen, windowScreen: here?.id ?? null, wasFullscreen: windowOpen ? fullscreen : state.wasFullscreen }; // while the window is open it is what it is now; once it is gone, the last known state is kept
  if (!state.target) return { state: next, actions: [{ kind: 'none' }] }; // nothing was chosen: nothing is managed (the old drag-and-press-F way still works)

  if (state.targetPresent && !present) {
    actions.push({ kind: 'notify', level: 'warn', text: `The projector display (${state.target.label || 'the chosen display'}) is not there any more. The show keeps running. When it comes back the projector window will be moved to it.` });
    // The browser has moved the window to a display that still exists, or left it off screen: bring it onto the primary display so it is not lost.
    if (windowOpen && !here) { const p = screens.find((s) => s.primary) ?? screens[0]; if (p) actions.push({ kind: 'move-window', to: { left: p.left + 40, top: p.top + 40, width: Math.min(960, p.width - 80), height: Math.min(540, p.height - 80) }, why: 'the display it was on is gone and the window was off screen' }); }
  } else if (!state.targetPresent && present && target) {
    actions.push({ kind: 'notify', level: 'info', text: `The projector display (${target.label || 'the chosen display'}) is back.` });
    if (windowOpen) { actions.push({ kind: 'move-window', to: { left: target.left, top: target.top, width: target.width, height: target.height }, why: 'the chosen display is back' }); actions.push({ kind: 'ask-fullscreen', text: 'The projector window is back on its display. Press F in it (or double-click) to go fullscreen again: the browser needs that one click.' }); }
    else actions.push({ kind: 'reopen-window', at: { left: target.left, top: target.top, width: target.width, height: target.height }, why: 'the chosen display is back and the projector window is closed' });
  } else if (state.windowOpen && !windowOpen && present && target) {
    actions.push({ kind: 'notify', level: 'warn', text: 'The projector window was closed. Reopening it on the chosen display.' });
    actions.push({ kind: 'reopen-window', at: { left: target.left, top: target.top, width: target.width, height: target.height }, why: 'the projector window was closed while its display is present' });
    if (state.wasFullscreen) actions.push({ kind: 'ask-fullscreen', text: 'Press F in the reopened projector window to go fullscreen again.' });
  } else if (windowOpen && present && target && here && here.id !== target.id && win && state.windowScreen === target.id) {
    // The window used to be on the chosen display and has been dragged (or pushed) elsewhere: say so, do not fight the operator.
    actions.push({ kind: 'notify', level: 'info', text: `The projector window is on ${here.label || 'another display'}, not the chosen one. Move it back, or choose that display.` });
  }
  return { state: next, actions: actions.length ? actions : [{ kind: 'none' }] };
}

/** The rectangle to open or move the projector window to for a display. */
export const windowRectFor = (s: Screen): Rect => ({ left: s.left, top: s.top, width: s.width, height: s.height });
/** A short readable list for the panel. */
export const describeScreens = (screens: readonly Screen[], windowScreenId: string | null): string[] => screens.map((s) => `${s.label || `Display ${s.id}`} · ${s.width}×${s.height}${s.scale > 1 ? ` (×${s.scale})` : ''}${s.primary ? ' · primary' : ''}${s.id === windowScreenId ? ' · projector window is here' : ''}`);
