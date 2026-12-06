import type { LinkView } from '../engine/showController';

/** What the Sync Engine says about the local Link helper (the same wording on bearcubz.com and on the local rehearsal copy). */
export function linkLauncherText(launcher: LinkView['launcher']): string {
  switch (launcher) {
    case 'running': return 'The Link helper is running on this Mac (started by the Signal Control launcher or the Signal Control Link app) and connects by itself.';
    case 'starting': return 'The Link helper is starting…';
    case 'requested': return 'Starting the Link helper… If Chrome asks to open Signal Control Link, choose Open. Signal Control connects by itself.';
    case 'missing': return 'The Link helper did not answer. If Signal Control Link is not installed on this Mac yet, see ABLETON LINK // TEMPO SYNCHRONIZATION in the djay Link window; otherwise open Signal Control Link from Spotlight. Signal Control then connects by itself.';
    case 'not-installed': return 'The Link helper is not installed in the Signal Control folder on this Mac.';
    case 'absent': return 'The Link helper is not running on this Mac. Press Start Link Helper; Signal Control connects by itself when it is running. To stop it later, open the Signal Control Link app and choose Stop Link.';
    default: return 'Looking for the Link helper…';
  }
}

/** Short form for the djay Link dialog. */
export function linkHelperShort(launcher: LinkView['launcher']): string {
  switch (launcher) {
    case 'running': return 'running on this Mac';
    case 'starting': return 'starting…';
    case 'requested': return 'starting (Signal Control Link)…';
    case 'missing': return 'did not answer: open or install Signal Control Link';
    case 'not-installed': return 'not installed on this Mac';
    case 'absent': return 'not running on this Mac';
    default: return 'checking…';
  }
}

/** Start Link Helper is offered whenever Signal Control is not connected to a helper. Pressing it when a helper is already running starts
 *  nothing new (the companion app sees it) and simply connects. */
export function canStartHelper(k: Pick<LinkView, 'state' | 'launcher'>): boolean {
  return k.state !== 'connected' && k.state !== 'connecting';
}
