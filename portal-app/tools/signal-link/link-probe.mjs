#!/usr/bin/env node
// PASSIVE Ableton Link probe: joins the Link discovery multicast group and only LISTENS. It sends nothing, does not
// join a Link session, and does not read anything from djay Pro. It answers one question: is any app on this network
// announcing Link right now, and at what tempo? Enable Link inside djay Pro first, then:
//   node tools/signal-link/link-probe.mjs [seconds]
// It does NOT establish beat phase: that needs Link's clock-measurement exchange, which a passive listener cannot do.
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { LINK_MULTICAST_ADDRESS, LINK_PORT, parseLinkPacket } from './linkProtocol.mjs';

const seconds = Number(process.argv[2] ?? 20);
const socket = createSocket({ type: 'udp4', reuseAddr: true });
const peers = new Map();
let datagrams = 0;
let unreadable = 0;
socket.on('message', (message, from) => {
  datagrams += 1;
  const packet = parseLinkPacket(message);
  if (!packet) { unreadable += 1; return; }
  const previous = peers.get(packet.nodeId);
  const bpm = packet.timeline?.bpm ?? previous?.bpm ?? null;
  if (!previous || previous.bpm !== bpm || packet.type === 'byebye') console.log(`${new Date().toISOString()}  ${packet.type.padEnd(8)} peer ${packet.nodeId.slice(0, 8)} from ${from.address}  tempo ${bpm ?? 'not announced'}`);
  peers.set(packet.nodeId, { bpm, address: from.address });
});
socket.on('error', (error) => { console.error('probe error:', error.message); process.exit(1); });
socket.bind(LINK_PORT, () => {
  const addresses = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4').map((i) => i.address);
  let joined = 0;
  for (const address of addresses) { try { socket.addMembership(LINK_MULTICAST_ADDRESS, address); joined += 1; } catch { /* interface without multicast */ } }
  console.log(`listening ${seconds} s on ${LINK_MULTICAST_ADDRESS}:${LINK_PORT} (${joined} interface(s)); nothing is sent`);
  setTimeout(() => {
    console.log(`RESULT datagrams ${datagrams}, unreadable ${unreadable}, Link peers ${peers.size}${peers.size ? ` (tempo: ${[...peers.values()].map((p) => p.bpm ?? '?').join(', ')})` : ' — no app was announcing Link'}`);
    socket.close();
  }, seconds * 1000);
});
