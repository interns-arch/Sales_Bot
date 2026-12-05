#!/usr/bin/env node
'use strict';
// PHOTO, VIDEO, FILE AND VOICE NOTE BY HAND FROM THE DASHBOARD (founder, 5 Dec). Offline: the WhatsApp line is a
// stand-in that records what it was asked to send.   node scripts/test-send-media.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-sendmedia-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, {
  DATA_DIR: scratch,
  SHARED_DIR: scratch,
  CONSOLE_PORT: String(37000 + (process.pid % 900)),
  DASHBOARD_PORT: '',
  DASHBOARD_KEY: 'dash-key-for-test',
  SUPER_ADMIN_KEY: 'super-key-for-test',
  WHAPI_TOKEN: '',
  DEALER_PORTAL_BASE_URL: '',
  GEMINI_API_KEY: '',
  DATABASE_URL: '',
  WA_CLOUD_TOKEN: '',
});
process.env.PORT = process.env.CONSOLE_PORT;

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };

// A WebM as Chrome records it: EBML header, Segment and Cluster of unknown size, OpusHead, 50 packets of 20 ms.
function ebml(id, payload, unknown = false) {
  const idBytes = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) idBytes.unshift(v & 0xff);
  const size = unknown ? Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) : (() => { const b = Buffer.alloc(8); b[0] = 0x01; b.writeUIntBE(payload.length, 2, 6); return b; })();
  return Buffer.concat([Buffer.from(idBytes), size, payload]);
}
function chromeWebm(packets) {
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'ascii'); head[8] = 1; head[9] = 1; head.writeUInt16LE(312, 10); head.writeUInt32LE(48000, 12);
  const track = ebml(0xae, Buffer.concat([ebml(0xd7, Buffer.from([1])), ebml(0x86, Buffer.from('A_OPUS')), ebml(0x63a2, head)]));
  const blocks = packets.map((p, i) => ebml(0xa3, Buffer.concat([Buffer.from([0x81]), Buffer.from([0, i & 0xff]), Buffer.from([0x80]), p])));
  const cluster = ebml(0x1f43b675, Buffer.concat([ebml(0xe7, Buffer.from([0])), ...blocks]), true);
  return Buffer.concat([ebml(0x1a45dfa3, ebml(0x4282, Buffer.from('webm'))), ebml(0x18538067, Buffer.concat([ebml(0x1654ae6b, track), cluster]), true)]);
}

(async () => {
  // 1. The box: WebM in, a valid Ogg Opus out.
  const ogg = require('../src/core/oggOpus');
  const packets = Array.from({ length: 50 }, (_, i) => Buffer.from([0xfc, i, 1, 2, 3, 4, 5]));
  const out = ogg.toOgg(chromeWebm(packets));
  const pages = [];
  for (let i = 0; i < out.length;) {
    if (out.subarray(i, i + 4).toString() !== 'OggS') break;
    const n = out[i + 26];
    const len = 27 + n + [...out.subarray(i + 27, i + 27 + n)].reduce((a, b) => a + b, 0);
    const pg = Buffer.from(out.subarray(i, i + len));
    const stored = pg.readUInt32LE(22);
    pg.writeUInt32LE(0, 22);
    pages.push({ flags: pg[5], granule: Number(pg.readBigInt64LE(6)), crcOk: ogg._crc(pg) === stored, body: pg.subarray(27 + n) });
    i += len;
  }
  check('Ogg: OpusHead first (BOS), OpusTags, then 50 sound pages, the last EOS', pages.length === 52 && pages[0].flags === 2 && pages[0].body.subarray(0, 8).toString() === 'OpusHead' && pages[1].body.subarray(0, 8).toString() === 'OpusTags' && pages[51].flags === 4, pages.map((p) => p.flags));
  check('...every page\'s checksum right', pages.every((p) => p.crcOk));
  check('...the sound unchanged, packet for packet', pages.slice(2).every((p, i) => p.body.equals(packets[i])));
  check('...1 second long (50 × 20 ms)', pages[51].granule === 48000 && Math.abs(ogg.seconds(out) - (48000 - 312) / 48000) < 0.001, pages[51].granule);
  check('an Ogg recording (Firefox) goes as it is', ogg.toOgg(out) === out || ogg.toOgg(out).equals(out));
  let threw = null;
  try { ogg.toOgg(Buffer.from('not audio at all')); } catch (e) { threw = e.message; }
  check('not a recording: refused, with a reason', /not a recording/.test(threw || ''), threw);

  // 2. The route.
  const sent = [];
  const transport = {
    mode: 'CLOUD',
    status: () => ({}),
    sendImage: async (to, buf, mime, caption) => (sent.push({ how: 'image', to, mime, caption, size: buf.length }), 'id-img'),
    sendMedia: async (to, buf, mime, caption, kind) => (sent.push({ how: 'media', to, mime, caption, kind, buf }), 'id-media'),
    sendDocument: async (to, buf, name, mime, caption) => (sent.push({ how: 'doc', to, name, mime, caption }), 'id-doc'),
  };
  require('../src/console/server').start({ customer: { transport } });
  await new Promise((r) => setTimeout(r, 400));
  const takeover = require('../src/core/takeover');
  const G = 'wag-120363000000000099@whapi';
  const P = '919800000002@cloud';
  const base = `http://127.0.0.1:${process.env.CONSOLE_PORT}`;
  const call = async (chat, body, key = 'super-key-for-test') => {
    const r = await fetch(`${base}/api/chats/${encodeURIComponent(chat)}/send-media`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
  let r = await call(G, { kind: 'photo', mime: 'image/jpeg', data: jpg, by: 'Prateek' });
  check('takeover off: refused, nothing sent', r.status === 409 && !sent.length, r);
  takeover.set(G, true, { by: 'Prateek', until: null });
  r = await call(G, { kind: 'photo', mime: 'image/jpeg', data: jpg, by: 'Ronak' }, 'dash-key-for-test');
  check('a group, not Super Admin: refused', r.status === 403 && !sent.length, r);
  r = await call(G, { kind: 'photo', mime: 'image/jpeg', data: jpg, caption: 'ye wala part', by: 'Prateek' });
  check('Super Admin, photo with caption: sent as a photo', r.status === 200 && sent[0].how === 'image' && sent[0].caption === 'ye wala part' && sent[0].to === G, { r, sent });
  r = await call(G, { kind: 'file', name: 'Rate list.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4').toString('base64'), by: 'Prateek' });
  check('a file keeps its name', r.status === 200 && sent[1].how === 'doc' && sent[1].name === 'Rate list.pdf', sent[1]);
  r = await call(G, { kind: 'video', mime: 'video/mp4', data: Buffer.from('....ftypmp42').toString('base64'), by: 'Prateek' });
  check('a video goes as a video', r.status === 200 && sent[2].kind === 'video', sent[2]);
  r = await call(G, { kind: 'voice', mime: 'audio/webm;codecs=opus', data: chromeWebm(packets).toString('base64'), by: 'Prateek' });
  check('a voice note (WebM from Chrome): sent as an Ogg voice note', r.status === 200 && sent[3].kind === 'voice' && /audio\/ogg/.test(sent[3].mime) && sent[3].buf.subarray(0, 4).toString() === 'OggS', { r, s: sent[3] && { kind: sent[3].kind, mime: sent[3].mime } });
  r = await call(G, { kind: 'voice', mime: 'audio/webm', data: Buffer.from('garbage').toString('base64'), by: 'Prateek' });
  check('a broken recording: refused with a reason, nothing sent', r.status === 400 && /could not be read/.test(r.body.error) && sent.length === 4, r);
  r = await call(G, { kind: 'photo', mime: 'image/heic', data: jpg, by: 'Prateek' });
  check('a HEIC photo: "send it as a file"', r.status === 400 && /as a file/.test(r.body.error), r);
  r = await call(G, { kind: 'photo', mime: 'image/jpeg', data: Buffer.alloc(17 * 1024 * 1024).toString('base64'), by: 'Prateek' });
  check('over 16 MB: refused', r.status === 413, r.status);
  r = await call(G, { kind: 'photo', mime: 'image/jpeg', data: jpg });
  check('no name: refused', r.status === 400 && sent.length === 4, r);
  takeover.set(P, true, { by: 'Prateek', until: null });
  r = await call(P, { kind: 'photo', mime: 'image/png', data: jpg, by: 'Ronak' }, 'dash-key-for-test');
  check('a one-to-one chat in takeover: an admin may send a photo', r.status === 200 && sent[4].to === P, { r, s: sent[4] });

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
