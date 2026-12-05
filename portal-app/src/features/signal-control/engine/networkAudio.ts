// Network audio over WebRTC (Stage L prototype): one audio stream, stereo Opus with forward error correction, between two computers on the SAME local
// network, paired by hand with a code each way (lib/networkAudioCode.ts). No server, no STUN or TURN (no internet is used or needed), encrypted by WebRTC's
// own DTLS-SRTP. The DJ's audio playback never goes through this: it is a COPY of audio for Signal Control to analyse. A USB audio interface remains the
// primary live input. Nothing here installs a driver or changes the other computer's audio.
import { makeCode, readCode, tuneOpus, keepLocalCandidates, DEFAULT_TUNING, type OpusTuning } from '../lib/networkAudioCode';

export type LinkStats = {
  at: number; state: string;
  /** Interarrival jitter, ms, as the browser reports it. */
  jitterMs: number | null;
  /** Share of packets lost and share of samples concealed since the last reading (not since the start), 0..100. */
  lossPct: number; concealedPct: number;
  /** Packets lost and received in total, and how many forward-error-correction packets were used. */
  lost: number; received: number; fecUsed: number;
  /** The average time a sample waited in the receiver's jitter buffer, ms: the delay this connection adds on top of the network. */
  bufferMs: number | null;
  /** Round-trip time of the network path in ms, when the browser knows it. */
  rttMs: number | null;
  /** Receive bitrate in kbit/s since the last reading, and the level the browser measures (0..1). */
  kbps: number | null; level: number | null;
};
const waitIce = (pc: RTCPeerConnection, ms = 5000): Promise<void> => new Promise((resolve) => {
  if (pc.iceGatheringState === 'complete') { resolve(); return; }
  const done = () => { pc.removeEventListener('icegatheringstatechange', on); resolve(); };
  const on = () => { if (pc.iceGatheringState === 'complete') done(); };
  pc.addEventListener('icegatheringstatechange', on); window.setTimeout(done, ms);
});

export class NetworkAudioLink {
  private pc: RTCPeerConnection | null = null;
  onStream: (stream: MediaStream) => void = () => undefined;
  onState: (state: string) => void = () => undefined;
  private tuning: OpusTuning;
  private last: { at: number; lost: number; received: number; concealed: number; samples: number; bytes: number } | null = null;
  constructor(tuning: OpusTuning = DEFAULT_TUNING) { this.tuning = tuning; }

  private open(): RTCPeerConnection {
    this.close();
    // iceServers is empty ON PURPOSE: no STUN, no TURN, nothing on the internet is contacted. Only addresses on this network are offered.
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    pc.onconnectionstatechange = () => this.onState(pc.connectionState);
    pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') this.onState(pc.iceConnectionState); };
    pc.ontrack = (e) => { const stream = e.streams[0] ?? new MediaStream([e.track]); this.onStream(stream); };
    this.pc = pc; this.last = null; return pc;
  }

  /** RECEIVER (Signal Control): makes the offer code to paste into the sender page. */
  async makeOffer(): Promise<string> {
    const pc = this.open(); pc.addTransceiver('audio', { direction: 'recvonly' });
    const offer = await pc.createOffer({ offerToReceiveAudio: true }); await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp ?? '', this.tuning) });
    await waitIce(pc); return makeCode('offer', keepLocalCandidates(pc.localDescription?.sdp ?? ''), Date.now());
  }
  /** RECEIVER: takes the answer code the sender page made. */
  async acceptAnswer(text: string): Promise<void> {
    const r = readCode(text, 'answer', Date.now()); if (!r.ok) throw new Error(r.error);
    if (!this.pc) throw new Error('Make an offer code first.');
    await this.pc.setRemoteDescription({ type: 'answer', sdp: r.pairing.sdp });
  }
  /** SENDER (the other computer): takes the offer code, adds the audio to send, and returns the answer code. */
  async answerOffer(text: string, stream: MediaStream): Promise<string> {
    const r = readCode(text, 'offer', Date.now()); if (!r.ok) throw new Error(r.error);
    const pc = this.open(); await pc.setRemoteDescription({ type: 'offer', sdp: r.pairing.sdp });
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    for (const s of pc.getSenders()) { try { const p = s.getParameters(); p.encodings = p.encodings?.length ? p.encodings : [{}]; p.encodings[0].maxBitrate = this.tuning.maxBitrate; await s.setParameters(p); } catch { /* the browser keeps its default */ } }
    const answer = await pc.createAnswer(); await pc.setLocalDescription({ type: 'answer', sdp: tuneOpus(answer.sdp ?? '', this.tuning) });
    await waitIce(pc); return makeCode('answer', keepLocalCandidates(pc.localDescription?.sdp ?? ''), Date.now());
  }

  get state(): string { return this.pc?.connectionState ?? 'closed'; }
  /** One reading of the connection. Loss and concealment are since the previous reading, so a recovered connection reads clean again. */
  async stats(): Promise<LinkStats | null> {
    const pc = this.pc; if (!pc) return null;
    let inbound: Record<string, number> | null = null; let rtt: number | null = null;
    try {
      const report = await pc.getStats();
      report.forEach((s: Record<string, unknown>) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') inbound = s as Record<string, number>;
        if (s.type === 'candidate-pair' && (s.nominated === true || s.state === 'succeeded') && typeof s.currentRoundTripTime === 'number') rtt = (s.currentRoundTripTime as number) * 1000;
      });
    } catch { return null; }
    const now = Date.now(); const i = inbound as Record<string, number> | null;
    if (!i) return { at: now, state: pc.connectionState, jitterMs: null, lossPct: 0, concealedPct: 0, lost: 0, received: 0, fecUsed: 0, bufferMs: null, rttMs: rtt, kbps: null, level: null };
    const prev = this.last; const received = i.packetsReceived ?? 0; const lost = Math.max(0, i.packetsLost ?? 0); const concealed = i.concealedSamples ?? 0; const samples = i.totalSamplesReceived ?? 0; const bytes = i.bytesReceived ?? 0;
    const dRecv = prev ? received - prev.received : received; const dLost = prev ? lost - prev.lost : lost; const dConc = prev ? concealed - prev.concealed : concealed; const dSamp = prev ? samples - prev.samples : samples;
    this.last = { at: now, lost, received, concealed, samples, bytes };
    return {
      at: now, state: pc.connectionState, jitterMs: typeof i.jitter === 'number' ? i.jitter * 1000 : null,
      lossPct: dRecv + dLost > 0 ? (Math.max(0, dLost) / (dRecv + Math.max(0, dLost))) * 100 : 0, concealedPct: dSamp > 0 ? (Math.max(0, dConc) / dSamp) * 100 : 0,
      lost, received, fecUsed: i.fecPacketsReceived ?? 0, bufferMs: i.jitterBufferEmittedCount ? (i.jitterBufferDelay / i.jitterBufferEmittedCount) * 1000 : null,
      rttMs: rtt, kbps: prev ? ((bytes - prev.bytes) * 8) / Math.max(1, now - prev.at) : null, level: typeof i.audioLevel === 'number' ? i.audioLevel : null,
    };
  }
  close(): void { const pc = this.pc; this.pc = null; this.last = null; if (pc) { pc.onconnectionstatechange = null; pc.oniceconnectionstatechange = null; pc.ontrack = null; try { pc.close(); } catch { /* already closed */ } } }
}
