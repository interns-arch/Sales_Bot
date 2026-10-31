'use strict';
// Every message in and out, per chat — the inbox behind the console.
//
// NOT in state.json: that file is rewritten whole on every save, and a
// transcript only ever grows. This is an append-only JSONL file in SHARED_DIR:
// one short write per message, readable with `tail`, and rotated at 20 MB so
// a busy day can never fill the root disk (which sits at 88% on this host).
//
// Only what a person needs to follow a conversation is kept — who, when,
// which way, and the text. Photos, voice notes and files are recorded as a
// line saying so; the bytes are not copied here.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const MAX_BYTES = 20 * 1024 * 1024;
const TEXT_CAP = 2000;
const TAIL_BYTES = 8 * 1024 * 1024;

// In SHARED_DIR, not DATA_DIR: the data-entry container sends WhatsApp too
// ("naam ye rakhun?"), and each container has its own /data. One shared
// file means the console shows every message, whoever sent it.
function file() {
  return path.join(config.sharedDir, 'chats.jsonl');
}

// The picture the customer actually sent. Without it the console shows an
// empty bubble and nobody can tell WHICH photo the bot could not read.
// Capped: the newest 300 files and 150 MB, oldest deleted first - the root
// disk on this host sits at 88%.
const MEDIA_KEEP = 300;
const MEDIA_MAX_BYTES = 150 * 1024 * 1024;
const EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
};

function mediaDir() {
  return path.join(config.sharedDir, 'media');
}

function prune(dir) {
  const sized = fs
    .readdirSync(dir)
    .sort()
    .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }));
  let total = sized.reduce((s, x) => s + x.size, 0);
  let i = 0;
  while (i < sized.length && (sized.length - i > MEDIA_KEEP || total > MEDIA_MAX_BYTES)) {
    try {
      fs.unlinkSync(path.join(dir, sized[i].f));
      total -= sized[i].size;
    } catch (e) {}
    i++;
  }
}

function keep(buffer, mime) {
  if (!buffer || !buffer.length) return null;
  try {
    const dir = mediaDir();
    fs.mkdirSync(dir, { recursive: true });
    const ext = EXT[String(mime || "").toLowerCase().split(";")[0]] || "bin";
    const name = new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(36).slice(2, 8) + "." + ext;
    fs.writeFileSync(path.join(dir, name), buffer);
    prune(dir);
    return name;
  } catch (e) {
    return null;
  }
}

function digits(v) {
  return String(v == null ? '' : v).replace(/[^0-9]/g, '');
}

function write(entry) {
  try {
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(entry) + '\n');
    const size = fs.statSync(f).size;
    // One old file is kept, so the cost on disk is bounded at about 40 MB.
    if (size > MAX_BYTES) fs.renameSync(f, path.join(path.dirname(f), 'chats.1.jsonl'));
  } catch (e) {
    // A bot must never stop talking because a log line could not be written.
  }
}

function clean(s) {
  return String(s == null ? '' : s).trim().slice(0, TEXT_CAP);
}

function kindOf(m) {
  const t = String((m && m.mediaType) || '').toLowerCase();
  if (t === 'ptt' || t === 'audio' || t === 'voice') return 'voice';
  if (t === 'image' || t === 'photo' || t === 'sticker') return 'photo';
  if (t === 'document') return 'file';
  return 'text';
}

// A message the bot received.
function incoming(bot, m) {
  if (!m) return;
  write({
    at: new Date().toISOString(),
    bot,
    dir: 'in',
    chatId: String(m.chatId || m.from || ''),
    phone: digits(m.from),
    name: clean(m.chatName || ''),
    group: Boolean(m.isGroup || m.whapiGroup || m.sensibotGroup),
    // WHO IN THE GROUP WROTE IT (founder, 28 Oct: the group on the dashboard
    // "as it is in whatsapp chat with who send which msg").
    ...(m.isGroup || m.whapiGroup ? { sender: clean(m.profileName || '') || undefined } : {}),
    kind: kindOf(m),
    // NOT KEPT BY DEFAULT (founder, 6 Oct: "store only customer shop photo,
    // chaque photo, payment screenshot, credit note voice note and there
    // location. dont store there ladger, invoice, order list, voice note of
    // order"). A message that is one of those is kept by the handler that
    // recognises it (keepMedia below), and joined back to this line.
    media: null,
    mime: m.mediaMime || undefined,
    id: m.id || undefined,
    text: clean(m.body),
  });
}

// ONE OF THE KINDS WORTH KEEPING, recognised by its handler: the shop photo
// the account form took, a cheque photo, a payment screenshot, a credit note
// voice note. `label` names it ("shop photo", "cheque", …). Kept once.
const keptIds = new Set();
function keepMedia(m, label) {
  if (!m || !m.mediaBase64) return null;
  if (m.id && keptIds.has(m.id)) return null;
  const name = keep(Buffer.from(m.mediaBase64, 'base64'), m.mediaMime);
  if (!name) return null;
  if (m.id) keptIds.add(m.id);
  write({
    at: new Date().toISOString(),
    bot: 'customer',
    dir: 'in',
    chatId: String(m.chatId || m.from || ''),
    phone: digits(m.from),
    group: Boolean(m.isGroup),
    kind: kindOf(m),
    media: name,
    mime: m.mediaMime || undefined,
    keptFor: String(label || 'kept'),
    ref: m.id || undefined,
    text: '',
  });
  return name;
}

// A message the bot sent. `to` is a chat id or a number, as the transports use.
// `extra.admin`: typed by a person at the shop during a human takeover (core/takeover).
function outgoing(bot, to, text, kind, wamid, media, extra) {
  write({
    at: new Date().toISOString(),
    bot,
    dir: 'out',
    chatId: String(to || ''),
    phone: digits(to),
    group: String(to || '').indexOf('@g.us') >= 0,
    kind: kind || 'text',
    // What the bot sends (ledgers, invoices, QR codes, product photos, the
    // photos it forwards) is not kept: the originals worth keeping are kept
    // when they come in (keepMedia).
    media: null,
    mime: (media && media.mime) || undefined,
    text: clean(text),
    wamid: wamid && typeof wamid === 'string' ? wamid : undefined,
    ...(extra && extra.admin ? { sender: 'admin', admin: String(extra.admin).slice(0, 40) } : {}),
  });
}

// A Whapi group message that never passes through a transport: a voice note,
// video, location or sticker the bot does not read, something typed on the
// group phone itself, or a post the bot made straight to Whapi (the
// collection group, a new group's greeting). Same chat as the bot's own
// messages in that group ("wag-<id>@whapi").
function groupMessage({ group, dir = 'in', kind = 'text', text = '', sender = '', senderName = '', id, admin } = {}) {
  const g = digits(group);
  if (!g) return;
  write({
    at: new Date().toISOString(),
    bot: 'customer',
    dir,
    chatId: `wag-${g}@whapi`,
    phone: dir === 'in' ? digits(sender) : g,
    group: true,
    ...(dir === 'in' ? { sender: clean(senderName) || undefined } : {}),
    kind,
    media: null,
    id: dir === 'in' && id ? String(id) : undefined,
    wamid: dir === 'out' && id && typeof id === 'string' ? id : undefined,
    text: clean(text),
    ...(admin ? { sender: 'admin', admin: String(admin).slice(0, 40) } : {}),
  });
}

// Why the bot did what it did, for the question a person asks later ("why
// did it not read my photo?"). Shown as a grey line in the console thread.
function note(bot, chatId, phone, text) {
  write({
    at: new Date().toISOString(),
    bot,
    dir: 'note',
    chatId: String(chatId || ""),
    phone: digits(phone || chatId),
    kind: 'note',
    text: clean(text),
  });
}

function oldFile() {
  return path.join(config.sharedDir, 'chats.1.jsonl');
}

// The last `bytes` of one file, as lines (the first, half a line, dropped).
function linesOf(f, bytes) {
  let fd = null;
  try {
    const size = fs.statSync(f).size;
    const start = bytes == null ? 0 : Math.max(0, size - bytes);
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return lines;
  } catch (e) {
    return []; // no file yet
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (e) {}
    }
  }
}

function sizeOf(f) {
  try {
    return fs.statSync(f).size;
  } catch (e) {
    return 0;
  }
}

function parsed(lines) {
  const out = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch (e) {
      // a torn line, from a write that was interrupted
    }
  }
  // A kept photo / voice note joins the message it came with (keepMedia).
  const byId = new Map();
  for (const e of out) if (e.dir === 'in' && e.id && !e.keptFor) byId.set(e.id, e);
  return out.filter((e) => {
    if (!e.keptFor || !e.ref || !byId.has(e.ref)) return true;
    const orig = byId.get(e.ref);
    orig.media = e.media;
    orig.keptFor = e.keptFor;
    return false;
  });
}

// The last stretch of the log, parsed. Reading the tail keeps the console
// fast however long the day has been. Just after the file rotates the new
// one is nearly empty, so the stretch goes on into the old one (founder,
// 31 Oct: "chat log in dashboard don't have complete chat log").
function tail(bytes = TAIL_BYTES) {
  const now = sizeOf(file());
  const before = now < bytes ? linesOf(oldFile(), bytes - now) : [];
  return parsed(before.concat(linesOf(file(), bytes)));
}

// A group is ONE chat, whoever in it wrote (its id, never the sender's number).
function keyOf(e) {
  const c = String(e.chatId || '');
  if (e.group || /@g\.us|@whapi|@sensibot/.test(c)) return c.replace(/~\d+$/, '');
  return e.phone || c || '';
}

// One row per conversation, newest first.
function chats({ limit = 1000 } = {}) {
  const byKey = new Map();
  for (const e of tail()) {
    const key = keyOf(e);
    if (!key || e.dir === 'note') continue; // a note is not a message in the list
    const c = byKey.get(key) || { key, phone: e.phone || '', chatId: e.chatId || '', name: '', group: false, count: 0, inCount: 0, at: e.at, last: '', lastDir: '' };
    c.count++;
    if (e.dir === 'in') c.inCount++;
    if (e.name) c.name = e.name;
    if (e.group) c.group = true;
    if (!c.chatId && e.chatId) c.chatId = e.chatId;
    c.at = e.at;
    c.last = e.kind === 'text' ? e.text : '[' + e.kind + '] ' + e.text;
    c.lastDir = e.dir;
    byKey.set(key, c);
  }
  return [...byKey.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

// One conversation, oldest first — the way a chat reads. The WHOLE log, both
// files, not only the tail: a chat quiet for a few days lost its start.
// Lines that cannot be about it are skipped before they are parsed.
function messages(id, { limit = 3000 } = {}) {
  const want = digits(id) || String(id || '');
  const needles = [want, String(id || '')].filter(Boolean);
  const lines = linesOf(oldFile()).concat(linesOf(file())).filter((l) => needles.some((n) => l.includes(n)));
  const rows = parsed(lines).filter((e) => keyOf(e) === want || e.chatId === String(id) || (e.phone && e.phone === want));
  return rows.slice(-limit);
}

module.exports = { incoming, outgoing, groupMessage, note, chats, messages, keepMedia, _file: file, _tail: tail, _mediaDir: mediaDir };
