// How a has_signal_control_access() answer changes what the visitor may do. Pure — unit-tested in
// tests/security/signalControlAccess.test.mjs. Rule: only an explicit `true` from the server ever opens the door.
export type AccessState = 'checking' | 'allowed' | 'denied' | 'unavailable' | 'error';

export type AccessAnswer = { data: unknown; error: { code?: string; message?: string } | null };

/** The function does not exist: the Signal Control migration has not been applied to this project. */
export function isMissingBackend(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? '');
}

export function nextAccess(previous: AccessState, answer: AccessAnswer): { state: AccessState; stale: boolean } {
  if (!answer.error) return { state: answer.data === true ? 'allowed' : 'denied', stale: false };
  if (isMissingBackend(answer.error)) return { state: 'unavailable', stale: false };
  const code = answer.error.code ?? '';
  if (code === '42501' || code === 'PGRST301' || /jwt|permission denied/i.test(answer.error.message ?? '')) return { state: 'denied', stale: false };
  // A network blip during a running show must not black out an operator who was already verified on this page;
  // it never grants access to someone who was not.
  return previous === 'allowed' ? { state: 'allowed', stale: true } : { state: 'error', stale: false };
}
