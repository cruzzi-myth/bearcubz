import { useEffect, useRef, useState } from 'react';
import { AUDIO_INPUT_LIMITS, TEST_SIGNALS, gainLabel, isTestSignal, type TestSignalId } from '../lib/audioInput';
import { Slider, useShow } from './shared';

/** Gain, noise gate, clipping and a clearly labelled SIMULATED test signal, for the Audio tab. Collapsed by default. */
export function AudioInputStudio() {
  const { c, s } = useShow();
  const { audio, audioInput } = s;
  const [signal, setSignal] = useState<TestSignalId>('house');
  const peakRef = useRef<HTMLSpanElement>(null);
  const clipRef = useRef<HTMLSpanElement>(null);
  const gateRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const m = c.audioMeter;
      peakRef.current?.style.setProperty('--level', m.peak.toFixed(3));
      if (clipRef.current) { clipRef.current.dataset.clipping = m.clipping ? 'yes' : 'no'; clipRef.current.textContent = m.clipping ? `Clipping · ${m.clips}` : m.clips ? `No clipping now · ${m.clips} earlier` : 'No clipping'; }
      if (gateRef.current) gateRef.current.textContent = audioInput.gate <= 0 ? 'Gate off' : m.gateOpen ? 'Gate open' : 'Gate closed (quiet input ignored)';
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [c, audioInput.gate]);
  const on = audio.state === 'on' || audio.state === 'reconnecting';
  const simulated = audioInput.test !== null;
  return (
    <details className="sc-ovgroup" data-testid="audio-studio">
      <summary data-testid="audio-studio-summary">Audio Input Studio · {on ? (simulated ? 'SIMULATED test signal' : 'real input') : 'no input'}</summary>
      <p className="sc-hint" data-testid="audio-studio-source">
        {!on ? 'No input is running. Start an audio input above, or run the simulated test signal below.'
          : simulated ? 'SIMULATED: this is a signal made inside the app. It is not a microphone, an audio interface or djay Pro.'
            : `Real input: ${audio.label || 'audio input'}. Only analysed here; never played back, recorded or uploaded.`}
      </p>
      <Slider label="Input gain" min={AUDIO_INPUT_LIMITS.gain[0]} max={AUDIO_INPUT_LIMITS.gain[1]} step={0.05} value={audioInput.gain} onChange={(v) => c.setAudioInput({ gain: v })} format={(v) => `${v.toFixed(2)}× (${gainLabel(v)})`} />
      <Slider label="Hold the visuals behind the audio" min={AUDIO_INPUT_LIMITS.visualDelayMs[0]} max={AUDIO_INPUT_LIMITS.visualDelayMs[1]} step={5} value={audioInput.visualDelayMs} onChange={(v) => c.setAudioInput({ visualDelayMs: v })} format={(v) => (v === 0 ? 'no delay' : `${v} ms`)} />
      <p className="sc-hint" data-testid="audio-delay-hint">The room usually hears the music a little after this input does (the speakers, the room, a cable run or a network hop). If the visuals feel early, hold them back here, by eye and ear in the room. It only delays: it cannot predict, and it is set by you, not measured.</p>
      <Slider label="Noise gate" min={AUDIO_INPUT_LIMITS.gate[0]} max={AUDIO_INPUT_LIMITS.gate[1]} step={0.01} value={audioInput.gate} onChange={(v) => c.setAudioInput({ gate: v })} format={(v) => (v <= 0 ? 'off' : `${Math.round(v * 100)}%`)} />
      <div className="sc-row">
        <div className="sc-meter"><span className="sc-meter__bar" ref={peakRef} data-testid="audio-peak" /><span>Peak</span></div>
        <span className="sc-status sc-status--grey" ref={clipRef} data-testid="audio-clip" role="status" data-clipping="no">No clipping</span>
        <span className="sc-hint" ref={gateRef} data-testid="audio-gate">Gate off</span>
      </div>
      <div className="sc-row">
        <label className="sc-field"><span>Test signal</span>
          <select className="sc-select" aria-label="Simulated test signal" data-testid="audio-test-select" value={signal} onChange={(e) => { if (isTestSignal(e.target.value)) setSignal(e.target.value); }}>
            {TEST_SIGNALS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <button type="button" className="sc-btn sc-btn--small" data-testid="audio-test-start" onClick={() => void c.startAudioTest(signal)}>Run simulated signal</button>
        {simulated && <button type="button" className="sc-btn sc-btn--small" data-testid="audio-test-stop" onClick={() => c.stopAudio()}>Stop test</button>}
      </div>
      <p className="sc-hint">Use the test signal to check meters, the beat, tempo estimate, gate and every audio link without hardware. A pass here says nothing about a real microphone, interface or djay Pro.</p>
    </details>
  );
}
