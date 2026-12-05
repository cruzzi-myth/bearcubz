import { Link } from 'react-router-dom';
import { useSignalControlAccess } from './useSignalControlAccess';

/**
 * Signal Control in the portal's shared top navigation (Dashboard, Artist Portal and the chambers). It uses the same
 * session as the rest of the portal, and renders nothing for anyone the server has not authorized.
 */
export function SignalControlNavLink() {
  const { state } = useSignalControlAccess();
  if (state !== 'allowed') return null;
  return <Link to="/signal-control" className="sp-chamber-nav__link sp-chamber-nav__link--destination" data-testid="signal-control-nav">Signal Control</Link>;
}
