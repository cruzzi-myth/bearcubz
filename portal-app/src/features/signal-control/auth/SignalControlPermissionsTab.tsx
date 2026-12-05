import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../../../services/supabaseClient';
import { LEVEL_LABELS, choosableLevels, parsePermissionRows, parseSharedMedia, permissionError, permissionsMissing, readablePath, shareTargets, type PermissionLevel, type PermissionRow, type SharedMedia } from '../lib/permissions';

type State = { kind: 'loading' } | { kind: 'not-installed' } | { kind: 'error' } | { kind: 'ready'; rows: PermissionRow[]; media: SharedMedia[] };
type Found = { userId: string; email: string };
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 2 : 1)} MB`;

/** Command Center → Signal Control. Every function it calls refuses anyone who is not an active administrator. */
export function SignalControlPermissionsTab() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [drafts, setDrafts] = useState<Record<string, PermissionLevel>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<Found | null>(null);

  const load = useCallback(async () => {
    const [people, media] = await Promise.all([supabase.rpc('signal_control_admin_list'), supabase.rpc('signal_control_admin_media')]);
    const error = people.error ?? media.error;
    if (error) setState({ kind: permissionsMissing(error) ? 'not-installed' : 'error' });
    else setState({ kind: 'ready', rows: parsePermissionRows(people.data), media: parseSharedMedia(media.data) });
    setDrafts({});
    setTargets({});
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function change(key: string, call: PromiseLike<{ error: { message: string } | null }>, done: string) {
    setBusy(key);
    const { error } = await call;
    setBusy(null);
    setMessage(error ? { text: permissionError(error.message), bad: true } : { text: done, bad: false });
    if (!error) { setFound(null); setEmail(''); }
    await load();
  }
  const saveLevel = (userId: string, label: string, level: PermissionLevel) =>
    change(userId, supabase.rpc('signal_control_admin_set', { target_user: userId, new_level: level }), `${label}: ${LEVEL_LABELS[level]}. Saved.${level === 'restricted' ? ' Everything shared with them was removed.' : ''}`);
  const share = (file: SharedMedia, userId: string, allow: boolean, who: string) =>
    change(`${file.objectId}:${userId}`, supabase.rpc('signal_control_admin_share', { p_object_id: file.objectId, target_user: userId, allow }), `${readablePath(file.path)} ${allow ? 'is now shared with' : 'is no longer shared with'} ${who}.`);

  async function find(event: FormEvent) {
    event.preventDefault();
    setFound(null);
    const { data, error } = await supabase.rpc('signal_control_admin_find', { lookup_email: email });
    if (error) { setMessage({ text: permissionError(error.message), bad: true }); return; }
    const row = Array.isArray(data) ? (data[0] as { user_id?: string; email?: string } | undefined) : undefined;
    if (!row?.user_id) { setMessage({ text: 'No account uses that address. Nothing was created or sent.', bad: true }); return; }
    setMessage(null);
    setFound({ userId: row.user_id, email: row.email ?? email });
  }

  return (
    <section data-testid="signal-control-permissions">
      <h2>Signal Control Access</h2>
      <p className="sp-admin__empty">
        Administrators always have full access. Everyone else has none until you grant it here. Access opens the
        workstation and that person’s own library only: it gives no administrative rights and shows none of your files.
        No invitation or e-mail is sent.
      </p>
      {message && <p className={`sp-admin__status-msg sp-admin__status-msg--${message.bad ? 'error' : 'success'}`} role="status" data-testid="permission-message">{message.text}</p>}
      {state.kind === 'loading' && <p className="sp-admin__empty">Loading permissions…</p>}
      {state.kind === 'not-installed' && (
        <p className="sp-admin__status-msg sp-admin__status-msg--warning" data-testid="permissions-not-installed">
          Permission management is not installed in this database yet (migration 20261130180000). Administrators can
          still use Signal Control. Do not grant anyone else access until it is installed.
        </p>
      )}
      {state.kind === 'error' && (
        <p className="sp-admin__status-msg sp-admin__status-msg--error">
          Could not load permissions. <button type="button" className="sp-admin__btn sp-admin__btn--ghost" onClick={() => void load()}>Try again</button>
        </p>
      )}
      {state.kind === 'ready' && (
        <>
          <div className="sp-admin__table-wrap">
            <table className="sp-admin__table">
              <thead><tr><th>Name</th><th>Email</th><th>Level</th><th>Files shared with them</th><th>Actions</th></tr></thead>
              <tbody>
                {state.rows.map((row) => {
                  const draft = drafts[row.userId] ?? row.level;
                  const levels = choosableLevels(row);
                  return (
                    <tr key={row.userId} data-testid={`permission-${row.userId}`}>
                      <td>{row.name}{row.isArtist && <> <span className="sp-admin__pill sp-admin__pill--muted">artist</span></>}</td>
                      <td>{row.email}</td>
                      <td>
                        {levels.length === 0 ? LEVEL_LABELS.owner : (
                          <select aria-label={`Signal Control level for ${row.name}`} value={draft} onChange={(e) => setDrafts({ ...drafts, [row.userId]: e.target.value as PermissionLevel })}>
                            {levels.map((level) => <option key={level} value={level}>{LEVEL_LABELS[level]}</option>)}
                          </select>
                        )}
                        {row.suspended && <> <span className="sp-admin__pill sp-admin__pill--warn">paused: no active collaboration</span></>}
                      </td>
                      <td>{levels.length === 0 ? 'All files' : row.sharedFiles}</td>
                      <td>{levels.length > 0 && <button type="button" className="sp-admin__btn" disabled={draft === row.level || busy !== null} onClick={() => void saveLevel(row.userId, row.name, draft)}>{busy === row.userId ? 'Saving…' : 'Save'}</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <form className="sp-admin__form" onSubmit={(e) => void find(e)}>
            <label className="sp-admin__field">
              Add a visual operator who already has an account
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="their sign-in email" />
            </label>
            <button type="submit" className="sp-admin__btn sp-admin__btn--ghost">Find account</button>
          </form>
          {found && (
            <p className="sp-admin__status-msg">
              {found.email}{' '}
              <button type="button" className="sp-admin__btn" disabled={busy !== null} onClick={() => void saveLevel(found.userId, found.email, 'operator')}>Grant visual operator access</button>
            </p>
          )}

          <h2>Shared Visual Assets</h2>
          <p className="sp-admin__empty">
            Each file in the private cloud library is shared one at a time. Removing a share stops new access at once; a
            playback link already issued to that person keeps working for up to 6 hours. Videos and artwork kept on your
            computer, your visual configurations and your performance sets stay in your own browser: to give someone
            one, export it and send them the file.
          </p>
          {state.media.length === 0 ? <p className="sp-admin__empty">The private cloud library is empty.</p> : (
            <div className="sp-admin__table-wrap">
              <table className="sp-admin__table">
                <thead><tr><th>File</th><th>Library</th><th>Shared with</th><th>Share with</th></tr></thead>
                <tbody>
                  {state.media.map((file) => {
                    const options = shareTargets(state.rows, file);
                    const picked = options.some((o) => o.userId === targets[file.objectId]) ? targets[file.objectId] : '';
                    return (
                      <tr key={file.objectId} data-testid={`media-${file.objectId}`}>
                        <td>{readablePath(file.path)} <span className="sp-admin__pill sp-admin__pill--muted">{megabytes(file.bytes)}</span></td>
                        <td>{file.ownerEmail ?? 'Administrators'}</td>
                        <td>
                          {file.sharedWith.length === 0 && 'Nobody'}
                          {file.sharedWith.map((id) => {
                            const who = state.rows.find((r) => r.userId === id)?.name ?? 'an account no longer listed';
                            return (
                              <span key={id} className="sp-admin__row-actions">
                                {who}
                                <button type="button" className="sp-admin__btn sp-admin__btn--danger" disabled={busy !== null} aria-label={`Stop sharing ${readablePath(file.path)} with ${who}`} onClick={() => void share(file, id, false, who)}>Remove</button>
                              </span>
                            );
                          })}
                        </td>
                        <td>
                          <div className="sp-admin__row-actions">
                            <select aria-label={`Share ${readablePath(file.path)} with`} value={picked} disabled={options.length === 0} onChange={(e) => setTargets({ ...targets, [file.objectId]: e.target.value })}>
                              <option value="">{options.length ? 'Choose a person…' : 'No one else has access'}</option>
                              {options.map((o) => <option key={o.userId} value={o.userId}>{o.name}</option>)}
                            </select>
                            <button type="button" className="sp-admin__btn" disabled={!picked || busy !== null} onClick={() => void share(file, picked, true, state.rows.find((r) => r.userId === picked)?.name ?? 'them')}>Share</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
