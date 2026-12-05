'use strict';
// A VOICE NOTE RECORDED IN THE DASHBOARD, AS WHATSAPP WANTS IT (founder, 5 Dec: "on ai takeover add option to send
// photo, file, voice note in group like whatsapp do"). A browser records Opus inside WebM (Chrome, Edge) or Ogg
// (Firefox); a WhatsApp voice note is Opus inside Ogg. The sound is the same, only the box differs, so it is moved
// from one box to the other here — no re-encoding, no ffmpeg (not in the image on purpose).
//
// toOgg(buffer) -> Ogg Opus buffer. Ogg in: returned as it is. Anything else: throws.

const IDS = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  CodecPrivate: 0x63a2,
  Cluster: 0x1f43b675,
  BlockGroup: 0xa0,
  Block: 0xa1,
  SimpleBlock: 0xa3,
};
const MASTERS = new Set([IDS.Segment, IDS.Tracks, IDS.TrackEntry, IDS.Cluster, IDS.BlockGroup]);

// An EBML variable-length number at `pos`. keepMarker: element ids keep their length bit.
function vint(buf, pos, keepMarker) {
  const first = buf[pos];
  if (first === undefined) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = value === (0xff >> len);
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

// The Opus header and packets inside a WebM recording.
function readWebm(buf) {
  let head = null;
  const packets = [];
  let pos = 0;
  while (pos < buf.length) {
    const id = vint(buf, pos, true);
    if (!id) break;
    const size = vint(buf, pos + id.len, false);
    if (!size) break;
    const start = pos + id.len + size.len;
    if (MASTERS.has(id.value) || (size.unknown && id.value !== IDS.EBML)) {
      pos = start; // look inside
      continue;
    }
    const end = Math.min(buf.length, start + size.value);
    if (id.value === IDS.CodecPrivate) head = buf.subarray(start, end);
    else if (id.value === IDS.SimpleBlock || id.value === IDS.Block) {
      const track = vint(buf, start, false);
      const flags = buf[start + track.len + 2];
      if (track && ((flags >> 1) & 3) === 0) packets.push(buf.subarray(start + track.len + 3, end)); // no lacing (as browsers write it)
    }
    pos = end;
  }
  return { head, packets };
}

// How many 48 kHz samples an Opus packet holds (RFC 6716, 3.1).
function samplesOf(p) {
  if (!p || !p.length) return 0;
  const toc = p[0];
  const config = toc >> 3;
  const ms = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const code = toc & 3;
  const frames = code === 0 ? 1 : code < 3 ? 2 : p.length > 1 ? p[1] & 0x3f : 1;
  return Math.round(ms * 48 * frames);
}

// Ogg's CRC-32 (polynomial 0x04C11DB7, not reflected).
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();
function crc(buf) {
  let c = 0;
  for (let i = 0; i < buf.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  return c >>> 0;
}

// One page holding one packet.
function page(packet, { granule, serial, seq, bos = false, eos = false }) {
  const lacing = [];
  let left = packet.length;
  while (left >= 255) {
    lacing.push(255);
    left -= 255;
  }
  lacing.push(left);
  if (lacing.length > 255) throw new Error('voice packet too large');
  const h = Buffer.alloc(27 + lacing.length);
  h.write('OggS', 0, 'ascii');
  h[4] = 0;
  h[5] = (bos ? 2 : 0) | (eos ? 4 : 0);
  h.writeBigInt64LE(BigInt(granule), 6);
  h.writeUInt32LE(serial >>> 0, 14);
  h.writeUInt32LE(seq >>> 0, 18);
  h.writeUInt32LE(0, 22);
  h[26] = lacing.length;
  lacing.forEach((n, i) => (h[27 + i] = n));
  const out = Buffer.concat([h, packet]);
  out.writeUInt32LE(crc(out), 22);
  return out;
}

function opusHead(channels = 1) {
  const b = Buffer.alloc(19);
  b.write('OpusHead', 0, 'ascii');
  b[8] = 1;
  b[9] = channels;
  b.writeUInt16LE(312, 10);
  b.writeUInt32LE(48000, 12);
  return b;
}
function opusTags() {
  const vendor = Buffer.from('cartrends-autoflow', 'ascii');
  const b = Buffer.alloc(8 + 4 + vendor.length + 4);
  b.write('OpusTags', 0, 'ascii');
  b.writeUInt32LE(vendor.length, 8);
  vendor.copy(b, 12);
  return b;
}

function toOgg(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return buf;
  if (buf.readUInt32BE(0) !== IDS.EBML) throw new Error('not a recording this can read (WebM or Ogg)');
  const { head, packets } = readWebm(buf);
  if (!packets.length) throw new Error('the recording has no sound in it');
  const header = head && head.subarray(0, 8).toString('ascii') === 'OpusHead' ? Buffer.from(head) : opusHead();
  const serial = (Date.now() ^ 0x5a5a5a5a) >>> 0;
  const pages = [page(header, { granule: 0, serial, seq: 0, bos: true }), page(opusTags(), { granule: 0, serial, seq: 1 })];
  let granule = 0;
  packets.forEach((p, i) => {
    granule += samplesOf(p);
    pages.push(page(Buffer.from(p), { granule, serial, seq: i + 2, eos: i === packets.length - 1 }));
  });
  return Buffer.concat(pages);
}

// Seconds of sound in an Ogg Opus buffer (its last granule, less the pre-skip).
function seconds(ogg) {
  let last = 0;
  for (let i = ogg.length - 27; i >= 0; i--) {
    if (ogg[i] === 0x4f && ogg.subarray(i, i + 4).toString('ascii') === 'OggS') {
      last = Number(ogg.readBigInt64LE(i + 6));
      break;
    }
  }
  return Math.max(0, (last - 312) / 48000);
}

module.exports = { toOgg, seconds, _samplesOf: samplesOf, _crc: crc, _readWebm: readWebm };
