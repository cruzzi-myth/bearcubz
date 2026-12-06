import { useEffect, useState } from 'react';
import { useShow } from './shared';
import {
  BLACKHOLE_BREW_COMMAND, BLACKHOLE_URL, HOMEBREW_URL, LINK_INSTALL_COMMAND, LINK_OPEN_APP_COMMAND, LINK_PACKAGE_ZIP, LINK_UNINSTALL_COMMAND,
  LINK_PACKAGE_VERSION, NODE_BREW_COMMAND, NODE_CHECK_COMMAND, NODE_DOWNLOAD_URL, SUPPORTED_PLATFORM, linkDownloadCommand,
} from './deviceSetupText';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { supabase } from '../../../services/supabaseClient';

/** A command the operator copies into Terminal. Nothing is ever run from the page. */
function Command({ id, text }: { id: string; text: string }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied('yes'); } catch { setCopied('failed'); } window.setTimeout(() => setCopied('no'), 2500); };
  return (
    <div className="sc-setup__cmd">
      <code data-testid={`cmd-${id}`}>{text}</code>
      <button type="button" className="sc-btn sc-btn--small" data-testid={`copy-${id}`} onClick={() => void copy()}>{copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Select and copy' : 'Copy'}</button>
    </div>
  );
}

type Mic = 'granted' | 'denied' | 'prompt' | 'unknown';
function useMicPermission(): Mic {
  const [state, setState] = useState<Mic>('unknown');
  useEffect(() => {
    let status: PermissionStatus | null = null; let gone = false;
    const read = () => { if (!gone && status) setState(status.state === 'granted' || status.state === 'denied' || status.state === 'prompt' ? status.state : 'unknown'); };
    navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((s) => { status = s; read(); s.addEventListener('change', read); }).catch(() => undefined);
    return () => { gone = true; status?.removeEventListener('change', read); };
  }, []);
  return state;
}

/** Whether sound is arriving on the running input (read a few times a second from the analyser the engine already runs). */
function useAudioActivity(): 'none' | 'silent' | 'present' {
  const { c, s } = useShow(); const on = s.audio.state === 'on';
  const [v, setV] = useState<'none' | 'silent' | 'present'>('none');
  useEffect(() => {
    if (!on) { setV('none'); return undefined; }
    const t = window.setInterval(() => { const l = c.levels.current; setV(!l ? 'silent' : l.level > 0.02 || l.bass > 0.02 ? 'present' : 'silent'); }, 300);
    return () => window.clearInterval(t);
  }, [c, on]);
  return v;
}

/** Administrators get a personal download command with a link valid for 10 minutes; everyone else is told to ask one. */
function InstallerDownload() {
  const { isAdmin } = usePortalAuth();
  const [state, setState] = useState<{ kind: 'idle' | 'busy' | 'error'; msg?: string } | { kind: 'ready'; cmd: string; until: number }>({ kind: 'idle' });
  const [, tick] = useState(0);
  useEffect(() => { if (state.kind !== 'ready') return undefined; const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t); }, [state.kind]);
  if (!isAdmin) return <span data-testid="installer-ask-admin">Ask your Signal Control administrator for the download command for <code>{LINK_PACKAGE_ZIP}</code>; the installer is not public.</span>;
  const get = async () => {
    setState({ kind: 'busy' });
    const r = await supabase.functions.invoke('signal-control-installer-link', { body: { version: LINK_PACKAGE_VERSION } }).catch(() => ({ data: null, error: true }));
    const cmd = !r.error && r.data && typeof r.data.url === 'string' ? linkDownloadCommand(r.data.url) : null;
    if (!cmd) { setState({ kind: 'error', msg: 'The download link could not be created (not available yet, or not authorised). Try again later.' }); return; }
    setState({ kind: 'ready', cmd, until: Date.now() + 10 * 60_000 });
  };
  const left = state.kind === 'ready' ? Math.max(0, Math.round((state.until - Date.now()) / 1000)) : 0;
  return (
    <span data-testid="installer-download">
      <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="installer-get" disabled={state.kind === 'busy'} onClick={() => void get()}>{state.kind === 'busy' ? 'Creating link…' : `Download installer ${LINK_PACKAGE_VERSION} (create command)`}</button>
      {state.kind === 'error' ? <span className="sc-hint" data-testid="installer-error"> {state.msg}</span> : null}
      {state.kind === 'ready' ? (left > 0
        ? <><Command id="link-download" text={state.cmd} /><span className="sc-hint" data-testid="installer-expiry">Run it in Terminal within {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. It downloads with curl and checks the SHA-256 built into this website; it must end with <code>{LINK_PACKAGE_ZIP}: OK</code>. It runs nothing it downloaded. The link is personal: do not share it.</span></>
        : <span className="sc-hint" data-testid="installer-expired"> The link has expired. Create a new command.</span>) : null}
    </span>
  );
}

const dot = (ok: boolean | null) => <span className={`sc-setup__dot ${ok === null ? '' : ok ? 'is-ok' : 'is-off'}`} aria-hidden="true" />;

/** Device status, then the two setup guides, collapsed by default so they stay out of the way during a show. */
export function DeviceSetup() {
  const { s } = useShow(); const k = s.link; const a = s.audio;
  const mic = useMicPermission(); const activity = useAudioActivity();
  const helper = k.state === 'connected' ? 'connected' : k.launcher === 'running' ? 'running, not connected yet' : k.launcher === 'requested' ? 'starting…'
    : k.launcher === 'missing' ? 'did not answer (not installed, blocked, or Node.js missing)' : k.state === 'lost' ? 'connection lost' : 'not running (installed state unknown)';
  const session = k.state !== 'connected' ? 'unknown (helper not connected)' : k.peers > 0 ? 'active' : 'no session (turn Link on in djay Pro)';
  const source = { link: 'Ableton Link', manual: 'Manual BPM', tap: 'Tap tempo', audio: 'Audio estimate', midi: 'MIDI clock' }[s.tempoSource];
  const micText = { granted: 'allowed', denied: 'blocked (site settings → Microphone → Allow)', prompt: 'not asked yet', unknown: 'unknown' }[mic];
  const input = a.state === 'on' ? a.label || 'default input' : a.state === 'error' ? `error: ${a.error ?? 'could not start'}` : a.state === 'requesting' ? 'starting…' : 'none (Engine → Audio)';
  const act = { none: 'no input running', silent: 'silent', present: 'receiving sound' }[activity];
  return (
    <div className="sc-setup" data-testid="device-setup">
      <dl className="sc-syncfeed sc-setup__status" aria-label="Device status">
        <div><dt>{dot(k.state === 'connected')}Link Helper</dt><dd data-testid="dev-helper">{helper}{k.version ? ` · version ${k.version}` : ''}</dd></div>
        <div><dt>{dot(k.state === 'connected' ? k.peers > 0 : null)}Ableton Link session</dt><dd data-testid="dev-session">{session}</dd></div>
        <div><dt>{dot(null)}Other participants</dt><dd>{k.state === 'connected' ? k.peers : '–'}</dd></div>
        <div><dt>{dot(k.tempo !== null ? true : null)}Live BPM</dt><dd>{k.tempo !== null ? k.tempo.toFixed(2) : '–'}</dd></div>
        <div><dt>{dot(null)}Tempo source</dt><dd data-testid="dev-source">{source}</dd></div>
        <div><dt>{dot(mic === 'granted' ? true : mic === 'denied' ? false : null)}Audio permission</dt><dd data-testid="dev-mic">{micText}</dd></div>
        <div><dt>{dot(a.state === 'on' ? true : a.state === 'error' ? false : null)}Audio input</dt><dd data-testid="dev-input">{input}</dd></div>
        <div><dt>{dot(activity === 'present' ? true : null)}Incoming audio</dt><dd data-testid="dev-activity">{act}</dd></div>
      </dl>

      <details className="sc-ovgroup sc-setup__section" data-testid="setup-link">
        <summary data-testid="setup-link-summary">ABLETON LINK // TEMPO SYNCHRONIZATION</summary>
        <p className="sc-hint">Ableton Link supplies <strong>BPM, beat timing and bar position</strong>. It does not supply audio, track names, waveforms or deck information (for sound, see BlackHole below). Signal Control only listens: it never changes the DJ’s tempo or playback.</p>
        <h4>Every performance</h4>
        <ol className="sc-setup__steps" data-testid="setup-link-workflow">
          <li>Install Signal Control Link once on this computer (below).</li>
          <li>Open djay Pro.</li>
          <li>Turn on Ableton Link in djay Pro (the Link button).</li>
          <li>Open Signal Control in Google Chrome.</li>
          <li>Press <strong>Start Link Helper</strong> (above).</li>
          <li>Approve Chrome’s questions when asked: open <em>Signal Control Link</em> (Open; tick “Always allow”) and access to devices on the local network (Allow).</li>
          <li>Wait a few seconds: it connects by itself.</li>
          <li>Press <strong>Use Ableton Link as the tempo source</strong>.</li>
          <li>Turn on Beat Sync where you want effects and transitions on the beat.</li>
        </ol>
        <h4>Install once</h4>
        <p className="sc-hint">Supported: {SUPPORTED_PLATFORM}</p>
        <ol className="sc-setup__steps">
          <li><strong>Node.js</strong> (free; runs the helper). Check: <Command id="node-check" text={NODE_CHECK_COMMAND} /> If it prints nothing or a version below 20, install the macOS installer (LTS) from <a href={NODE_DOWNLOAD_URL} target="_blank" rel="noreferrer">nodejs.org</a>, or with Homebrew: <Command id="node-brew" text={NODE_BREW_COMMAND} /></li>
          <li><strong>Download and verify</strong> (Terminal). <InstallerDownload /></li>
          <li><strong>Install</strong>, only after step 2 printed <code>OK</code>: <Command id="link-install" text={LINK_INSTALL_COMMAND} /></li>
          <li>It installs for your user only: <code>~/Applications/Signal Control Link.app</code> and <code>~/Library/Application Support/Signal Control Link</code>. No password, login item or background service.</li>
        </ol>
        <p className="sc-hint" data-testid="setup-signing">About security: Signal Control Link is <strong>ad-hoc signed and not notarised by Apple</strong>. Download it only with the command above, never with the browser: a browser download is marked by macOS as coming from the internet, Gatekeeper then blocks the unnotarised helper, and the installer stops without installing (it never removes that protection). Nothing here turns off or bypasses Gatekeeper or any other macOS protection.</p>
        <h4>Troubleshooting</h4>
        <ul className="sc-setup__steps">
          <li><em>“The Link helper did not answer”</em>: the app is not installed, Chrome’s “Open Signal Control Link?” was dismissed, or Node.js is missing. Start it without the browser: open <strong>Signal Control Link</strong> from Spotlight or Applications, or <Command id="link-open" text={LINK_OPEN_APP_COMMAND} /> Signal Control then connects by itself.</li>
          <li><em>Connected, but no participants</em>: turn Link on in djay Pro; on two computers, check they are on the same network.</li>
          <li><em>Chrome blocked local network access</em>: click the site-settings icon left of the address, set <em>Local network access</em> to Allow, reload.</li>
          <li><em>Port 4477 in use</em>: another program uses it; quit it, then Start Link Helper again.</li>
          <li><strong>Shortcut</strong>: drag Signal Control Link from <code>~/Applications</code> to the Dock or Desktop; opening it starts Link (opening it again offers Stop Link).</li>
          <li><strong>Stop</strong>: open Signal Control Link and choose Stop Link. A web page cannot stop it.</li>
          <li><strong>Uninstall</strong>: <Command id="link-uninstall" text={LINK_UNINSTALL_COMMAND} /></li>
        </ul>
        <h4>Two computers (DJ laptop + visuals Mac)</h4>
        <p className="sc-hint">Install Signal Control Link on the computer running Signal Control, not on the DJ laptop. Both must be on the same local network (wired or Wi-Fi that allows devices to see each other; guest and venue networks often block this). djay Pro on the laptop and the helper on the visuals Mac then find each other automatically.</p>
      </details>

      <details className="sc-ovgroup sc-setup__section" data-testid="setup-audio">
        <summary data-testid="setup-audio-summary">BLACKHOLE // AUDIO REACTIVITY</summary>
        <p className="sc-hint">Audio reactivity (bass, mids, highs, kicks, spectrum) needs the music itself. On one computer, BlackHole 2ch passes djay Pro’s output to Chrome. Timing still comes from Ableton Link: the two are independent.</p>
        <h4>Install BlackHole 2ch (free, by Existential Audio)</h4>
        <ul className="sc-setup__steps">
          <li>Installer: <a href={BLACKHOLE_URL} target="_blank" rel="noreferrer">existential.audio/blackhole</a> — choose <strong>BlackHole 2ch</strong> and open the downloaded .pkg.</li>
          <li>Or, if Homebrew is installed (<a href={HOMEBREW_URL} target="_blank" rel="noreferrer">brew.sh</a>): <Command id="blackhole-brew" text={BLACKHOLE_BREW_COMMAND} /> macOS asks for your password to install the audio driver.</li>
          <li>If BlackHole 2ch does not appear in Audio MIDI Setup afterwards, restart the Mac.</li>
        </ul>
        <h4>Route djay Pro to BlackHole (single computer)</h4>
        <ol className="sc-setup__steps" data-testid="setup-audio-routing">
          <li>Open <strong>Audio MIDI Setup</strong> (Applications → Utilities).</li>
          <li>Click <strong>+</strong> (bottom left) → <strong>Create Multi-Output Device</strong>.</li>
          <li>Name it <strong>BEAR CUBZ DJ Audio Routing</strong>.</li>
          <li>Tick the physical output you listen on (speakers, headphones or your audio interface).</li>
          <li>Tick <strong>BlackHole 2ch</strong>.</li>
          <li>Set <strong>Primary Device</strong> (clock source) to that physical output.</li>
          <li>Tick <strong>Drift Correction</strong> for BlackHole 2ch (not for the primary device).</li>
          <li>In djay Pro, open the audio settings (Preferences → Audio).</li>
          <li>Choose <strong>BEAR CUBZ DJ Audio Routing</strong> as the main output when using this routing.</li>
          <li>Apply. You hear the music as before; BlackHole receives a copy.</li>
          <li>Open Signal Control.</li>
          <li>Go to <strong>Engine → Audio</strong>.</li>
          <li>Allow audio input access when Chrome asks.</li>
          <li>Choose <strong>BlackHole 2ch</strong>.</li>
          <li>Start the audio input.</li>
          <li>Check that the spectrum, waveform and band meters move with the music (status above: <em>receiving sound</em>).</li>
        </ol>
        <p className="sc-hint">With an external DJ controller or mixer that has its own sound card, the routing can differ: send a copy of the master to BlackHole or use an input as below. Change outputs before the show, never during a live set: Signal Control never changes your audio outputs itself.</p>
        <h4>Without BlackHole: external input</h4>
        <p className="sc-hint">BlackHole is not needed when the music reaches this Mac through a USB audio interface, a line input or a microphone — for example on a dedicated visuals computer fed from the mixer’s booth or record output. In <strong>Engine → Audio</strong>, choose that interface or input instead of BlackHole and start the input. Link timing works the same either way.</p>
      </details>
    </div>
  );
}
