// "What comes next, and is it ready?" Shown only when something is next, so the approved layout is otherwise unchanged.
// It sits on the workstation only: the projector never draws it.
import type { UpNext } from '../engine/showController';
import type { CueState } from '../lib/standby';
import { formatClock } from '../lib/sequence';
import { Icon, pad2, useShow, useShowSelector } from './shared';

export const CUE_TEXT: Record<CueState, string> = { ready: 'Ready', preparing: 'Preparing', waiting: 'Waiting', off: 'Loads when taken', unavailable: 'Not available', none: 'Preparing' };

export const cueSummary = (up: UpNext): string =>
  `Next: ${CUE_TEXT[up.state]}${up.detail ? `. ${up.detail}` : ''}${up.projector ? ` (Preview ${CUE_TEXT[up.preview].toLowerCase()}, projector ${CUE_TEXT[up.projector].toLowerCase()}.)` : ''}`;

/** The state of this preset as the next cue, or null if it is not next. */
export const useNextState = (presetId: string): CueState | null => useShowSelector((s) => (s.upNext?.target.presetId === presetId ? s.upNext.state : null));

export function NextCueChip() {
  const { c, s } = useShow();
  const up = s.upNext;
  if (!up) return null;
  const preset = c.preset(up.target.presetId);
  const inSec = up.target.source === 'set' && s.sequence && c.nextDueSec() !== null ? c.nextDueSec() : null;
  return (
    <div className="sc-next" data-testid="next-cue" data-state={up.state} data-source={up.target.source} data-preset={up.target.presetId} data-preview={up.preview} data-projector={up.projector ?? ''} title={cueSummary(up)}>
      <span className="sc-next__label">Next</span>
      <span className="sc-next__name">{pad2(up.target.presetId)} {preset?.shortName ?? ''}</span>
      <span className="sc-next__state" role="status">{CUE_TEXT[up.state]}</span>
      {inSec !== null && <span className="sc-next__time">in {formatClock(inSec)}</span>}
      <button type="button" className="sc-btn sc-btn--small" onClick={() => c.takeNext()} disabled={up.state === 'unavailable'} title="Put it on air now (N)" data-testid="next-take">Take</button>
      {up.target.source === 'operator' && <button type="button" className="sc-next__clear" onClick={() => c.cueNext(null)} aria-label="Clear the cued preset" data-testid="next-clear"><Icon name="close" size={11} /></button>}
    </div>
  );
}
