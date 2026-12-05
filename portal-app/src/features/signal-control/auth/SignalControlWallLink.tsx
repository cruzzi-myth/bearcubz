import { Link } from 'react-router-dom';
import { useSignalControlAccess } from './useSignalControlAccess';

/**
 * The way into Signal Control from a portal wall: an operator with no artist workspace would otherwise have none.
 * Renders nothing unless the server allows this account.
 */
export function SignalControlWallLink() {
  const { state } = useSignalControlAccess();
  if (state !== 'allowed') return null;
  return <Link to="/signal-control" className="sp-wall__button" data-testid="signal-control-wall-link">Open Signal Control V5</Link>;
}
