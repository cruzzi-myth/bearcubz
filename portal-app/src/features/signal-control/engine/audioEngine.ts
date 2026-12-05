// Web Audio analysis of an operator-chosen INPUT device. The analyser is never connected to the speakers, so this
// cannot play, change or interrupt the DJ application's audio. Nothing is recorded or sent anywhere.
import { newFeatureState, stepFeatures, type FeatureFrame } from '../lib/audioFeatures';
import { applyGate, newClipState, newGateState, peakOf, stepClip, testSample, DEFAULT_AUDIO_INPUT, type AudioInputSettings, type TestSignalId } from '../lib/audioInput';
import { BANDS, bandLevel, detectBeat, estimateBpm, logSpectrum, newBeatDetector, shapeLevel, waveformPoints, SILENT_LEVELS, type AudioLevels, type ReactiveSettings } from '../lib/analysis';

export type AudioDevice = { id: string; label: string };

export function describeAudioError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Audio permission was denied. Allow microphone/audio input for this site in the browser, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No usable audio input was found. A Mac mini has no built-in input: connect an audio interface, or add a virtual loopback device to route your DJ audio.';
  if (name === 'NotReadableError') return 'That input is in use or failed to start. Pick another input or reconnect the device.';
  return 'Audio input could not be started.';
}

export class AudioEngine {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private frequency = new Uint8Array(0);
  private time = new Uint8Array(0);
  private previous: AudioLevels = SILENT_LEVELS;
  private attempt = 0;
  private beats = newBeatDetector();
  private featureState = newFeatureState();
  /** Kick, snare, percussion, onsets, extra bands, tempo and downbeat estimates (with confidences) from the last read. */
  features: FeatureFrame | null = null;
  private gainNode: GainNode | null = null;
  private testSource: AudioBufferSourceNode | null = null;
  private input: AudioInputSettings = DEFAULT_AUDIO_INPUT;
  private sink: HTMLAudioElement | null = null;
  private gate = newGateState();
  private clip = newClipState();
  /** Read by the meters every frame (a plain object: no re-render). `simulated` is true while the test signal is the input. */
  readonly meter = { peak: 0, clipping: false, clips: 0, gateOpen: true, simulated: false };
  onEnded: (() => void) | null = null;

  get active(): boolean {
    return this.analyser !== null;
  }

  setInput(next: AudioInputSettings): void {
    this.input = next;
    if (this.gainNode && this.context) this.gainNode.gain.setTargetAtTime(next.gain, this.context.currentTime, 0.02);
  }

  /**
   * SIMULATED input for checking the whole chain without hardware: a synthetic signal built here, never a microphone, an
   * interface or djay Pro. It goes through the same gain, analysis, gate and beat detection as a real input.
   */
  async startTest(id: TestSignalId, bpm: number): Promise<{ label: string }> {
    this.stop();
    const attempt = ++this.attempt;
    const context = new AudioContext();
    await context.resume();
    if (attempt !== this.attempt) { void context.close().catch(() => undefined); throw new DOMException('superseded', 'AbortError'); }
    const seconds = id === 'sweep' ? 8 : Math.max(1, (60 / Math.min(300, Math.max(30, bpm))) * 4);
    const buffer = context.createBuffer(1, Math.round(seconds * context.sampleRate), context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = testSample(id, i / context.sampleRate, bpm);
    const source = context.createBufferSource();
    source.buffer = buffer; source.loop = true;
    const gain = context.createGain(); gain.gain.value = this.input.gain;
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0.5;
    source.connect(gain); gain.connect(analyser); // deliberately NOT connected to the speakers
    source.start();
    this.context = context; this.testSource = source; this.gainNode = gain; this.analyser = analyser;
    this.frequency = new Uint8Array(analyser.frequencyBinCount); this.time = new Uint8Array(analyser.fftSize);
    this.meter.simulated = true;
    return { label: `SIMULATED test signal: ${id}` };
  }

  /** Must be called from a user gesture: this is where the browser asks for permission. */
  async start(deviceId?: string): Promise<{ label: string; deviceId: string; devices: AudioDevice[] }> {
    this.stop();
    const attempt = ++this.attempt;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
    if (attempt !== this.attempt) { stream.getTracks().forEach((t) => t.stop()); throw new DOMException('superseded', 'AbortError'); }
    return this.attach(stream, attempt, deviceId);
  }

  /** Analyses a stream that already exists (audio received over the network): the same gain, gate, clipping and analysis as a device. Nothing is played. */
  async startStream(stream: MediaStream, label: string): Promise<{ label: string; deviceId: string; devices: AudioDevice[] }> {
    this.stop();
    const attempt = ++this.attempt;
    const r = await this.attach(stream, attempt, '', true);
    return { ...r, label };
  }

  private async attach(stream: MediaStream, attempt: number, deviceId: string | undefined, remote = false): Promise<{ label: string; deviceId: string; devices: AudioDevice[] }> {
    const context = new AudioContext();
    await context.resume();
    if (attempt !== this.attempt) { void context.close().catch(() => undefined); throw new DOMException('superseded', 'AbortError'); }
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.5;
    // Chrome only delivers a REMOTE (network) stream to Web Audio while the stream is also attached to a media element; the element stays muted, so nothing is heard here.
    if (remote) { const el = document.createElement('audio'); el.muted = true; el.srcObject = stream; this.sink = el; void el.play().catch(() => undefined); }
    const source = context.createMediaStreamSource(stream);
    const gain = context.createGain();
    gain.gain.value = this.input.gain;
    source.connect(gain); gain.connect(analyser); // deliberately NOT connected to context.destination
    this.gainNode = gain;
    this.meter.simulated = false;
    // A suspended or interrupted audio context (sleep, device hand-over) is resumed as soon as the browser allows it.
    context.onstatechange = () => { if (this.context === context && context.state !== 'running' && context.state !== 'closed') void context.resume().catch(() => undefined); };
    this.stream = stream;
    this.context = context;
    this.source = source;
    this.analyser = analyser;
    this.frequency = new Uint8Array(analyser.frequencyBinCount);
    this.time = new Uint8Array(analyser.fftSize);
    const track = stream.getAudioTracks()[0];
    track.onended = () => { this.stop(); this.onEnded?.(); };
    return { label: track.label || 'Audio input', deviceId: track.getSettings().deviceId ?? deviceId ?? '', devices: await this.devices() };
  }

  async devices(): Promise<AudioDevice[]> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all.filter((d) => d.kind === 'audioinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `Audio input ${i + 1}` }));
    } catch {
      return [];
    }
  }

  read(settings: ReactiveSettings): AudioLevels | null {
    const analyser = this.analyser;
    const context = this.context;
    if (!analyser || !context) return null;
    analyser.getByteFrequencyData(this.frequency);
    analyser.getByteTimeDomainData(this.time);
    const rate = context.sampleRate;
    const band = (key: keyof typeof BANDS, previous: number) => shapeLevel(previous, bandLevel(this.frequency, rate, BANDS[key][0], BANDS[key][1]), settings);
    let squares = 0;
    for (let i = 0; i < this.time.length; i += 1) { const s = (this.time[i] - 128) / 128; squares += s * s; }
    const spectrum = logSpectrum(this.frequency, rate).map((v, i) => shapeLevel(this.previous.spectrum[i] ?? 0, v, settings));
    const nowMs = performance.now();
    const started = detectBeat(this.beats, bandLevel(this.frequency, rate, BANDS.sub[0], BANDS.bass[1]) * Math.min(2, settings.sensitivity), nowMs);
    this.previous = {
      sub: band('sub', this.previous.sub),
      beat: started ? 1 : Math.max(0, 1 - (nowMs - this.beats.lastBeatAt) / 260),
      detectedBpm: estimateBpm(this.beats, nowMs),
      bass: band('bass', this.previous.bass),
      mid: band('mid', this.previous.mid),
      high: band('high', this.previous.high),
      level: shapeLevel(this.previous.level, Math.min(1, Math.sqrt(squares / this.time.length) * 2), settings),
      spectrum,
      waveform: waveformPoints(this.time).map((v) => Math.max(-1, Math.min(1, v * settings.sensitivity))),
    };
    this.features = stepFeatures(this.featureState, this.frequency, this.time, rate, nowMs);
    const peak = peakOf(this.time);
    const clip = stepClip(this.clip, peak, nowMs);
    this.meter.peak = peak; this.meter.clipping = clip.lit; this.meter.clips = clip.count;
    // The gate acts on what the show sees; `previous` keeps the ungated values so the smoothing stays continuous.
    const gated = applyGate(this.previous, this.input.gate, this.gate);
    this.meter.gateOpen = this.input.gate <= 0 || gated === this.previous;
    // A closed gate silences the advanced features too: a noisy empty input must not fake kicks or a tempo.
    if (!this.meter.gateOpen && this.features) this.features = { ...this.features, values: Object.fromEntries(Object.keys(this.features.values).map((k) => [k, 0])), tempo: { bpm: null, confidence: 0, basedOn: null }, downbeat: { confidence: 0, anchorMs: null }, hits: { kick: false, snare: false, percussion: false, onset: false } };
    return gated;
  }

  stop(): void {
    this.attempt += 1;
    try { this.testSource?.stop(); } catch { /* already stopped */ }
    this.testSource = null; this.gainNode = null; this.meter.simulated = false; this.meter.peak = 0; this.meter.clipping = false;
    this.gate = newGateState(); this.clip = newClipState(); this.meter.clips = 0;
    this.featureState = newFeatureState(); this.features = null;
    if (this.sink) { this.sink.srcObject = null; this.sink = null; }
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.source?.disconnect();
    void this.context?.close().catch(() => undefined);
    this.stream = null;
    this.context = null;
    this.source = null;
    this.analyser = null;
    this.previous = SILENT_LEVELS;
    this.beats = newBeatDetector();
  }
}
