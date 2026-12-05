'use strict';
// NO TEMPLATES: A MESSAGE TO A CLOSED CHAT WAITS FOR THEIR NEXT MESSAGE (founder, 30 Nov: "stop sending template and
// bot store the msg in queue for 30 days and only he send hi then bot send all msg which is in queue").
//
// WhatsApp delivers a plain message only within 24 hours of the person's last message to us; outside it the bot used
// to send a paid template first (order_update / invoice_pdf, ~135 a day in late Nov). Now no template goes: anything
// the bot sends a number whose chat is closed (core/escalation.windowOpen) is kept here — text, approval card, choice
// list, file or photo — for 7 days, and when they next write (their "hi", or anything), it all goes, oldest first,
// before the bot answers them (bots/customerBot, right after noteInbound). Groups never wait (no 24-hour rule there).
//
//   enabled()                          HOLD_OUTSIDE_WINDOW=off in .env turns it off
//   hold(botKey, to, item)             -> 'held:<id>' — the transport's send returns this instead of a WhatsApp id
//   flush(transport, to)               -> how many went
//   count(to), list()
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const store = require('../store');

const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // founder, 30 Nov: "hold the msg of 7 days" (was 30)
const MAX_PER_NUMBER = 200;
const file = () => path.join(config.dataDir, 'held-messages.json');
const filesDir = () => path.join(config.dataDir, 'held-files');
let cache = null; // { [phone]: [item] }

const enabled = () => !/^off$/i.test(String(process.env.HOLD_OUTSIDE_WINDOW || '').trim());

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(file(), 'utf8')) || {};
  } catch (_) {
    cache = {};
  }
  prune();
  return cache;
}
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(cache));
  fs.renameSync(file() + '.tmp', file());
}
function dropFile(it) {
  if (it && it.file) fs.rmSync(path.join(filesDir(), path.basename(it.file)), { force: true });
}
// Older than 7 days: gone, with its file.
function prune(now = Date.now()) {
  const c = cache || {};
  let n = 0;
  for (const [p, list] of Object.entries(c)) {
    const keep = (list || []).filter((it) => {
      if (now - (it.at || 0) <= KEEP_MS) return true;
      dropFile(it);
      n++;
      return false;
    });
    if (keep.length) c[p] = keep;
    else delete c[p];
  }
  if (n) {
    store.log('held', `${n} kept message(s) older than 7 days dropped`);
    save();
  }
  return n;
}

// item: { kind: 'text', text } | { kind: 'choices', text, choices, button } | { kind: 'approval', text, requestId,
// titles } | { kind: 'document', buffer, filename, mime, caption } | { kind: 'media', buffer, mime, caption, mediaKind }
function hold(botKey, to, item) {
  const c = load();
  const p = store.normPhone(to);
  const list = c[p] || (c[p] = []);
  // The same words already waiting (a daily report, a reminder): kept once, the newest.
  if (item.kind === 'text') {
    const i = list.findIndex((x) => x.kind === 'text' && x.text === item.text);
    if (i >= 0) {
      const [old] = list.splice(i, 1);
      store.log('held', `${p}: same message already kept — moved to the end`);
      old.at = Date.now();
      list.push(old);
      save();
      return 'held:' + old.id;
    }
  }
  const id = crypto.randomBytes(5).toString('hex');
  const it = { id, at: Date.now(), bot: botKey || null, kind: item.kind };
  for (const k of ['text', 'choices', 'button', 'requestId', 'titles', 'filename', 'mime', 'caption', 'mediaKind']) if (item[k] != null) it[k] = item[k];
  if (item.buffer) {
    fs.mkdirSync(filesDir(), { recursive: true });
    it.file = id + '.bin';
    fs.writeFileSync(path.join(filesDir(), it.file), item.buffer);
  }
  list.push(it);
  while (list.length > MAX_PER_NUMBER) dropFile(list.shift());
  save();
  const what = it.kind === 'document' ? '📄 ' + (it.filename || 'file') : it.kind === 'media' ? '📷 ' + (it.mediaKind || 'photo') : String(it.text || '').slice(0, 100).replace(/\n/g, ' | ');
  store.log(botKey || 'held', `held -> ${p} (chat closed, goes when they write; ${list.length} waiting): ${what}`);
  return 'held:' + id;
}

const count = (to) => ((load()[store.normPhone(to)] || []).length);
const list = () => Object.entries(load()).map(([phone, items]) => ({ phone, count: items.length, oldest: items[0] && items[0].at }));

const stamp = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const flushing = new Set();

// They wrote: everything kept for them goes now, oldest first. One that will not go stays for the next time.
async function flush(transport, to) {
  const p = store.normPhone(to);
  if (!p || flushing.has(p)) return 0;
  const c = load();
  const items = c[p];
  if (!items || !items.length) return 0;
  flushing.add(p);
  delete c[p];
  save();
  let sent = 0;
  const back = [];
  try {
    if (items.length > 1) await transport.sendText(p, `📬 ${items.length} messages kept for you while the chat was closed:`).catch(() => null);
    for (const it of items) {
      // When it was meant to go, if not just now.
      const when = Date.now() - it.at > 60 * 60 * 1000 ? `🕒 ${stamp(it.at)}\n` : '';
      try {
        if (it.kind === 'text') await transport.sendText(p, when + it.text);
        else if (it.kind === 'choices') await transport.sendChoices(p, when + it.text, it.choices, { button: it.button || 'Choose' });
        else if (it.kind === 'approval') await transport.sendApproval(p, when + it.text, it.requestId, it.titles || null);
        else {
          const buf = fs.readFileSync(path.join(filesDir(), path.basename(it.file)));
          if (it.kind === 'document') await transport.sendDocument(p + '@cloud', buf, it.filename, it.mime, it.caption ? when + it.caption : when.trim() || null);
          else await transport.sendMedia(p + '@cloud', buf, it.mime, it.caption ? when + it.caption : null, it.mediaKind);
          dropFile(it);
        }
        sent++;
      } catch (e) {
        if (it.file && !fs.existsSync(path.join(filesDir(), path.basename(it.file)))) continue; // its file is gone
        back.push(it);
        store.log('held', `${p}: a kept message did not go (${String((e && e.message) || e).slice(0, 100)}) — kept for next time`);
      }
    }
  } finally {
    if (back.length) {
      const now = load();
      now[p] = [...back, ...(now[p] || [])];
      save();
    }
    flushing.delete(p);
  }
  store.log('held', `${p} wrote — ${sent} kept message(s) sent${back.length ? `, ${back.length} still waiting` : ''}`);
  return sent;
}

let timer = null;
function start() {
  load();
  if (timer) return;
  timer = setInterval(() => prune(), 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = { enabled, hold, flush, count, list, prune, start, _reset: () => { cache = null; } };
