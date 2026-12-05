// Reads Ableton Link discovery datagrams. Layout taken from the Ableton/link sources (GPL-2.0-or-later; no code copied):
// discovery/v1/Messages.hpp, discovery/Payload.hpp, discovery/IpInterface.hpp, link/Timeline.hpp, Tempo.hpp, Beats.hpp.
export const LINK_MULTICAST_ADDRESS = '224.76.78.75';
export const LINK_PORT = 20808;
const PROTOCOL_HEADER = Buffer.from([0x5f, 0x61, 0x73, 0x64, 0x70, 0x5f, 0x76, 0x01]); // "_asdp_v" 0x01
export const MESSAGE_TYPES = { 1: 'alive', 2: 'response', 3: 'byebye' };
const NODE_ID_BYTES = 8; // not stated in the files read; a packet is accepted only if the payload then parses exactly
const TIMELINE_KEY = 0x746d6c6e; // 'tmln'

/** Returns null for anything that is not a well-formed Link discovery message. Never throws on hostile input. */
export function parseLinkPacket(buffer) {
  const start = PROTOCOL_HEADER.length + 4 + NODE_ID_BYTES;
  if (buffer.length < start || !buffer.subarray(0, PROTOCOL_HEADER.length).equals(PROTOCOL_HEADER)) return null;
  const type = MESSAGE_TYPES[buffer.readUInt8(8)];
  if (!type) return null;
  const nodeId = buffer.subarray(12, start).toString('hex');
  let timeline = null;
  let offset = start;
  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) return null;
    const key = buffer.readUInt32BE(offset);
    const size = buffer.readUInt32BE(offset + 4);
    offset += 8;
    if (offset + size > buffer.length) return null;
    if (key === TIMELINE_KEY && size === 24) {
      const microsPerBeat = Number(buffer.readBigInt64BE(offset));
      if (microsPerBeat > 0) {
        timeline = { bpm: Math.round((60e6 / microsPerBeat) * 1000) / 1000, beatOriginMicroBeats: buffer.readBigInt64BE(offset + 8).toString(), timeOriginMicros: buffer.readBigInt64BE(offset + 16).toString() };
      }
    }
    offset += size;
  }
  return { type, ttl: buffer.readUInt8(9), groupId: buffer.readUInt16BE(10), nodeId, timeline };
}
