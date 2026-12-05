import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { useSignOut } from '../../auth/useSignOut';
import { AuthWallPanel } from '../../auth/AuthWallPanel';
import { AuthWallLoading } from '../../auth/RequirePortalAuth';
import { rememberReturnTo } from '../../auth/authLinkErrors';
import { useSignalControlAccess } from './useSignalControlAccess';

/**
 * Gate for every Signal Control route. Deliberately independent of collaboration membership: being an artist grants
 * nothing here, and being a performance operator grants nothing in any artist workspace.
 * `surface="projector"` keeps every message tiny and on black, so a projector never shows portal UI.
 */
export function RequireSignalControl({ children, surface = 'workstation' }: { children: ReactNode; surface?: 'workstation' | 'projector' }) {
  const { status, hadSession } = usePortalAuth();
  const access = useSignalControlAccess();
  const signOut = useSignOut();
  const location = useLocation();
  const quiet = (text: string, testId: string) => <div className="sc-output sc-output--message" data-testid={testId}><p>{text}</p></div>;

  if (status === 'signed-out') {
    if (!hadSession) rememberReturnTo(location.pathname);
    if (surface === 'projector') return quiet('Signal Control: sign in on the workstation, then reopen the projector.', 'sc-wall-signed-out');
    return <Navigate to="/" replace />;
  }
  if (status === 'loading' || access.state === 'checking') {
    return surface === 'projector' ? quiet('', 'sc-wall-checking') : <AuthWallLoading signedIn={status === 'signed-in'} retry={access.retry} />;
  }
  if (access.state === 'allowed') return <>{children}</>;
  if (surface === 'projector') return quiet('Signal Control access could not be verified.', `sc-wall-${access.state}`);

  const back = <Link to="/dashboard" className="sp-wall__button">Return to Signal Portal</Link>;
  const leave = <button type="button" className="sp-wall__button sp-wall__button--quiet" onClick={() => void signOut()}>Sign out</button>;
  if (access.state === 'denied') {
    return (
      <AuthWallPanel tone="blocked" testId="sc-wall-denied" title="Signal Control is restricted" actions={<>{back}{leave}</>}>
        This workstation is limited to the owner and authorized performance operators. Your artist workspace is not affected.
      </AuthWallPanel>
    );
  }
  if (access.state === 'unavailable') {
    return (
      <AuthWallPanel tone="error" testId="sc-wall-unavailable" title="Signal Control isn’t set up here yet" actions={<>{back}{leave}</>}>
        The Signal Control database authorization has not been installed in this environment, so access stays closed for everyone.
      </AuthWallPanel>
    );
  }
  return (
    <AuthWallPanel tone="error" testId="sc-wall-error" title="Couldn’t verify your access" actions={<><button type="button" className="sp-wall__button" onClick={access.retry}>Try again</button>{leave}</>}>
      This looks like a temporary connection problem. Nothing was opened.
    </AuthWallPanel>
  );
}
