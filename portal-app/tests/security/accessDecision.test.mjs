import { assert, importCompiled, report } from './runner.mjs';
const m = await importCompiled(new URL('../../src/features/auth/accessDecision.ts', import.meta.url).pathname);
const { decideAccessAction, cooldownRemainingSeconds, LINK_COOLDOWN_SECONDS, ACCESS_MESSAGES, REQUEST_TIMEOUT_MS } = m;
const d = (authStatus, authorization, isAdmin = false) => decideAccessAction({ authStatus, authorization, isAdmin });

assert('session still initializing => wait (never request a link yet)', d('loading', 'checking').kind === 'wait');
assert('no session => request a link (the only path that sends mail)', d('signed-out', 'not-authorized').kind === 'request-link');
assert('verified administrator => /dashboard', JSON.stringify(d('signed-in', 'authorized', true)) === JSON.stringify({ kind: 'route', path: '/dashboard' }));
assert('verified artist => /artist', JSON.stringify(d('signed-in', 'authorized', false)) === JSON.stringify({ kind: 'route', path: '/artist' }));
assert('session present but authorization not yet verified => wait, NEVER route from the session alone', d('signed-in', 'checking', true).kind === 'wait' && d('signed-in', 'checking', false).kind === 'wait');
assert('isAdmin=true without verified authorization never routes anywhere', ['checking', 'revoked', 'not-authorized', 'error', 'backend-unavailable'].every((a) => d('signed-in', a, true).kind !== 'route'));
assert('revoked => denied with an explanation', d('signed-in', 'revoked').kind === 'denied' && d('signed-in', 'revoked').message.length > 20);
assert('signed in but not authorized => denied (no route, no link request)', d('signed-in', 'not-authorized').kind === 'denied');
assert('verification error => error (retryable), not a silent success', d('signed-in', 'error').kind === 'error');
assert('backend unavailable => error', d('signed-in', 'backend-unavailable').kind === 'error');
assert('a signed-in user is never asked to request a new link', ['checking', 'authorized', 'revoked', 'not-authorized', 'error', 'backend-unavailable'].every((a) => d('signed-in', a).kind !== 'request-link'));

assert('cooldown: nothing sent yet => 0', cooldownRemainingSeconds(null, 1_000_000) === 0);
assert('cooldown: just sent => full window', cooldownRemainingSeconds(1_000_000, 1_000_000) === LINK_COOLDOWN_SECONDS);
assert('cooldown: partway', cooldownRemainingSeconds(1_000_000, 1_030_000) === 30);
assert('cooldown: elapsed => 0 (never a permanent lock)', cooldownRemainingSeconds(1_000_000, 1_000_000 + LINK_COOLDOWN_SECONDS * 1000 + 1) === 0);
assert('request timeout is bounded', REQUEST_TIMEOUT_MS > 0 && REQUEST_TIMEOUT_MS <= 30_000);
assert('confirmation message tells the user to check their inbox and is conditional (no enumeration)', /inbox/i.test(ACCESS_MESSAGES.submitted) && /If this address/i.test(ACCESS_MESSAGES.submitted));
assert('no message claims biometric authentication', Object.values(ACCESS_MESSAGES).every((t) => !/biometric|fingerprint/i.test(t)));

// Signal Control operators: access does not depend on belonging to an artist workspace, and only the server grants it.
const sc = (authorization, signalControl, isAdmin = false) => decideAccessAction({ authStatus: 'signed-in', authorization, isAdmin, signalControl });
assert('operator with no workspace is routed to Signal Control', ['not-authorized', 'revoked'].every((a) => sc(a, 'allowed').path === '/signal-control'));
assert('waits for the Signal Control answer before refusing anyone', sc('not-authorized', 'checking').kind === 'wait');
assert('a refused or unanswered Signal Control check leaves the refusal as it was', ['not-authorized', 'revoked'].every((a) => sc(a, 'other').kind === 'denied'));
assert('Signal Control permission never overrides an unverified portal state', ['checking', 'error', 'backend-unavailable'].every((a) => sc(a, 'allowed').kind !== 'route'));
assert('Signal Control permission never routes a signed-out visitor', decideAccessAction({ authStatus: 'signed-out', authorization: 'not-authorized', isAdmin: false, signalControl: 'allowed' }).kind === 'request-link');

const to = (authorization, { isAdmin = false, signalControl = false, remembered = null } = {}) => m.signInDestination({ authorization, isAdmin, signalControl, remembered });
assert('sign-in: administrator goes to the dashboard, artist to the artist portal', to('authorized', { isAdmin: true, signalControl: true }) === '/dashboard' && to('authorized') === '/artist');
assert('sign-in: a remembered page is honoured for authorized members', to('authorized', { isAdmin: true, signalControl: true, remembered: '/signal-control' }) === '/signal-control' && to('authorized', { remembered: '/chambers/visuals' }) === '/chambers/visuals');
assert('sign-in: an artist is never sent to /admin by a remembered page', to('authorized', { remembered: '/admin' }) === '/artist');
assert('sign-in: an operator with no workspace lands on Signal Control', to('not-authorized', { signalControl: true }) === '/signal-control' && to('revoked', { signalControl: true }) === '/signal-control');
assert('sign-in: the operator keeps a remembered Signal Control tab, and no other remembered page', to('not-authorized', { signalControl: true, remembered: '/signal-control/library' }) === '/signal-control/library' && to('not-authorized', { signalControl: true, remembered: '/admin' }) === '/signal-control');
assert('sign-in: without permission nobody is sent to Signal Control', to('not-authorized', { remembered: '/signal-control' }) === '/artist' && to('revoked') === '/artist');
assert('sign-in: an unverified portal state is not overridden', to('error', { signalControl: true }) === '/artist' && to('backend-unavailable', { signalControl: true }) === '/artist');
report('accessDecision');
