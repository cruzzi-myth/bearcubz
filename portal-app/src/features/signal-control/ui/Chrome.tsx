// Header, bottom utility bar and brand footer.
import { isBlack } from '../lib/syncProtocol';
import { Link, NavLink } from 'react-router-dom';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { Icon, toggleFullscreenOf, useShow } from './shared';
import type { DialogName } from './Dialogs';

export const OUTPUT_URL = `${import.meta.env.BASE_URL}signal-control/output`;

export function Header({ onSettings }: { onSettings: () => void }) {
  const tabs = [['', 'Performance'], ['/library', 'Library'], ['/sets', 'Sets'], ['/engine', 'Engine']] as const;
  return (
    <header className="sc-header">
      <div>
        <h1 className="sc-header__title">BEλR CUBZ // Signal Control V5</h1>
        <p className="sc-header__sub">Live Visual Workstation</p>
      </div>
      <nav className="sc-nav" aria-label="Signal Control">
        {tabs.map(([path, label]) => <NavLink key={label} to={`/signal-control${path}`} end className={({ isActive }) => `sc-nav__tab${isActive ? ' is-active' : ''}`}>{label}</NavLink>)}
        <button type="button" className="sc-nav__tab sc-nav__gear" onClick={onSettings} aria-label="Settings" title="Settings"><Icon name="gear" size={18} /></button>
      </nav>
    </header>
  );
}

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes > 1e11 ? 0 : 1)} GB`;

export function BottomBar({ onDialog }: { onDialog: (name: DialogName) => void }) {
  const { c, s, stageBoxRef } = useShow();
  const { isAdmin } = usePortalAuth();
  const { output, metrics, program, deck } = s;
  const projector = output.state === 'connected'
    ? `Projector linked${output.status ? ` · ${output.status.width}×${output.status.height}${output.status.fullscreen ? ' fullscreen' : ''}${output.status.driftMs !== null ? ` · drift ${output.status.driftMs} ms` : ''}` : ''}`
    : output.state === 'opening' ? 'Projector opening…' : output.state === 'lost' ? 'Projector LOST' : output.state === 'blocked' ? 'Projector blocked (pop-up)' : 'Projector not open';
  const healthy = !deck.error && deck.status !== 'error' && output.state !== 'lost' && !s.otherWorkstation;
  const live = healthy && program.presetId !== null && program.playing && !isBlack(program) && deck.status === 'playing';
  const shown = document.fullscreenElement ? null : stageBoxRef.current;
  const storage = metrics.storage ? `${gigabytes(Math.max(0, metrics.storage.quotaBytes - metrics.storage.usedBytes))} browser storage free` : 'storage n/a';
  return (
    <div className="sc-bottom">
      <div className="sc-panel sc-bottom__tools" role="toolbar" aria-label="Utilities">
        <button type="button" className="sc-tool" onClick={() => c.openOutput(OUTPUT_URL)} data-testid="open-projector"><Icon name="projector" /> Open Projector</button>
        <button type="button" className="sc-tool" onClick={() => toggleFullscreenOf(stageBoxRef.current)}><Icon name="full" /> Fullscreen (Program)</button>
        <button type="button" className="sc-tool" onClick={() => onDialog('multiview')}><Icon name="grid" /> Multiview</button>
        <button type="button" className="sc-tool" onClick={() => onDialog('djay')}><Icon name="link" /> djay Link</button>
        <Link className="sc-tool" to={isAdmin ? '/dashboard' : '/artist'}><Icon name="portal" /> Return to Signal Portal</Link>
      </div>
      <div className="sc-panel sc-system" data-testid="system-status">
        <p className={`sc-system__state ${healthy ? (live ? 'is-live' : 'is-idle') : 'is-fault'}`}><span className="sc-system__dot" />{healthy ? (live ? 'SYSTEM LIVE' : 'SYSTEM READY') : 'CHECK SYSTEM'}</p>
        <p title="UI frames drawn per second and video frames presented per second, measured in this window">
          UI {metrics.uiFps ?? '—'} fps · Video {metrics.videoFps ?? '—'} fps · Dropped {metrics.droppedFrames}/{metrics.totalFrames}
        </p>
        <p title="Resolution of this preview and the decoded video; the projector reports its own">
          {deck.presetId && s.library.availability[deck.presetId]?.kind === 'ready' ? `Video ${(s.library.availability[deck.presetId] as { width: number }).width}×${(s.library.availability[deck.presetId] as { height: number }).height}` : 'No video'}
          {shown ? ` · Preview ${Math.round(shown.clientWidth * window.devicePixelRatio)}×${Math.round(shown.clientHeight * window.devicePixelRatio)}` : ''} · {storage}
        </p>
        <p className={output.state === 'lost' || output.state === 'blocked' ? 'is-fault' : ''} data-testid="projector-status">{projector}</p>
      </div>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="sc-footer">
      <span className="sc-footer__brand">BEλR CUBZ // The Collective</span>
      <span className="sc-footer__line" aria-hidden="true" />
      <svg className="sc-footer__mark" viewBox="0 0 48 42" aria-hidden="true">
        <path d="M24 3 46 39H2Z" fill="none" stroke="#D946EF" strokeWidth="3.5" strokeLinejoin="round" />
        <path d="M24 17 34 33H14Z" fill="rgba(121,40,255,0.35)" stroke="#7928FF" strokeWidth="2" strokeLinejoin="round" />
      </svg>
      <span className="sc-footer__line sc-footer__line--right" aria-hidden="true" />
      <span className="sc-footer__version">Signal Control V5</span>
    </footer>
  );
}
