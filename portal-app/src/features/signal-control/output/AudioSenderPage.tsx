// The sender page for network audio (Stage L prototype). Open it in a browser on the OTHER computer. It sends a COPY of audio to Signal Control over the local
// network and nothing else: a prerecorded file, test tones, or (for the hardware session) the computer's own audio input. It installs nothing, changes no
// audio setting on that computer, and does not touch the playback of any DJ software. It makes the connection only after the operator pastes a code from
// Signal Control, and gives back one answer code to paste into Signal Control.
import { useEffect, useRef, useState } from 'react';
import { NetworkAudioLink } from '../engine/networkAudio';
import '../signal-control.css';

type Source = 'file' | 'tones' | 'clicks' | 'input';

export function AudioSenderPage() {
  const [source, setSource] = useState<Source>('tones');
  const [offer, setOffer] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [state, setState] = useState('not connected');
  const [fileName, setFileName] = useState('');
  const fileEl = useRef<HTMLAudioElement>(null);
  const link = useRef<NetworkAudioLink | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const stopper = useRef<() => void>(() => undefined);

  useEffect(() => { const t = document.title; document.title = 'SIGNAL AUDIO SENDER'; return () => { document.title = t; stopper.current(); link.current?.close(); document.title = t; }; }, []);

  /** A stereo stream from the chosen source: left and right are DIFFERENT (440 Hz and 660 Hz) for tones, so stereo can be checked at the other end. */
  const makeStream = async (): Promise<MediaStream> => {
    stopper.current(); const context = new AudioContext(); await context.resume(); ctx.current = context;
    const dest = context.createMediaStreamDestination(); dest.channelCount = 2; dest.channelCountMode = 'explicit'; dest.channelInterpretation = 'speakers';
    if (source === 'tones') {
      const merger = context.createChannelMerger(2); const l = context.createOscillator(); const r = context.createOscillator(); l.frequency.value = 440; r.frequency.value = 660;
      const gl = context.createGain(); const gr = context.createGain(); gl.gain.value = 0.3; gr.gain.value = 0.3; l.connect(gl); r.connect(gr); gl.connect(merger, 0, 0); gr.connect(merger, 0, 1); merger.connect(dest); l.start(); r.start();
      stopper.current = () => { try { l.stop(); r.stop(); } catch { /* stopped */ } void context.close().catch(() => undefined); };
    } else if (source === 'clicks') {
      // A short 1 kHz burst once a second, for measuring delay: the wall-clock time each burst was scheduled is kept in window.__senderClicks.
      const osc = context.createOscillator(); osc.frequency.value = 1000; const g = context.createGain(); g.gain.value = 0; osc.connect(g); g.connect(dest); osc.start();
      const log: number[] = []; (window as unknown as { __senderClicks: number[] }).__senderClicks = log; const first = Math.ceil(context.currentTime) + 1;
      for (let k = 0; k < 90; k += 1) { const t = first + k; g.gain.setValueAtTime(0, t - 0.002); g.gain.setValueAtTime(0.8, t); g.gain.setValueAtTime(0, t + 0.02); log.push(Date.now() + (t - context.currentTime) * 1000); }
      stopper.current = () => { try { osc.stop(); } catch { /* stopped */ } void context.close().catch(() => undefined); };
    } else if (source === 'file') {
      const el = fileEl.current; if (!el || !el.src) throw new Error('Choose an audio file first.');
      el.loop = true; await el.play(); const node = context.createMediaElementSource(el); node.connect(dest); stopper.current = () => { el.pause(); void context.close().catch(() => undefined); };
    } else {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 }, video: false });
      const node = context.createMediaStreamSource(mic); node.connect(dest); stopper.current = () => { mic.getTracks().forEach((t) => t.stop()); void context.close().catch(() => undefined); };
    }
    return dest.stream;
  };

  const connect = async () => {
    setError(''); setAnswer('');
    try {
      const stream = await makeStream(); const l = new NetworkAudioLink(); link.current = l; l.onState = (s) => setState(s);
      setAnswer(await l.answerOffer(offer, stream)); setState('waiting for Signal Control to connect');
    } catch (e) { setError((e as Error).message); stopper.current(); }
  };

  return (
    <main className="sc-panel" style={{ maxWidth: 720, margin: '24px auto', padding: 16 }} data-testid="audio-sender">
      <h1>Signal Control: audio sender</h1>
      <p className="sc-hint" data-testid="sender-promise">This page sends a COPY of audio to Signal Control over your own network, so it can be analysed. It changes nothing on this computer, installs nothing, and never touches your DJ software. Keep it open while it sends. Closing the page stops it.</p>
      <fieldset className="sc-ovgroup"><legend>What to send</legend>
        {([['tones', 'Test tones (left 440 Hz, right 660 Hz)'], ['clicks', 'Clicks, once a second (to measure delay)'], ['file', 'A prerecorded audio file'], ['input', 'This computer’s audio input (for the hardware session)']] as const).map(([id, label]) => (
          <label key={id} className="sc-field"><span>{label}</span><input type="radio" name="sender-source" aria-label={label} data-testid={`sender-source-${id}`} checked={source === id} onChange={() => setSource(id)} /></label>
        ))}
        {source === 'file' && (<>
          <input type="file" accept="audio/*" aria-label="Audio file" data-testid="sender-file" onChange={(e) => { const f = e.target.files?.[0]; if (f && fileEl.current) { fileEl.current.src = URL.createObjectURL(f); setFileName(f.name); } }} />
          <audio ref={fileEl} controls style={{ width: '100%' }} /> {fileName && <small>{fileName}</small>}
        </>)}
      </fieldset>
      <label className="sc-field"><span>Connection code from Signal Control</span><textarea rows={4} aria-label="Connection code from Signal Control" data-testid="sender-offer" value={offer} onChange={(e) => setOffer(e.target.value)} /></label>
      <div className="sc-row"><button type="button" className="sc-btn sc-btn--accent" data-testid="sender-connect" disabled={!offer.trim()} onClick={() => void connect()}>Make the answer code and start sending</button></div>
      {error && <p className="sc-hint sc-hint--warn" role="alert" data-testid="sender-error">{error}</p>}
      {answer && <label className="sc-field"><span>Answer code: paste it into Signal Control</span><textarea readOnly rows={4} aria-label="Answer code" data-testid="sender-answer" value={answer} onFocus={(e) => e.currentTarget.select()} /></label>}
      <p className="sc-hint" data-testid="sender-state">Connection: {state}</p>
    </main>
  );
}
