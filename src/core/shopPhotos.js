'use strict';
// THE SHOP PHOTO OF EVERY ACCOUNT REQUEST, KEPT FOR GOOD (founder, 13 Oct:
// "in dashboard customer creation section store shop image download button
// when i need i can download").
//
// The photo used to live only on the open form (form._photo) and in the
// shared media folder, which keeps the newest 300 files and deletes the rest
// — so a shop photo was gone a few weeks later. Each request's photo is now
// saved under DATA_DIR/shop-photos/<WA-id>.<ext> the moment the request is
// filed, never pruned.
//
// EXACT, NEVER GUESSED (founder, 13 Oct: "image of customer shop photo is
// diffrent make sure customer shop photo exact"). A request from before that
// is matched only by its own id: the photo the bot SENT the approver with it,
// captioned "*New customer* — WA-XXXX", is logged with its file. No such
// message, or its file pruned: no photo — never one picked by time or sender
// (the first version did that, and an agent sending several shops' photos got
// the wrong one).
const fs = require('fs');
const path = require('path');
const config = require('../config');

const dir = () => path.join(config.dataDir, 'shop-photos');
const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };
const safeId = (id) => String(id || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
// Saved from the form itself (exact) from this moment on; any file older than
// it was recovered by the old guess and is checked again (verifyOnce).
const SAVED_FROM_FORM_SINCE = Date.parse('2026-10-13T05:57:00Z');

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

// At the moment a request is filed (core/customerCreate): the form's own photo.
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

// The photo each request was SENT to its approver with, by request id —
// read from the chat log once and kept 10 minutes (the dashboard asks per row).
let index = { at: 0, byId: null };
function sentWithRequest() {
  if (index.byId && Date.now() - index.at < 10 * 60000) return index.byId;
  const byId = new Map();
  try {
    for (const l of fs.readFileSync(path.join(config.sharedDir, 'chats.jsonl'), 'utf8').split('\n')) {
      if (!l || l.indexOf('"dir":"out"') < 0 || l.indexOf('"media"') < 0 || l.indexOf('WA-') < 0) continue;
      let c;
      try {
        c = JSON.parse(l);
      } catch (_) {
        continue;
      }
      if (!c.media || !/^image\//.test(String(c.mime || ''))) continue;
      // "[photo] *New customer* — WA-MUWNCY31 …": the request's own summary.
      const m = String(c.text || '').match(/New customer\*?\s*[—-]\s*(WA-[A-Z0-9]+)/i);
      if (!m) continue;
      const id = m[1].toUpperCase();
      if (!byId.has(id)) byId.set(id, { media: c.media, mime: c.mime }); // the first send is the original
    }
  } catch (_) {
    /* no chat log: nothing to recover */
  }
  index = { at: Date.now(), byId };
  return byId;
}

function copyFromMedia(id, sent) {
  const from = path.join(config.sharedDir, 'media', path.basename(sent.media));
  if (!fs.existsSync(from)) return null;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const ext = path.extname(from).slice(1) || EXT[String(sent.mime || '').toLowerCase()] || 'jpg';
    for (const f of fs.readdirSync(dir())) if (f.startsWith(id + '.')) fs.unlinkSync(path.join(dir(), f));
    const to = path.join(dir(), `${id}.${ext}`);
    fs.copyFileSync(from, to);
    return to;
  } catch (_) {
    return null;
  }
}

function backfill(row) {
  const s = safeId(row && row.id);
  if (!s) return null;
  const sent = sentWithRequest().get(s);
  return sent ? copyFromMedia(s, sent) : null;
}

// ONCE: every photo the old guess recovered is matched again by request id —
// replaced by the exact one, or removed when there is none. Photos saved from
// the form (after SAVED_FROM_FORM_SINCE) are exact and stay.
let verified = false;
function verifyOnce() {
  if (verified) return;
  verified = true;
  const marker = path.join(dir(), '.exact-v2');
  try {
    if (fs.existsSync(marker)) return;
    if (!fs.existsSync(dir())) return;
    let fixed = 0;
    let removed = 0;
    for (const f of fs.readdirSync(dir())) {
      if (f.startsWith('.')) continue;
      const file = path.join(dir(), f);
      const id = f.replace(/\.[^.]+$/, '');
      // Filed after the form started saving its own photo: that file is the
      // form's photo, exact. (A file's own time says nothing: the old guess
      // also wrote files after that moment.)
      const asked = require('./approvalLog').forId(id).find((e) => e.event === 'requested');
      if (asked && Date.parse(asked.at) >= SAVED_FROM_FORM_SINCE) continue;
      const sent = sentWithRequest().get(id);
      if (sent && copyFromMedia(id, sent)) fixed++;
      else {
        fs.unlinkSync(file);
        removed++;
      }
    }
    fs.writeFileSync(marker, new Date().toISOString() + ` re-matched by request id: ${fixed} exact, ${removed} removed\n`);
    require('../store').log('dashboard', `shop photos re-matched by request id: ${fixed} exact, ${removed} with no exact photo removed`);
  } catch (_) {
    /* tried again on the next restart */
    verified = false;
  }
}
// -> { file, mime } | null
function find(row) {
  verifyOnce();
  const file = existing(row && row.id) || backfill(row);
  if (!file) return null;
  return { file, mime: MIME[path.extname(file).slice(1).toLowerCase()] || 'image/jpeg' };
}

function has(row) {
  verifyOnce();
  return Boolean(existing(row && row.id) || backfill(row));
}

// The photo just saved for a request, by its id only (no re-match): a shop with no board waiting for its OK.
function savedFor(id) {
  const file = existing(id);
  return file ? { file, mime: MIME[path.extname(file).slice(1).toLowerCase()] || 'image/jpeg' } : null;
}

module.exports = { save, find, has, savedFor, _dir: dir, _reset: () => { index = { at: 0, byId: null }; verified = false; } };
