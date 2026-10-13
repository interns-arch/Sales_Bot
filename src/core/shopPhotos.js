'use strict';
// THE SHOP PHOTO OF EVERY ACCOUNT REQUEST, KEPT FOR GOOD (founder, 13 Oct:
// "in dashboard customer creation section store shop image download button
// when i need i can download").
//
// The photo used to live only on the open form (form._photo) and in the
// shared media folder, which keeps the newest 300 files and deletes the rest
// — so a shop photo was gone a few weeks later. Each request's photo is now
// saved under DATA_DIR/shop-photos/<WA-id>.<ext>, never pruned. Requests from
// before this keep theirs if the media folder still has it: found once by who
// sent it and when, then copied here.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const dir = () => path.join(config.dataDir, 'shop-photos');
const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };
const safeId = (id) => String(id || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
const ten = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-10);

function existing(id) {
  const s = safeId(id);
  if (!s) return null;
  try {
    const f = fs.readdirSync(dir()).find((x) => x.startsWith(s + '.'));
    return f ? path.join(dir(), f) : null;
  } catch (_) {
    return null;
  }
}

// At the moment a request is filed (core/customerCreate).
function save(id, base64, mime) {
  const s = safeId(id);
  if (!s || !base64) return null;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const ext = EXT[String(mime || '').toLowerCase().split(';')[0]] || 'jpg';
    const file = path.join(dir(), `${s}.${ext}`);
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    return file;
  } catch (_) {
    return null;
  }
}

// Every photo kept from an account form, by the number that sent it — read
// from the chat log once and kept 10 minutes (the dashboard asks per row).
let index = { at: 0, byPhone: null };
function photoIndex() {
  if (index.byPhone && Date.now() - index.at < 10 * 60000) return index.byPhone;
  const byPhone = new Map();
  try {
    for (const l of fs.readFileSync(path.join(config.sharedDir, 'chats.jsonl'), 'utf8').split('\n')) {
      if (!l || l.indexOf('"media"') < 0 || !/shop photo|customer creation/.test(l)) continue;
      let c;
      try {
        c = JSON.parse(l);
      } catch (_) {
        continue;
      }
      if (!c.media || c.kind === 'audio' || !/^image\//.test(String(c.mime || 'image/'))) continue;
      const p = ten(c.phone);
      if (!byPhone.has(p)) byPhone.set(p, []);
      byPhone.get(p).push({ at: Date.parse(c.at || '') || 0, media: c.media, mime: c.mime, keptFor: c.keptFor });
    }
  } catch (_) {
    /* no chat log: nothing to recover */
  }
  index = { at: Date.now(), byPhone };
  return byPhone;
}

// A request from before: the newest shop photo the agent (or the customer,
// opening their own) sent in the three hours before it was filed, if the
// media folder still holds it — copied here so it stays.
function backfill(row) {
  const s = safeId(row && row.id);
  if (!s) return null;
  const phones = [ten(row.agentPhone), ten(row.phone)].filter(Boolean);
  const until = Date.parse(row.requestedAt || '') || 0;
  if (!phones.length || !until) return null;
  const idx = photoIndex();
  let best = null;
  for (const p of phones) {
    for (const c of idx.get(p) || []) {
      if (c.at > until + 5 * 60000 || c.at < until - 3 * 3600000) continue;
      if (!best || (c.keptFor === 'shop photo' && best.keptFor !== 'shop photo') || (c.keptFor === best.keptFor && c.at > best.at)) best = c;
    }
  }
  if (!best) return null;
  const from = path.join(config.sharedDir, 'media', path.basename(best.media));
  if (!fs.existsSync(from)) return null;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const ext = path.extname(from).slice(1) || EXT[String(best.mime || '').toLowerCase()] || 'jpg';
    const to = path.join(dir(), `${s}.${ext}`);
    fs.copyFileSync(from, to);
    return to;
  } catch (_) {
    return null;
  }
}

// -> { file, mime } | null
function find(row) {
  const file = existing(row && row.id) || backfill(row);
  if (!file) return null;
  return { file, mime: MIME[path.extname(file).slice(1).toLowerCase()] || 'image/jpeg' };
}

const has = (row) => Boolean(existing(row && row.id) || backfill(row));

module.exports = { save, find, has, _dir: dir };
