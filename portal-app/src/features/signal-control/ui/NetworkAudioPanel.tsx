import { useState } from 'react';
import { useShow } from './shared';

export const SENDER_URL = `${import.meta.env.BASE_URL}signal-control/audio-sender`;
const f1 = (v: number | null, unit = ''): string => (v === null ? '–' : `${v.toFixed(1)}${unit}`);

/** Network audio (prototype): a COPY of audio from another computer on the same network, for analysis only. USB remains the primary live input. */
export function NetworkAudioPanel() {
  const { c, s } = useShow();
  const n = s.netAudio; const st = n.stats;
  const [answer, setAnswer] = useState('');
  return (
    <details className="sc-ovgroup" data-testid="network-audio">
      <summary data-testid="network-audio-summary">Network audio (prototype, optional) · {n.state === 'off' ? 'off' : n.state}{n.inUse ? ' · listening to it' : ''}</summary>
      <p className="sc-hint" data-testid="network-audio-promise">An optional second way to give Signal Control audio to analyse: a copy of the sound, sent over your own network from the other computer. A USB audio interface stays the primary live input. Your DJ playback never goes through this and nothing is installed on the DJ laptop: its sender page only needs a browser. The two computers must be on the same network; no internet, no account and no router setting is involved, and the stream is encrypted by the browser. <strong>Prototype:</strong> tested with prerecorded music on one computer; not yet with a second computer.</p>
      <ol className="sc-list">
        <li>On the other computer, open <code>{SENDER_URL}</code> and sign in. Choose a prerecorded file or the test tones.</li>
        <li><button type="button" className="sc-btn sc-btn--small" data-testid="netaudio-offer" onClick={() => void c.netAudioOffer()}>Make a connection code</button> Copy the code below into the sender page.</li>
        <li>Paste the answer code the sender page gives you here, then press Connect.</li>
      </ol>
      {n.offer && <label className="sc-field"><span>Connection code (valid for ten minutes)</span><textarea readOnly rows={3} aria-label="Connection code" data-testid="netaudio-offer-text" value={n.offer} onFocus={(e) => e.currentTarget.select()} /></label>}
      <div className="sc-row">
        <label className="sc-field"><span>Answer code from the sender</span><textarea rows={3} aria-label="Answer code" data-testid="netaudio-answer" value={answer} onChange={(e) => setAnswer(e.target.value)} /></label>
        <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="netaudio-connect" disabled={!n.offer || !answer.trim()} onClick={() => void c.netAudioAnswer(answer)}>Connect</button>
      </div>
      {n.error && <p className="sc-hint sc-hint--warn" role="status" data-testid="netaudio-error">{n.error}</p>}
      <dl className="sc-syncfeed" aria-label="Network audio status" data-testid="netaudio-status">
        <div><dt>Connection</dt><dd data-testid="netaudio-state">{n.state} · {n.link}</dd></div>
        <div><dt>Delay added by the connection</dt><dd data-testid="netaudio-buffer">{f1(st?.bufferMs ?? null, ' ms')} buffer · {f1(st?.rttMs ?? null, ' ms')} round trip</dd></div>
        <div><dt>Jitter</dt><dd data-testid="netaudio-jitter">{f1(st?.jitterMs ?? null, ' ms')}</dd></div>
        <div><dt>Packets lost</dt><dd data-testid="netaudio-loss">{st ? `${st.lossPct.toFixed(1)}% now · ${st.lost} of ${st.received + st.lost} in total · ${st.fecUsed} recovered by error correction` : '–'}</dd></div>
        <div><dt>Concealed audio</dt><dd data-testid="netaudio-concealed">{st ? `${st.concealedPct.toFixed(1)}% now` : '–'}</dd></div>
        <div><dt>Rate and level</dt><dd data-testid="netaudio-rate">{st?.kbps != null ? `${st.kbps.toFixed(0)} kbit/s` : '–'} · {st?.level != null ? `level ${(st.level * 100).toFixed(0)}%` : '–'}</dd></div>
        <div><dt>Analysis is listening to</dt><dd data-testid="netaudio-source">{n.inUse ? 'network audio' : s.audio.state === 'on' ? s.audio.label || 'an audio input' : 'nothing'}</dd></div>
      </dl>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="netaudio-use" disabled={n.state !== 'connected' || n.inUse} onClick={() => void c.useNetworkAudio()}>Listen to the network audio</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="netaudio-use-device" disabled={!n.inUse} onClick={() => void c.useDeviceAudio()}>Go back to the audio input</button>
        <button type="button" className="sc-btn sc-btn--small" data-testid="netaudio-stop" disabled={n.state === 'off'} onClick={() => c.netAudioClose()}>Disconnect</button>
      </div>
      <p className="sc-hint">If the network audio stops arriving for a few seconds, Signal Control goes back to the audio input it was using and tells you. A lost connection needs a new code: the pairing is not kept. The gain, noise gate, clipping light and the “hold the visuals behind the audio” setting above apply to it exactly as to a USB input.</p>
    </details>
  );
}
