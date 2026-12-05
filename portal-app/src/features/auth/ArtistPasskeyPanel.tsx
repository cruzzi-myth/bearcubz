import { useCallback, useEffect, useState } from 'react';
import { listPasskeys, registerPasskey, passkeyDiag, type PasskeySummary } from './passkeyClient';
import { PASSKEY_MESSAGES } from './passkeyErrors';

/**
 * OPTIONAL passkey enrollment, shown only INSIDE the authenticated artist workspace (never before email sign-in and
 * membership verification). Nothing here is required: email sign-in keeps working whether or not a passkey exists.
 * The credential is created by the device's native prompt and bound server-side to the signed-in Supabase user.
 */
export function ArtistPasskeyPanel() {
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await listPasskeys('artist');
    setPasskeys(r.ok ? r.data.passkeys.filter((p) => !p.revoked_at) : []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await registerPasskey('My device', 'artist');
      if (r.ok) { passkeyDiag('passkey_register', 'OK'); setMessage({ kind: 'success', text: 'Passkey created. Next time you can sign in with it on this device — email sign-in still works too.' }); await load(); return; }
      passkeyDiag('passkey_register', r.code);
      setMessage({ kind: 'error', text:
        r.code === 'REAUTH_REQUIRED' ? PASSKEY_MESSAGES.reauth
        : r.code === 'CANCELLED' ? 'No passkey was created. Nothing changed, and you are still signed in.'
        : r.code === 'ALREADY_REGISTERED' ? 'This device already has a passkey for your account.'
        : r.code === 'UNSUPPORTED' ? PASSKEY_MESSAGES.unsupported
        : 'We could not create a passkey. Nothing changed, and you are still signed in.' });
    } finally {
      setBusy(false);
    }
  }

  const count = passkeys?.length ?? 0;
  return (
    <section className="sp-dash__section" aria-labelledby="artist-passkey-h" data-testid="artist-passkey-panel">
      <h2 id="artist-passkey-h">Optional: create a passkey</h2>
      <p>
        {count > 0
          ? `You have ${count} passkey${count === 1 ? '' : 's'} saved. You can sign in with it, or always use the email link.`
          : 'Sign in faster next time with Touch ID, Face ID or a security key. This is optional — your email sign-in link always works. Only a public key is stored; no biometric data ever leaves your device.'}
      </p>
      <button type="button" onClick={() => void create()} disabled={busy} data-testid="artist-passkey-create">
        {busy ? 'Waiting for your device…' : count > 0 ? 'Add another passkey' : 'Create a passkey'}
      </button>
      {message && <p role="status" data-testid="artist-passkey-message">{message.text}</p>}
    </section>
  );
}
