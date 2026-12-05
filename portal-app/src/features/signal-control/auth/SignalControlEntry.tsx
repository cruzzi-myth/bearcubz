import { Link } from 'react-router-dom';
import { useSignalControlAccess } from './useSignalControlAccess';
import './signal-control-entry.css';

/** The workspace card on the portal dashboard. Renders nothing at all for anyone the server has not authorized. */
export function SignalControlEntry() {
  const { state } = useSignalControlAccess();
  if (state !== 'allowed') return null;
  return (
    <section className="sp-dash__section" aria-labelledby="signal-control-h">
      <div className="sc-entry" data-testid="signal-control-entry">
        <div className="sc-entry__text">
          <h2 id="signal-control-h" className="sc-entry__title">SIGNAL CONTROL V5</h2>
          <p className="sc-entry__subtitle">LIVE VISUAL PERFORMANCE WORKSTATION</p>
          <p className="sc-entry__description">Control cinematic environments, audio-reactive visuals, live projection and performance sequences through the BEλR CUBZ Signal Engine.</p>
        </div>
        <Link to="/signal-control" className="sc-entry__launch">LAUNCH SIGNAL CONTROL</Link>
      </div>
    </section>
  );
}
