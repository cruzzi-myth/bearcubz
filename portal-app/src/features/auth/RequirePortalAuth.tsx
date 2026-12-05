import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { usePortalAuth } from './PortalAuthContext';
import { useSignOut } from './useSignOut';
import { AuthWallPanel } from './AuthWallPanel';
import { rememberReturnTo } from './authLinkErrors';
import { SignalControlWallLink } from '../signal-control/auth/SignalControlWallLink';

const STALL_AFTER_MS = 15_000;

/** True once `active` has been continuously true for `ms`: lets a loading screen turn into a recoverable error. */
export function useStalled(active: boolean, ms = STALL_AFTER_MS): boolean {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    setStalled(false);
    if (!active) return undefined;
    const t = window.setTimeout(() => setStalled(true), ms);
    return () => window.clearTimeout(t);
  }, [active, ms]);
  return stalled;
}

/** Shared by the artist and administrator guards: a loading state that can never spin forever. */
export function AuthWallLoading({ signedIn, retry }: { signedIn: boolean; retry: () => void }) {
  const signOut = useSignOut();
  const stalled = useStalled(true);
  if (stalled) {
    return (
      <AuthWallPanel
        tone="error"
        testId="wall-interrupted"
        title="Connection interrupted"
        actions={
          <>
            <button type="button" className="sp-wall__button" onClick={retry}>Try again</button>
            <button type="button" className="sp-wall__button sp-wall__button--quiet" onClick={() => void signOut()}>Sign out</button>
          </>
        }
      >
        We couldn’t finish checking your access. Your invitation and workspace are safe — check your connection and try again.
      </AuthWallPanel>
    );
  }
  return (
    <AuthWallPanel tone="working" testId="wall-loading" title={signedIn ? 'Checking your invitation' : 'Establishing secure session'}>
      {signedIn ? 'Verifying your identity and loading your Artist Workspace…' : 'Verifying your session…'}
    </AuthWallPanel>
  );
}

/**
 * Gates every authenticated-area route. Renders nothing data-bearing until the backend has confirmed an active
 * membership (or admin status) — a signed-in Supabase session by itself is never enough, by design. Distinguishes
 * authentication problems from authorization problems rather than collapsing them into one generic message.
 */
export function RequirePortalAuth({ children }: { children: ReactNode }) {
  const { status, authorization, retry, hadSession } = usePortalAuth();
  const signOut = useSignOut();
  const location = useLocation();

  if (status === 'loading' || (status === 'signed-in' && authorization === 'checking')) {
    return <AuthWallLoading signedIn={status === 'signed-in'} retry={retry} />;
  }

  // Signed out: back to the public entrance (never a dead end), remembering where the visitor was headed so the
  // sign-in can return them there. Only known, same-app paths are ever remembered (see safeReturnTo).
  if (status === 'signed-out') {
    // Only a visitor who ARRIVED signed out is remembered. Someone who held a session on this page and is now signed out
    // (they clicked Sign Out, or it expired) is not heading anywhere: the next person to sign in must not inherit this page.
    if (!hadSession) rememberReturnTo(location.pathname);
    return <Navigate to="/" replace />;
  }

  if (authorization === 'backend-unavailable') {
    return (
      <AuthWallPanel
        tone="error"
        testId="wall-backend-unavailable"
        title="Service not ready"
        actions={<button type="button" className="sp-wall__button" onClick={retry}>Try again</button>}
      >
        The Signal Portal backend isn’t configured in this environment yet. This is not a reflection of your access.
      </AuthWallPanel>
    );
  }

  if (authorization === 'revoked') {
    return (
      <AuthWallPanel
        tone="blocked"
        testId="wall-revoked"
        title="Access revoked"
        actions={<><SignalControlWallLink /><button type="button" className="sp-wall__button sp-wall__button--quiet" onClick={() => void signOut()}>Sign out</button></>}
      >
        Your Signal Portal access has been revoked. Contact THE COLLECTIVE if you believe this is a mistake.
      </AuthWallPanel>
    );
  }

  if (authorization === 'not-authorized') {
    return (
      <AuthWallPanel
        tone="pending"
        testId="wall-access-pending"
        title="Access pending"
        actions={
          <>
            <SignalControlWallLink />
            <button type="button" className="sp-wall__button" onClick={retry}>Check again</button>
            <button type="button" className="sp-wall__button sp-wall__button--quiet" onClick={() => void signOut()}>Use a different email</button>
          </>
        }
      >
        You’re signed in, but this account isn’t linked to a Signal Portal workspace yet. If you were invited, sign in with the exact email address on your invitation. Otherwise, contact THE COLLECTIVE.
      </AuthWallPanel>
    );
  }

  if (authorization === 'error') {
    return (
      <AuthWallPanel
        tone="error"
        testId="wall-error"
        title="Couldn’t verify your access"
        actions={
          <>
            <button type="button" className="sp-wall__button" onClick={retry}>Try again</button>
            <button type="button" className="sp-wall__button sp-wall__button--quiet" onClick={() => void signOut()}>Sign out</button>
          </>
        }
      >
        This looks like a temporary problem. Your invitation has not been lost — please try again.
      </AuthWallPanel>
    );
  }

  return <>{children}</>;
}
