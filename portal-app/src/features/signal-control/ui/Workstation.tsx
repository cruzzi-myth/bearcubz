// The workstation shell. The program preview and its controls stay mounted on every tab, so editing the library,
// a set or the engine never interrupts the output; only the right-hand area changes.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ShowController } from '../engine/showController';
import { useSignalControlAccess } from '../auth/useSignalControlAccess';
import { ShowContext, toggleFullscreenOf, useShow } from './shared';
import { BottomBar, Footer, Header } from './Chrome';
import { Dialogs, type DialogName } from './Dialogs';
import { ConfirmHost } from './confirm';
import { LibraryRail } from './LibraryRail';
import { ProgramPanel } from './ProgramPanel';
import { Compositor } from './Compositor';
import { SyncEnginePanel } from './SyncEnginePanel';
import { CuePanel } from './CuePanel';
import { PresetGrid } from './PresetGrid';
import { LibraryView } from './LibraryView';
import { SetsView } from './SetsView';
import { EngineView } from './EngineView';
import { slotForKey } from '../lib/visualConfig';
import '../signal-control.css';

const NOTICE_MS = 6000;

function Notices() {
  const { c, s } = useShow();
  const notice = s.notice;
  useEffect(() => {
    if (!notice || notice.kind === 'error') return undefined;
    const timer = window.setTimeout(() => c.dismissNotice(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [c, notice]);
  return (
    <div className="sc-notices" aria-live="polite">
      {s.library.folder.kind === 'needs-permission' && (
        <p className="sc-notice sc-notice--warn" data-testid="reconnect-banner"><span>Chrome needs you to confirm access to your local media folder “{s.library.folder.name}”.</span><button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.reconnectFolder()}>Reconnect local media</button></p>
      )}
      {s.library.folder.kind !== 'needs-permission' && s.library.filesNeedingPermission > 0 && (
        <p className="sc-notice sc-notice--warn" data-testid="reconnect-files-banner"><span>Chrome needs you to confirm access to {s.library.filesNeedingPermission} video file{s.library.filesNeedingPermission === 1 ? '' : 's'} you added.</span><button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.reconnectFolder()}>Reconnect local media</button></p>
      )}
      {s.otherWorkstation && <p className="sc-notice sc-notice--error">Another Signal Control workstation tab is open. Close it: the projector can follow only one.</p>}
      {notice && (
        <p className={`sc-notice sc-notice--${notice.kind}`} data-testid="notice">
          <span>{notice.text}</span>
          <button type="button" onClick={() => c.dismissNotice()} aria-label="Dismiss">×</button>
        </p>
      )}
    </div>
  );
}

function Shell() {
  const { c, stageBoxRef } = useShow();
  const { pathname } = useLocation();
  const [dialog, setDialog] = useState<DialogName>(null);
  const view = pathname.replace(/\/$/, '').split('/signal-control')[1]?.slice(1) || 'performance';
  const access = useSignalControlAccess();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.repeat) return;
      // Alt+1 … Alt+9, Alt+0: fire the slot of the performance bank chosen in Engine → Looks (not while typing).
      if (event.altKey) {
        const slot = slotForKey(event.code);
        if (slot !== null && !target.closest('textarea, select, [contenteditable="true"], input:not([type="range"], [type="checkbox"], [type="radio"], [type="color"], [type="button"], [type="file"])') && c.fireBankSlot(slot)) event.preventDefault();
        return;
      }
      const key = event.key.toLowerCase();
      // Blackout, FX bypass and overlay bypass must answer even while a slider or switch still has focus, and while a
      // dialog such as the video preview or the off-air editor is open; only typing keeps them.
      const typing = Boolean(target.closest('textarea, select, [contenteditable="true"], input:not([type="range"], [type="checkbox"], [type="radio"], [type="color"], [type="button"], [type="file"])'));
      if (!typing && (key === 'b' || key === 'x' || key === 'o')) {
        if (key === 'b') c.setBlackout(!c.getSnapshot().program.blackout);
        else if (key === 'x') c.setFxBypass(!c.getSnapshot().program.fxBypass);
        else c.toggleOverlayBypass();
        event.preventDefault();
        return;
      }
      if (target.closest('input, select, textarea, dialog')) return;
      if (target.closest('button, a') && (event.key === ' ' || event.key === 'Enter')) return;
      else if (event.key === ' ') c.togglePlay();
      else if (event.key === 'ArrowLeft') c.step(-1);
      else if (event.key === 'ArrowRight') c.step(1);
      else if (key === 't') c.tap();
      else if (key === 'n') c.takeNext();
      else if (/^[1-8]$/.test(event.key)) { if (!c.quickKey(Number(event.key))) return; }
      else if (key === 'f') toggleFullscreenOf(stageBoxRef.current);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [c, stageBoxRef]);

  return (
    <div className={`sc-app sc-app--${view}`} data-testid="signal-control" data-view={view}>
      <div className="sc-main">
        <div className="sc-work">
          <Header onSettings={() => setDialog('settings')} />
          <div className="sc-work__body">
            <LibraryRail />
            <ProgramPanel />
            <div className="sc-lower">
              <Compositor />
              <CuePanel />
              <SyncEnginePanel />
            </div>
          </div>
          <BottomBar onDialog={setDialog} />
        </div>
        <div className="sc-side">
          {view === 'library' ? <LibraryView /> : view === 'sets' ? <SetsView /> : view === 'engine' ? <EngineView /> : <PresetGrid />}
        </div>
      </div>
      <Footer />
      <Notices />
      {access.stale && <p className="sc-offline" role="status">Offline — running on the access verified earlier.</p>}
      <Dialogs open={dialog} onClose={() => setDialog(null)} />
      <ConfirmHost />
    </div>
  );
}

export function Workstation() {
  const [controller, setController] = useState<ShowController | null>(null);
  const stageBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const instance = new ShowController();
    setController(instance);
    void instance.start();
    const title = document.title;
    document.title = 'Signal Control — BEλR CUBZ';
    return () => { instance.dispose(); setController(null); document.title = title; };
  }, []);

  const value = useMemo(() => (controller ? { controller, stageBoxRef } : null), [controller]);
  if (!value) return <div className="sc-app" />;
  return (
    <ShowContext.Provider value={value}>
      <Shell />
    </ShowContext.Provider>
  );
}
