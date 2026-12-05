// Network audio pairing (Stage L prototype): codes are read defensively. Wrong kind, expired, oversized, garbage, video or data channels, internet routes and
// non-local addresses are all refused with a reason; a good code round-trips; the Opus line is tuned for stereo and loss recovery without losing what was in it.
//   node tests/security/signalControlNetworkAudioCode.test.mjs
import assert from 'node:assert/strict';
import * as n from '../../src/features/signal-control/lib/networkAudioCode.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const SDP = (extra = '', media = 'audio', cand = 'a=candidate:1 1 udp 2113937151 192.168.1.20 54321 typ host generation 0') => [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
  `m=${media} 9 UDP/TLS/RTP/SAVPF 111`, 'c=IN IP4 0.0.0.0', cand, 'a=ice-ufrag:abcd', 'a=ice-pwd:0123456789012345678901', 'a=fingerprint:sha-256 AA:BB:CC:DD', 'a=setup:actpass', 'a=mid:0', 'a=sendrecv',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', extra].filter(Boolean).join('\r\n') + '\r\n';
const NOW = 1_700_000_000_000;

test('a good code round-trips and is accepted as the kind it is', () => {
  const code = n.makeCode('offer', SDP(), NOW, 'id1'); const r = n.readCode(code, 'offer', NOW + 1000); assert.ok(r.ok, r.error); assert.equal(r.pairing.kind, 'offer'); assert.equal(r.pairing.id, 'id1'); assert.equal(r.pairing.sdp, SDP());
  assert.ok(n.readCode(`${code.slice(0, 20)}\n  ${code.slice(20)}`, 'offer', NOW + 1000).ok, 'line breaks and spaces from copying are tolerated');
});

test('the wrong kind is refused with the right instruction', () => {
  const offer = n.makeCode('offer', SDP(), NOW); const answer = n.makeCode('answer', SDP(), NOW);
  assert.match(n.readCode(answer, 'offer', NOW).error, /answer code.*OFFER code/); assert.match(n.readCode(offer, 'answer', NOW).error, /offer code.*ANSWER code/);
});

test('expired, future-dated, empty, oversized, non-code and damaged text are refused, never thrown on', () => {
  const code = n.makeCode('offer', SDP(), NOW);
  assert.match(n.readCode(code, 'offer', NOW + n.CODE_LIFETIME_MS + 1).error, /expired/); assert.match(n.readCode(code, 'offer', NOW - 5 * 60_000).error, /expired/);
  for (const bad of ['', '   ', 'x'.repeat(n.MAX_CODE_BYTES + 5), 'not a code!', '{"v":1}', code.slice(0, -9), '%%%', null, undefined, 42]) { const r = n.readCode(bad, 'offer', NOW); assert.equal(r.ok, false, String(bad).slice(0, 20)); assert.ok(r.error.length > 5); }
  assert.match(n.readCode(n.makeCode('offer', SDP(), NOW).replace(/^./, 'A'), 'offer', NOW).error ?? '', /./);
});

test('only one audio stream is accepted: video and data channels are refused', () => {
  assert.match(n.readCode(n.makeCode('offer', SDP('', 'video'), NOW), 'offer', NOW).error, /other than one audio/);
  assert.match(n.readCode(n.makeCode('offer', SDP('', 'application'), NOW), 'offer', NOW).error, /other than one audio/);
  assert.match(n.readCode(n.makeCode('offer', SDP() + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', NOW), 'offer', NOW).error, /other than one audio/);
});

test('only same-network routes: internet-routed or public addresses are refused; private, link-local and mDNS names are accepted', () => {
  for (const cand of ['a=candidate:2 1 udp 1686052607 203.0.113.9 40000 typ srflx raddr 192.168.1.20 rport 54321', 'a=candidate:3 1 udp 41885439 198.51.100.4 3478 typ relay raddr 0.0.0.0 rport 0', 'a=candidate:1 1 udp 2113937151 8.8.8.8 54321 typ host']) assert.equal(n.readCode(n.makeCode('offer', SDP('', 'audio', cand), NOW), 'offer', NOW).ok, false, cand);
  for (const a of ['192.168.0.7', '10.1.2.3', '172.16.5.5', '172.31.255.1', '169.254.4.4', '127.0.0.1', 'fe80::1', 'fd00::2', 'a1b2c3d4-0000.local']) assert.ok(n.isLocalAddress(a), a);
  for (const a of ['172.32.0.1', '8.8.8.8', '203.0.113.9', '2001:db8::1', 'example.com', '']) assert.equal(n.isLocalAddress(a), false, a);
  assert.ok(n.readCode(n.makeCode('offer', SDP('', 'audio', 'a=candidate:1 1 udp 2113937151 a1b2c3d4-0000.local 54321 typ host'), NOW), 'offer', NOW).ok);
});

test('a code we MAKE leaves out routes that are not on this network (a computer’s own internet IPv6 address, server routes), keeps the local ones, and still passes the check', () => {
  const sdp = SDP('a=candidate:5 1 udp 2113939711 2603:8001:b900:4b08:c97a:9dc:fe70:14cb 54322 typ host\r\na=candidate:6 1 udp 1686052607 203.0.113.9 40000 typ srflx raddr 192.168.1.20 rport 54321\r\na=candidate:7 1 udp 2113939711 fe80::1 54323 typ host');
  assert.equal(n.readCode(n.makeCode('offer', sdp, NOW), 'offer', NOW).ok, false, 'the raw list is refused');
  const kept = n.keepLocalCandidates(sdp); assert.doesNotMatch(kept, /2603:|203\.0\.113|srflx/); assert.match(kept, /192\.168\.1\.20/); assert.match(kept, /fe80::1/);
  assert.ok(n.readCode(n.makeCode('offer', kept, NOW), 'offer', NOW).ok); assert.equal(n.keepLocalCandidates(kept), kept, 'idempotent');
});

test('a description without an encryption fingerprint is refused', () => {
  assert.match(n.readCode(n.makeCode('offer', SDP().replace(/a=fingerprint:.*\r\n/, ''), NOW), 'offer', NOW).error, /fingerprint/);
});

test('tuning writes stereo, forward error correction, no silence suppression, a bitrate and a short packet time, keeping what was there', () => {
  const tuned = n.tuneOpus(SDP()); assert.ok(n.isStereoOpus(tuned)); assert.match(tuned, /useinbandfec=1/); assert.match(tuned, /usedtx=0/); assert.match(tuned, /maxaveragebitrate=128000/); assert.match(tuned, /sprop-stereo=1/); assert.match(tuned, /minptime=10/); assert.match(tuned, /a=ptime:10/);
  const fmtps = tuned.match(/^a=fmtp:111 .*$/gm); assert.equal(fmtps.length, 1, 'one fmtp line, not two');
  assert.equal(n.isStereoOpus(SDP()), false, 'the plain description is not stereo');
  assert.equal(n.tuneOpus(tuned), tuned, 'tuning twice changes nothing'); const mono = n.tuneOpus(SDP(), { ...n.DEFAULT_TUNING, stereo: false, fec: false }); assert.match(mono, /stereo=0/); assert.match(mono, /useinbandfec=0/);
  const noFmtp = SDP().replace(/a=fmtp:111 .*\r\n/, ''); assert.ok(n.isStereoOpus(n.tuneOpus(noFmtp)), 'an fmtp line is added when there is none'); assert.equal(n.tuneOpus('v=0\r\n'), 'v=0\r\n', 'no Opus: unchanged');
});

test('a tuned description still passes the code check (tuning never makes a code unreadable)', () => { assert.ok(n.readCode(n.makeCode('answer', n.tuneOpus(SDP()), NOW), 'answer', NOW + 5000).ok); });

console.log(`\nnetwork audio code: ${passed} passed`);
