import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../../services/supabaseClient';
import { classifyAuthorization } from './portalAuthorization';
import { isBackendUnavailableError } from '../../lib/supabaseErrors';

export type PortalAuthStatus = 'loading' | 'signed-out' | 'signed-in';

// 'checking' — session exists, still asking the backend. The other
// five are mutually exclusive, final answers:
//   'authorized'          — at least one ACTIVE membership, or admin.
//   'revoked'             — has membership row(s), but none active —
//                           distinct from never having been invited.
//   'not-authorized'      — zero membership rows at all, and not admin.
//   'backend-unavailable' — Stage D's migrations aren't applied in
//                           this environment yet. This must never be
//                           confused with 'not-authorized' — a missing
//                           table is not proof of "no access."
//   'error'               — the query itself failed for some OTHER
//                           reason (a real network error, say) —
//                           found as a gap during the Stage H review:
//                           the original code let any non-"missing
//                           table" error silently fall through to
//                           'not-authorized', which is just as wrong
//                           as confusing it with 'backend-unavailable'.
export type PortalAuthorization = 'checking' | 'authorized' | 'revoked' | 'not-authorized' | 'backend-unavailable' | 'error';

interface PortalAuthState {
  status: PortalAuthStatus;
  authorization: PortalAuthorization;
  isAdmin: boolean;
  session: Session | null;
  /** True once THIS page load has held a session. A visitor who was signed in and is now signed out (explicit sign-out, expiry) did not "bounce off the wall". */
  hadSession: boolean;
  signOut: () => Promise<void>;
  /** Re-runs invitation acceptance + the membership/admin check (used by the error state's retry). */
  retry: () => void;
}

const PortalAuthContext = createContext<PortalAuthState | null>(null);

export function PortalAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<PortalAuthStatus>('loading');
  const [authorization, setAuthorization] = useState<PortalAuthorization>('checking');
  const [isAdmin, setIsAdmin] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Which user the current authorization answer belongs to, and which resolution run is the newest. A run whose
  // generation is no longer current never writes state, so a slow older check can't overwrite a newer, correct one.
  const resolvedUserRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const resolvingUserRef = useRef<string | null>(null);
  const hadSessionRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    async function resolveAuthorization(userId: string) {
      const generation = ++generationRef.current;
      resolvingUserRef.current = userId;
      const current = () => !cancelled && generation === generationRef.current;
      // A check that never answers must end in a retryable error, never an endless "Establishing signal…".
      const watchdog = window.setTimeout(() => {
        if (current()) setAuthorization((now) => (now === 'checking' ? 'error' : now));
      }, 20_000);
      try {
        // Step 1: attempt to accept a pending invitation, if one exists for this email. NOT_ELIGIBLE (no pending
        // invitation — every returning artist) and NOT_AUTHENTICATED are normal; accepting and being authorized are
        // different questions. A missing RPC is handled by the backend-unavailable classification below. Anything
        // else (network, server error) means acceptance may not have happened: surface an error with a retry.
        const accepted = await supabase.rpc('accept_artist_invitation');
        if (!current()) return;
        if (accepted.error) {
          const msg = accepted.error.message ?? '';
          const expected = msg.includes('NOT_ELIGIBLE') || msg.includes('NOT_AUTHENTICATED') || isBackendUnavailableError(accepted.error);
          if (!expected) {
            setAuthorization('error');
            return;
          }
        }

        // Step 2: this user's OWN membership rows, unfiltered by status (RLS scopes to auth.uid()), so a revoked member
        // can see that they once had access and the UI can explain it instead of showing "never invited".
        const [memberships, adminCheck] = await Promise.all([
          supabase.from('collaboration_members').select('status'),
          supabase.rpc('is_portal_admin'),
        ]);
        if (!current()) return;

        const adminStatus = adminCheck.data === true;
        const result = classifyAuthorization({
          membershipsError: memberships.error,
          adminCheckError: adminCheck.error,
          adminStatus,
          memberships: memberships.data ?? [],
        });
        if (result !== 'backend-unavailable' && result !== 'error') setIsAdmin(adminStatus);
        resolvedUserRef.current = result === 'error' || result === 'backend-unavailable' ? null : userId;
        setAuthorization(result);
      } catch {
        if (current()) setAuthorization('error');
      } finally {
        window.clearTimeout(watchdog);
        if (generation === generationRef.current) resolvingUserRef.current = null;
      }
    }

    function apply(event: string, nextSession: Session | null) {
      if (nextSession) hadSessionRef.current = true;
      setSession(nextSession);
      setStatus(nextSession ? 'signed-in' : 'signed-out');
      if (!nextSession) {
        // Clears on sign-out — no Portal-specific state survives it.
        generationRef.current += 1;
        resolvedUserRef.current = null;
        resolvingUserRef.current = null;
        setAuthorization('not-authorized');
        setIsAdmin(false);
        return;
      }
      // Token refreshes, profile updates and the SIGNED_IN that supabase-js re-emits when a tab regains focus do not
      // change who the user is. Re-checking on them would blank the whole workspace (and any upload in progress) behind
      // a loading screen every time the tab is refocused or a token rotates. Only a different user, or a user whose
      // last check did not reach a final answer, is re-resolved.
      if (resolvingUserRef.current === nextSession.user.id) return; // this user's check is already in flight
      const sameResolvedUser = resolvedUserRef.current === nextSession.user.id;
      if (sameResolvedUser && (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) return;
      setAuthorization('checking');
      void resolveAuthorization(nextSession.user.id);
    }

    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      apply('INITIAL_SESSION', data.session);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      // Deferred: supabase-js holds an internal lock while it invokes this callback, and calling back into the client
      // (the RPC/queries in resolveAuthorization) from inside it can deadlock.
      window.setTimeout(() => { if (!cancelled) apply(event, nextSession); }, 0);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [attempt]);

  const value = useMemo<PortalAuthState>(
    () => ({
      status,
      authorization,
      isAdmin,
      session,
      hadSession: hadSessionRef.current,
      async signOut() {
        // End the session everywhere; if the server call fails (offline, expired
        // token) still end it locally, then CONFIRM no session remains.
        try {
          const { error } = await supabase.auth.signOut();
          if (error) await supabase.auth.signOut({ scope: 'local' });
        } catch {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
        }
        const { data } = await supabase.auth.getSession();
        if (data.session) await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      },
      retry() {
        resolvedUserRef.current = null;
        resolvingUserRef.current = null;
        setAuthorization('checking');
        setAttempt((n) => n + 1);
      },
    }),
    [status, authorization, isAdmin, session],
  );

  return <PortalAuthContext.Provider value={value}>{children}</PortalAuthContext.Provider>;
}

export function usePortalAuth(): PortalAuthState {
  const ctx = useContext(PortalAuthContext);
  if (!ctx) throw new Error('usePortalAuth must be used within PortalAuthProvider');
  return ctx;
}
