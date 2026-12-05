import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../../services/supabaseClient';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { nextAccess, type AccessState } from '../lib/access';

const RECHECK_MS = 5 * 60_000;
const TIMEOUT_MS = 20_000;

/**
 * Asks the database whether the signed-in user may use Signal Control. This is the UI's copy of the same check that
 * row-level security enforces on the private media and tables, so a tampered client gains no data from it.
 */
export function useSignalControlAccess(): { state: AccessState; stale: boolean; retry: () => void } {
  const { status, session } = usePortalAuth();
  const userId = session?.user.id ?? null;
  const [answer, setAnswer] = useState<{ userId: string | null; state: AccessState; stale: boolean }>({ userId: null, state: 'checking', stale: false });
  const [attempt, setAttempt] = useState(0);
  const previous = useRef<{ userId: string | null; state: AccessState }>({ userId: null, state: 'checking' });

  useEffect(() => {
    if (status !== 'signed-in' || !userId) return undefined;
    let cancelled = false;
    if (previous.current.userId !== userId) previous.current = { userId, state: 'checking' };
    const check = async () => {
      let result;
      try {
        const rpc = await supabase.rpc('has_signal_control_access').abortSignal(AbortSignal.timeout(TIMEOUT_MS));
        result = nextAccess(previous.current.state, { data: rpc.data, error: rpc.error });
      } catch {
        result = nextAccess(previous.current.state, { data: null, error: { message: 'network' } });
      }
      if (cancelled) return;
      previous.current = { userId, state: result.state };
      setAnswer({ userId, ...result });
    };
    void check();
    const timer = window.setInterval(() => void check(), RECHECK_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [status, userId, attempt]);

  const retry = useCallback(() => {
    previous.current = { userId: null, state: 'checking' };
    setAnswer({ userId: null, state: 'checking', stale: false });
    setAttempt((n) => n + 1);
  }, []);

  // An answer only ever applies to the user it was asked about.
  const current = userId && answer.userId === userId ? answer : { state: 'checking' as AccessState, stale: false };
  return { state: current.state, stale: current.stale, retry };
}
