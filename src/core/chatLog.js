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
// A whole cart or list fits (31 Oct: a 9-line cart was cut at 2,000 and the dashboard showed half of it).
const TEXT_CAP = 8000;
const TAIL_BYTES = 8 * 1024 * 1024;

// In SHARED_DIR, not DATA_DIR: the data-entry container sends WhatsApp too
// ("naam ye rakhun?"), and each container has its own /data. One shared
// file means the console shows every message, whoever sent it.
function file() {
  return path.join(config.sharedDir, 'chats.jsonl');
}

// EVERY PHOTO, VOICE NOTE AND FILE, IN AND OUT (founder, 5 Nov: "in dashboard make all media
// show"; before that only a few kinds were kept, and the newest 300 files). Capped at 8 GB,
// oldest deleted first: about 400 MB a week, with 20 GB free on this host.
const MEDIA_MAX_BYTES = 8 * 1024 * 1024 * 1024;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPrune = 0;
const EXT = {
  'image/gif': 'gif',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'text/csv': 'csv',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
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
  while (i < sized.length && total > MEDIA_MAX_BYTES) {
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
    if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
      lastPrune = Date.now();
      prune(dir);
    }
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
    // NOTHING IS THROWN AWAY (founder, 31 Oct: "complete history of chat from
    // day one"): the file before is gzipped into archive/ first, then this one
    // takes its place. About 2 MB a month on disk.
    if (size > MAX_BYTES) {
      archive();
      fs.renameSync(f, oldFile());
    }
  } catch (e) {
    // A bot must never stop talking because a log line could not be written.
  }
  toDb(entry, 'live');
}

function archive() {
  const old = oldFile();
  if (!fs.existsSync(old)) return;
  const dir = path.join(config.sharedDir, 'archive');
  fs.mkdirSync(dir, { recursive: true });
  const name = 'chats-' + new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl.gz';
  fs.writeFileSync(path.join(dir, name), require('zlib').gzipSync(fs.readFileSync(old)));
  fs.unlinkSync(old);
}

// EVERY MESSAGE ALSO GOES TO POSTGRES (bot_chat_messages, migrations/010):
// the dashboard reads a chat's whole history, and the list of every chat
// ever, from there. Batched; with the database down the file still has it,
// and scripts/import-chat-history.js puts it in later (the same message
// always gets the same key, so nothing goes in twice).
const crypto = require('crypto');
const db = () => require('./kb/db');
let pending = [];
let flushTimer = null;
let tableReady = false;
function uniqOf(e) {
  return crypto.createHash('sha1').update([e.at, e.chatId, e.dir, e.text, e.media || '', e.keptFor || '', e.ref || ''].join('|')).digest('hex');
}
async function ensureTable() {
  if (tableReady) return true;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_chat_messages (
       uniq      text PRIMARY KEY,
       at        timestamptz NOT NULL,
       chat_key  text NOT NULL,
       dir       text NOT NULL,
       source    text NOT NULL DEFAULT 'live',
       e         jsonb NOT NULL
     );
     CREATE INDEX IF NOT EXISTS bot_chat_messages_chat ON bot_chat_messages (chat_key, at);
     CREATE INDEX IF NOT EXISTS bot_chat_messages_at ON bot_chat_messages (at);`,
    undefined,
  );
  tableReady = Boolean(r);
  return tableReady;
}
function toDb(entry, source) {
  if (!entry || !entry.at || !db().configured()) return;
  const key = keyOf(entry);
  if (!key) return;
  pending.push({ uniq: uniqOf(entry), at: entry.at, key, dir: entry.dir, source, e: entry });
  if (!flushTimer) {
    flushTimer = setTimeout(() => flush().catch(() => {}), 2000);
    if (flushTimer.unref) flushTimer.unref();
  }
}
async function flush() {
  flushTimer = null;
  const rows = pending.splice(0, 500);
  if (!rows.length) return 0;
  if (pending.length && !flushTimer) {
    flushTimer = setTimeout(() => flush().catch(() => {}), 200);
    if (flushTimer.unref) flushTimer.unref();
  }
  if (!(await ensureTable())) return 0;
  const vals = [];
  const params = [];
  rows.forEach((r, i) => {
    vals.push(`($${i * 6 + 1}, $${i * 6 + 2}, $${i * 6 + 3}, $${i * 6 + 4}, $${i * 6 + 5}, $${i * 6 + 6})`);
    params.push(r.uniq, r.at, r.key, r.dir, r.source, JSON.stringify(r.e));
  });
  const res = await db().query(`INSERT INTO bot_chat_messages (uniq, at, chat_key, dir, source, e) VALUES ${vals.join(', ')} ON CONFLICT (uniq) DO NOTHING`, params);
  return res ? res.rowCount : 0;
}
// THE FILE, FOLLOWED: the data-entry container writes to the same file
// (SHARED_DIR) and not to the table, and a message written while the
// database was down is only in the file. Once a minute the lines added since
// go in too; the same message has the same key, so one already there is not
// added twice. At boot it starts TAIL_BYTES back, for what came in while the
// bot was down.
let syncAt = null;
function readRange(f, from, to) {
  if (to <= from) return { lines: [], used: 0 };
  let fd = null;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(to - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { lines: [], used: 0 }; // half a line: next time
    return { lines: buf.subarray(0, end).toString('utf8').split('\n'), used: end + 1 };
  } catch (e) {
    return { lines: [], used: 0 };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (e) {}
    }
  }
}
function syncFile() {
  const size = sizeOf(file());
  let lines = [];
  if (syncAt == null) syncAt = Math.max(0, size - TAIL_BYTES);
  else if (size < syncAt) {
    // It was rotated: the end of the old file first, then the new one from the start.
    lines = readRange(oldFile(), syncAt, sizeOf(oldFile())).lines;
    syncAt = 0;
  }
  const got = readRange(file(), syncAt, size);
  syncAt += got.used;
  for (const l of lines.concat(got.lines)) {
    if (!l.trim()) continue;
    try {
      toDb(JSON.parse(l), 'file');
    } catch (e) {
      // a torn line
    }
  }
}
function startSync() {
  if (!db().configured()) return;
  const step = () => {
    try {
      syncFile();
    } catch (e) {
      // the file is a record, never a gate
    }
  };
  const first = setTimeout(step, 5000);
  const every = setInterval(step, 60 * 1000);
  if (first.unref) first.unref();
  if (every.unref) every.unref();
}

// Everything queued, now (scripts/import-chat-history.js). -> rows added.
async function drain() {
  let added = 0;
  while (pending.length) {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!(await ensureTable())) throw new Error('bot_chat_messages could not be reached');
    added += await flush();
  }
  clearTimeout(flushTimer);
  flushTimer = null;
  return added;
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

// The conversation engine (core/convo) hears every message too. Never in the log's way.
function toEngine(fn) {
  try {
    fn(require('./convo/engine'));
  } catch (_) {
    /* the log is what matters here */
  }
}

// A message the bot received.
function incoming(bot, m) {
  if (!m) return;
  toEngine((engine) => engine.incoming(m));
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
    // Kept, whatever it is (founder, 5 Nov; until then only the kinds of 6 Oct). A handler that
    // recognises it still labels it (keepMedia below).
    media: keptOnArrival(m),
    mime: m.mediaMime || undefined,
    id: m.id || undefined,
    text: clean(m.body),
  });
}

// ONE OF THE KINDS WORTH KEEPING, recognised by its handler: the shop photo
// the account form took, a cheque photo, a payment screenshot, a credit note
// voice note. `label` names it ("shop photo", "cheque", …). Kept once.
const keptIds = new Map(); // message id -> its file
const labelled = new Set();
function rememberKept(id, name) {
  keptIds.set(id, name);
  if (keptIds.size > 5000) keptIds.delete(keptIds.keys().next().value);
}
function keepMedia(m, label) {
  if (!m || !m.mediaBase64) return null;
  if (m.id && labelled.has(m.id)) return null;
  const name = (m.id && keptIds.get(m.id)) || keep(Buffer.from(m.mediaBase64, 'base64'), m.mediaMime);
  if (!name) return null;
  if (m.id) {
    rememberKept(m.id, name);
    labelled.add(m.id);
    if (labelled.size > 5000) labelled.delete(labelled.values().next().value);
  }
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

function keptOnArrival(m) {
  if (!m || !m.mediaBase64) return null;
  const name = keep(Buffer.from(m.mediaBase64, 'base64'), m.mediaMime);
  if (name && m.id) rememberKept(m.id, name);
  return name;
}

// A message the bot sent. `to` is a chat id or a number, as the transports use.
// `extra.admin`: typed by a person at the shop during a human takeover (core/takeover).
function outgoing(bot, to, text, kind, wamid, media, extra) {
  toEngine((engine) => {
    const whapi = require('../integrations/whapi');
    const g = whapi.groupOf(to);
    engine.outgoing({ to, text, kind, wamid, admin: extra && extra.admin, notDelivered: extra && extra.notDelivered, quotedId: g ? whapi.quotedFor(g) : null });
  });
  write({
    at: new Date().toISOString(),
    bot,
    dir: 'out',
    chatId: String(to || ''),
    phone: digits(to),
    group: String(to || '').indexOf('@g.us') >= 0,
    kind: kind || 'text',
    // What the bot sends too (founder, 5 Nov). Not one that was refused: it never went.
    media: media && media.buffer && !(extra && extra.notDelivered) ? keep(Buffer.isBuffer(media.buffer) ? media.buffer : Buffer.from(String(media.buffer), 'base64'), media.mime) : null,
    mime: (media && media.mime) || undefined,
    // Refused by WhatsApp or the group service: marked, so the dashboard never shows it as sent.
    text: extra && extra.notDelivered ? '⚠️ NOT DELIVERED — ' + clean(text) : clean(text),
    ...(extra && extra.notDelivered ? { notDelivered: String(extra.notDelivered).slice(0, 160) } : {}),
    wamid: wamid && typeof wamid === 'string' ? wamid : undefined,
    ...(extra && extra.admin ? { sender: 'admin', admin: String(extra.admin).slice(0, 40) } : {}),
  });
}

// A Whapi group message that never passes through a transport: a voice note,
// video, location or sticker the bot does not read, something typed on the
// group phone itself, or a post the bot made straight to Whapi (the
// collection group, a new group's greeting). Same chat as the bot's own
// messages in that group ("wag-<id>@whapi").
const groupIds = new Set(); // Whapi sends some messages twice: logged once
function groupMessage({ group, dir = 'in', kind = 'text', type, text = '', sender = '', senderName = '', id, admin } = {}) {
  const g = digits(group);
  if (!g) return;
  toEngine((engine) => engine.groupMessage({ group: g, dir, kind, type, text, sender, senderName, id, admin }));
  if (id) {
    if (groupIds.has(String(id))) return;
    groupIds.add(String(id));
    if (groupIds.size > 5000) groupIds.delete(groupIds.values().next().value);
  }
  write({
    at: new Date().toISOString(),
    bot: 'customer',
    dir,
    chatId: `wag-${g}@whapi`,
    phone: dir === 'in' ? digits(sender) : g,
    group: true,
    ...(dir === 'in' ? { sender: clean(senderName) || undefined } : {}),
    kind,
    ...(type ? { type: String(type) } : {}),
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
  return joined(out);
}

// A kept photo / voice note joins the message it came with (keepMedia).
function joined(out) {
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
function chatRows(entries, limit) {
  const byKey = new Map();
  for (const e of entries) {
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
function chats({ limit = 1000 } = {}) {
  return chatRows(tail(), limit);
}

// One conversation, oldest first — the way a chat reads. From the tail: the
// bot reads this on every reply, so it must stay quick. The whole history is
// historyMessages().
function matcher(id) {
  const want = digits(id) || String(id || '');
  return (e) => keyOf(e) === want || e.chatId === String(id) || (e.phone && e.phone === want);
}
function messages(id, { limit = 400 } = {}) {
  return tail().filter(matcher(id)).slice(-limit);
}

// THE WHOLE HISTORY, for the dashboard (founder, 31 Oct: "complete history of
// chat from day one of all customer/agent"): from Postgres, every chat there
// has ever been and every message in it. Without the database, the two files.
async function historyChats({ limit = 5000 } = {}) {
  if (db().configured() && (await ensureTable().catch(() => false))) {
    const r = await db().query(
      `WITH agg AS (
         SELECT chat_key, count(*) AS n, count(*) FILTER (WHERE dir = 'in') AS nin, max(at) AS last_at,
                bool_or(coalesce((e->>'group')::boolean, false)) AS grp,
                (array_agg(e->>'name' ORDER BY at DESC) FILTER (WHERE coalesce(e->>'name', '') <> ''))[1] AS nm
           FROM bot_chat_messages WHERE dir <> 'note' GROUP BY chat_key ORDER BY max(at) DESC LIMIT $1)
       SELECT agg.*, l.e FROM agg
         JOIN LATERAL (SELECT e FROM bot_chat_messages m WHERE m.chat_key = agg.chat_key AND m.dir <> 'note' ORDER BY m.at DESC LIMIT 1) l ON true
        ORDER BY agg.last_at DESC`,
      [limit],
    );
    if (r)
      return r.rows.map((x) => ({
        key: x.chat_key,
        phone: x.e.phone || '',
        chatId: x.e.chatId || '',
        name: x.nm || '',
        group: Boolean(x.grp),
        count: Number(x.n),
        inCount: Number(x.nin),
        at: new Date(x.last_at).toISOString(),
        last: x.e.kind === 'text' ? x.e.text : '[' + x.e.kind + '] ' + x.e.text,
        lastDir: x.e.dir,
      }));
  }
  return chatRows(parsed(linesOf(oldFile()).concat(linesOf(file()))), limit);
}
async function historyMessages(id, { limit = 5000 } = {}) {
  const want = digits(id) || String(id || '');
  if (db().configured() && (await ensureTable().catch(() => false))) {
    const r = await db().query(
      'SELECT e FROM (SELECT e, at FROM bot_chat_messages WHERE chat_key = ANY($1) ORDER BY at DESC LIMIT $2) x ORDER BY at',
      [[...new Set([want, String(id || '')].filter(Boolean))], limit],
    );
    if (r) return joined(r.rows.map((x) => x.e)).filter(matcher(id));
  }
  const needles = [want, String(id || '')].filter(Boolean);
  return parsed(linesOf(oldFile()).concat(linesOf(file())).filter((l) => needles.some((n) => l.includes(n)))).filter(matcher(id)).slice(-limit);
}

module.exports = { incoming, outgoing, groupMessage, note, chats, messages, historyChats, historyMessages, _uniqOf: uniqOf, _keyOf: keyOf, _toDb: toDb, _flush: flush, _drain: drain, startSync, _syncFile: syncFile, _ensureTable: ensureTable, keepMedia, _file: file, _tail: tail, _mediaDir: mediaDir };
