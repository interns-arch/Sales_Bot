'use strict';
// HUMAN TAKEOVER (founder, 28 Oct): a person at the shop takes one chat over
// from the dashboard, replies by hand, and hands it back.
//
//   ON   the bot sends NOTHING automatic to that chat — not a reply, not a
//        queued notice, not a retry, not a template. Every send goes through
//        the one transport wrapper (wa/transport watched), and that wrapper
//        asks blocks() first. Only a send made inside asAdmin() gets through.
//        What the customer sends is logged and HELD: kept, in the bot's
//        conversation memory, and on the chat's pending list — not answered.
//   OFF  the latest customer message is answered ONCE, through the bot's own
//        handleMessage, if it still needs an answer:
//          nothing pending (the admin replied after it)  -> silence
//          the latest is only thanks / ok / 👍            -> silence
//          anything else                                 -> the bot answers it,
//            with every held message and every admin reply in its catch-up.
//
// PENDING = what the customer sent after our last SUCCESSFUL send to them.
// A send the WhatsApp API refused clears nothing (noteOutgoing runs only after
// the send returned). An admin reply clears everything pending before it; a
// message that arrives after it is pending on its own (founder's case D).
//
// The state is in state.json under `takeover` — not a chatState slot, whose
// janitor drops a day-old entry: a takeover lasts until someone hands it back.
//
// A GROUP IS THE SUPER ADMIN'S (founder, 2 Nov: "in super admin I need full
// control of AI takeover on group ... option of 24 hour or permanent"). A
// taken-over chat may carry `until`: when that time passes the chat is handed
// back by itself, as a person's handback is (tick). No `until`: permanent, until
// someone hands it back. Who may do it is the console's check (console/server).
// What the bot remembers of the last message per chat (to put it on the
// pending list when a takeover starts mid-conversation) is in memory only.
const { AsyncLocalStorage } = require('async_hooks');
const store = require('../store');

const adminCtx = new AsyncLocalStorage();
const MAX_PENDING = 20;
const MAX_AUDIT = 500;
const lastIn = new Map(); // chat key -> { at, entry, m }   (m with its media, memory only)
const lastOutAt = new Map(); // chat key -> ms of our last successful send
const heldOnce = new WeakSet(); // one message reaches several handlers: held once
const media = new Map(); // pending entry id -> the full message (media included), memory only

function root() {
  const st = store.load();
  if (!st.takeover || typeof st.takeover !== 'object') st.takeover = {};
  if (!st.takeover.chats) st.takeover.chats = {};
  if (!Array.isArray(st.takeover.audit)) st.takeover.audit = [];
  return st.takeover;
}

// One key per conversation, however a caller writes it: "9187…@cloud",
// "+91 87…", "8741835695" -> "918741835695". Groups and SensiBot groups keep
// their own id.
function key(chatId) {
  const s = String(chatId || '').trim();
  if (!s) return '';
  if (/@g\.us|@sensibot|@whapi/.test(s)) return s;
  const d = s.split('@')[0].replace(/\D/g, '');
  return d ? store.normPhone(d) : s;
}

const isGroup = (chatId) => /@g\.us|@sensibot|@whapi/.test(key(chatId));

function get(chatId) {
  return root().chats[key(chatId)] || null;
}
function active(chatId) {
  const c = get(chatId);
  return Boolean(c && c.on);
}
// Is this send to be stopped? Only an automatic one, to a chat taken over.
function blocks(chatId) {
  return active(chatId) && !adminCtx.getStore();
}
// Who is sending right now, when it is an admin's send; else null.
function adminName() {
  const c = adminCtx.getStore();
  return c && !c.collection ? c.by : null;
}
function asAdmin(by, fn) {
  return adminCtx.run({ by: by || 'admin' }, fn);
}
// COLLECTION IS NOT TAKEN OVER (founder, 2 Nov: "even super admin takeover ai
// still collection of payment feature work on all group"). Its sends pass, and
// are not an admin's: what the person at the shop has to answer stays pending.
function asCollection(fn) {
  return adminCtx.run({ by: 'collection', collection: true }, fn);
}
// ORDER DOCUMENTS ARE NOT TAKEN OVER EITHER (founder, 7 Dec: "is bot send bill, so, delivered msg with sign bill if
// group is on takeover?" -> "Yes, let them go"): the SO, the bill and the delivered message with the signed bill pass,
// as collection does — not an admin's send, so what the customer is waiting on stays pending.
function asOrderDocs(fn) {
  return adminCtx.run({ by: 'order documents', collection: true }, fn);
}

// The message as plain data, to keep in state.json: no media bytes, no
// functions — enough to be answered after a restart, as words.
function plain(m) {
  const out = {};
  for (const [k, v] of Object.entries(m || {})) {
    if (typeof v === 'function' || k === 'mediaBase64' || k.startsWith('_')) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      try {
        out[k] = JSON.parse(JSON.stringify(v));
      } catch (_) {
        /* not plain: left out */
      }
    } else out[k] = v;
  }
  return out;
}
const said = (m) => {
  const body = String((m && m.body) || '').trim();
  const mt = m && m.mediaType;
  const kind = /^(image|video|audio|document|sticker|voice)$/.test(String(mt || '')) || (m && m.voice) ? `(${mt === 'image' ? 'photo' : m.voice ? 'voice note' : mt}) ` : '';
  return (kind + body).trim() || '(message)';
};

function audit(event, chatId, by, extra = {}) {
  const t = root();
  t.audit.push({ at: new Date().toISOString(), event, chat: key(chatId), by: by || null, ...extra });
  if (t.audit.length > MAX_AUDIT) t.audit.splice(0, t.audit.length - MAX_AUDIT);
}

function pendingEntry(m, at) {
  const id = String((m && m.id) || 'msg-' + at);
  if (m && m.mediaBase64) media.set(id, m);
  return { id, at, text: said(m).slice(0, 500), m: plain(m) };
}

// EVERY INCOMING MESSAGE passes here (wa/transport watched), before any
// handler. -> true when the chat is taken over: the message is held and no
// handler sees it.
function holdIncoming(m) {
  if (!m || typeof m !== 'object' || m._resumed) return false;
  const k = key(m.chatId || m.from);
  if (!k) return false;
  const now = Date.now();
  if (!heldOnce.has(m)) {
    heldOnce.add(m);
    const entry = pendingEntry(m, now);
    lastIn.set(k, { at: now, entry, m });
    const c = root().chats[k];
    if (c && c.on) {
      c.pending = [...(c.pending || []), entry].slice(-MAX_PENDING);
      c.lastInAt = now;
      // In the bot's memory of the conversation, like any message it answers,
      // so the catch-up after the handover has it in order.
      try {
        require('./conversation').record(m.chatId || m.from, 'customer', require('../agent/incoming').forLog(m));
      } catch (_) {
        /* memory is a help, never a gate */
      }
      store.log('takeover', `${k}: held (human takeover by ${c.by || 'admin'}) — ${entry.text.slice(0, 80)}`);
      store.save();
    }
  }
  return active(k);
}

// A message the collection work took care of: not left for the handover.
function unhold(m) {
  const k = key(m && (m.chatId || m.from));
  const last = lastIn.get(k);
  const c = root().chats[k];
  if (!c || !last || !last.entry) return;
  c.pending = (c.pending || []).filter((p) => p.id !== last.entry.id);
  media.delete(last.entry.id);
  store.save();
}

// A send that WhatsApp took. An admin's clears what was pending: it is answered.
function noteOutgoing(chatId) {
  const k = key(chatId);
  if (!k) return;
  const now = Date.now();
  lastOutAt.set(k, now);
  const ctx = adminCtx.getStore();
  const c = root().chats[k];
  if (!c) return;
  c.lastOutAt = now;
  if (ctx && !ctx.collection && (c.pending || []).length) {
    c.handled = { by: 'admin', admin: ctx.by, at: now, ids: c.pending.map((p) => p.id) };
    // What the admin replied to, kept: a reply that only PROMISED ("check kar
    // raha hoon") leaves it open, and the bot takes it up at the handover.
    c.answered = { at: now, entries: c.pending.map((p) => ({ id: p.id, at: p.at, text: p.text, m: p.m })) };
    for (const p of c.pending) media.delete(p.id);
    c.pending = [];
  }
  store.save();
}

// ON / OFF, by a named admin. `version` is what the dashboard last saw: a
// toggle made on an older view (another admin moved it since) is refused.
// `until`: ms when it ends by itself, null for permanent; left out, unchanged.
function set(chatId, on, { by, version, until } = {}) {
  const k = key(chatId);
  if (!k) return { ok: false, error: 'no chat' };
  const t = root();
  const c = t.chats[k] || (t.chats[k] = { on: false, version: 0, pending: [] });
  if (version != null && Number(version) !== Number(c.version || 0)) return { ok: false, conflict: true, state: view(k) };
  if (Boolean(c.on) === Boolean(on)) {
    // Already taken over, its length changed: 24 hours <-> permanent.
    if (on && until !== undefined && (c.until || null) !== (until || null)) {
      c.until = until || null;
      c.version = (c.version || 0) + 1;
      c.by = by || 'admin';
      c.at = Date.now();
      audit(c.until ? 'takeover until ' + new Date(c.until).toISOString() : 'takeover permanent', k, by);
      store.log('takeover', `${k}: human takeover now ${c.until ? 'until ' + new Date(c.until).toISOString() : 'permanent'} — by ${by || 'admin'}`);
      store.save();
      return { ok: true, changed: true, state: view(k) };
    }
    return { ok: true, unchanged: true, state: view(k) };
  }
  const now = Date.now();
  c.on = Boolean(on);
  c.until = on && until ? until : null;
  c.version = (c.version || 0) + 1;
  c.by = by || 'admin';
  c.at = now;
  if (on) {
    c.since = now;
    c.resume = null;
    c.answered = null;
    // A message that came in before the takeover and was not answered yet
    // is the admin's to answer now.
    const li = lastIn.get(k);
    const out = Math.max(lastOutAt.get(k) || 0, c.lastOutAt || 0);
    if (li && li.at > out && !(c.pending || []).some((p) => p.id === li.entry.id)) {
      c.pending = [...(c.pending || []), li.entry].slice(-MAX_PENDING);
      if (li.m && li.m.mediaBase64) media.set(li.entry.id, li.m);
    }
  } else {
    c.handedBackAt = now;
  }
  audit(on ? 'takeover on' : 'takeover off', k, by);
  store.log('takeover', `${k}: human takeover ${on ? 'ON' : 'OFF'} by ${by || 'admin'}`);
  store.save();
  return { ok: true, state: view(k) };
}

// ONLY THANKS / OK / 👍? Read by the model, the way every reply is read
// (no new regex — founder's rule); a configurable list only when no model is
// there. A thanks WITH a question ("Thank you, delivery kab?") is not one.
const ACK_FALLBACK = String(process.env.TAKEOVER_ACK_WORDS || 'thanks,thank you,thanku,thnx,thx,ty,ok,okay,ok ji,ok thanks,okay thanks,theek hai,thik hai,shukriya,dhanyawad,dhanyavad,👍,🙏,👌,done,hmm,acha,achha')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
function ackByList(text) {
  const s = String(text || '').toLowerCase().replace(/[!.,?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (ACK_FALLBACK.includes(s)) return true;
  // "thank you bhai", "theek hai, thank you": every word an ack word or a
  // form of address.
  const words = new Set(ACK_FALLBACK.flatMap((w) => w.split(' ')).concat(['bhai', 'ji', 'sir', 'bhaiya', 'sahab', 'you', 'very', 'much', 'so']));
  return s.split(' ').every((w) => words.has(w)) && !/\?/.test(String(text));
}
async function isAckOnly(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  const ai = require('./ai');
  if (ai.modelAvailable() || ai._stubbed()) {
    try {
      const r = await ai._model(
        'A customer of a car-parts shop sent this WhatsApp message. Return ONLY JSON {"ackOnly": true|false}. ackOnly is true ONLY when the whole message is a thanks, an ok, a goodbye or an emoji like 👍 — nothing that asks, wants, tells or orders anything. "Thank you, delivery kab hogi?" is false; "theek hai, thank you" is true; "ok 5 pcs bhej do" is false.',
        JSON.stringify({ message: t.slice(0, 400) }),
        { timeoutMs: 8000 },
      );
      if (r && typeof r.ackOnly === 'boolean') return r.ackOnly;
    } catch (_) {
      /* the list below */
    }
  }
  return ackByList(t);
}

// DID THE ADMIN ANSWER IT, OR ONLY SAY THEY WOULD? (founder, 28 Oct, live,
// 917355374975: "68p Air filter hai" — the admin wrote "yess sirrr", "check
// kar rha hu sir" and handed back; the bot said nothing and the customer was
// left waiting.) Read by the model; without one, taken as answered (silence
// is the safe side).
async function stillOpen(asked, adminLines) {
  if (!adminLines.length) return false;
  const ai = require('./ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return false;
  try {
    const r = await ai._model(
      'A customer of a car-parts shop asked something on WhatsApp; a person at the shop then replied by hand. Return ONLY JSON {"open": true|false}. open is true when the replies did NOT give what was asked — they only acknowledged it or promised to check and come back ("yes sir", "check kar raha hoon", "batata hoon", "ek minute"). open is false when the replies answered it (gave the price, stock, availability, a date, said no, asked a question back).',
      JSON.stringify({ customer: String(asked || '').slice(0, 400), shopReplies: adminLines.map((x) => String(x).slice(0, 300)) }),
      { timeoutMs: 8000 },
    );
    return Boolean(r && r.open === true);
  } catch (_) {
    return false;
  }
}

// HAND BACK TO THE BOT, and answer what is still unanswered — once.
// -> { ok, result: 'nothing pending' | 'acknowledgment' | 'answered' | 'still taken over' | 'already running' | 'failed', state }
async function handBack(bot, chatId, { by, version } = {}) {
  const k = key(chatId);
  const before = get(k);
  const res = set(k, false, { by, version });
  if (!res.ok || res.unchanged) return { ...res, result: res.unchanged ? 'already with the bot' : undefined };
  const c = root().chats[k];
  const handoverId = 'HO-' + Date.now().toString(36);
  const done = (result, extra = {}) => {
    c.resume = { id: handoverId, status: 'done', result, at: Date.now(), ...extra };
    store.save();
    store.log('takeover', `${k}: handed back by ${by || 'admin'} — ${result}`);
    audit('handover', k, by, { result });
    return { ok: true, result, state: view(k) };
  };
  if (!before) return done('nothing pending');
  if (!(c.pending || []).length) {
    // Answered by the admin — or only promised? Then the bot keeps the promise.
    const ans = c.answered && (c.answered.entries || []).length ? c.answered : null;
    if (!ans) return done('nothing pending');
    const last = ans.entries[ans.entries.length - 1];
    const chat = (last.m && last.m.chatId) || k;
    const adminLines = require('./conversation')
      .turns(chat)
      .filter((t) => t.role === 'admin' && t.at >= last.at)
      .map((t) => t.text);
    if (!(await stillOpen(last.text, adminLines))) return done('nothing pending');
    c.answered = null;
    // Everything up to now goes in its catch-up — the admin's promise included.
    return resume(bot, k, c, last, Date.now(), done, handoverId, 'answered after the admin\'s promise');
  }
  const latest = c.pending[c.pending.length - 1];
  if (await isAckOnly(latest.text)) {
    c.handled = { by: 'ack', at: Date.now(), ids: c.pending.map((p) => p.id) };
    c.pending = [];
    return done('acknowledgment');
  }
  return resume(bot, k, c, latest, latest.at, done, handoverId, 'answered');
}

// The bot's own handleMessage on one message, once. `upTo`: where its
// catch-up stops (the message's own time, or now to take in what came after).
async function resume(bot, k, c, entry, upTo, done, handoverId, result) {
  if (c.resume && c.resume.status === 'processing') return { ok: true, result: 'already running', state: view(k) };
  c.resume = { id: handoverId, status: 'processing', at: Date.now(), messageId: entry.id };
  store.save();
  const m = { ...(media.get(entry.id) || entry.m), _resumed: true, _heldAt: upTo };
  if (!m.chatId) m.chatId = (entry.m && entry.m.chatId) || k;
  if (!m.from) m.from = (entry.m && entry.m.from) || k;
  try {
    await bot.handleMessage(m);
  } catch (e) {
    store.log('takeover', `${k}: the bot failed on the held message — ${String((e && e.message) || e).slice(0, 160)}`);
    return done('failed', { why: String((e && e.message) || e).slice(0, 160) });
  }
  // Taken over again while it ran: what it wrote was blocked at the transport,
  // and the messages stay pending for the admin.
  if (c.on) return done('still taken over');
  const ids = (c.pending || []).map((p) => p.id);
  for (const id of ids) media.delete(id);
  c.handled = { by: 'bot', at: Date.now(), ids: ids.length ? ids : [entry.id] };
  c.pending = [];
  return done(result);
}

// A TAKEOVER WHOSE TIME IS UP goes back to the bot, as a person's handback does.
// The time is on the chat in state.json, so a restart does not lose it.
async function tick(bot, now = Date.now()) {
  let n = 0;
  for (const [k, c] of Object.entries(root().chats)) {
    if (!c || !c.on || !c.until || now < c.until) continue;
    try {
      await handBack(bot, k, { by: 'the 24-hour timer' });
      n++;
    } catch (e) {
      store.log('takeover', `${k}: the timed handback failed — ${String((e && e.message) || e).slice(0, 120)}`);
    }
  }
  return n;
}
// A TAKEOVER SOMEONE FORGOT (founder, 5 Nov; live: J B Distributors' order lists waited 67 hours). The admins
// are told who is waiting. Nothing is handed back: that stays a person's choice. `remind` in CONVERSATION_LIVE.
const REMIND_AFTER_MS = 30 * 60 * 1000;
const REMIND_EVERY_MS = 6 * 60 * 60 * 1000;
const nameOfChat = (k) => {
  try {
    const c = isGroup(k) ? require('./groupCustomer').get(k) : (require('./customers').known(k) || {});
    if (c && c.name) return c.name;
  } catch (_) {
    /* the number does */
  }
  return isGroup(k) ? `group ${String(k).split('@')[0].replace(/\D/g, '').slice(-5)}` : k;
};
// Typing on the group's phone clears nothing here, so the chat itself is read: our person spoke after them?
async function ourPersonSpokeSince(k, at, repo) {
  try {
    if (!repo) return false;
    const engine = require('./convo/engine');
    const recent = await Promise.race([repo.chatMessages(engine._chatOf(k).chat_key, 30), new Promise((res) => setTimeout(() => res(null), 1500))]);
    return Boolean(recent && recent.some((x) => x.at > at && (x.dir === 'out' ? x.sender_kind === 'admin' && x.delivery !== 'failed' : x.sender_kind === 'staff' || x.sender_kind === 'admin')));
  } catch (_) {
    return false;
  }
}
async function remindForgotten(bot, { now = Date.now(), repo = undefined } = {}) {
  if (!require('./convo/live').isLive('remind')) return 0;
  const hour = Number(new Date(now + 5.5 * 60 * 60 * 1000).toISOString().slice(11, 13));
  if (hour < 9 || hour >= 21) return 0;
  const r = repo !== undefined ? repo : require('./convo/engine')._repository ? require('./convo/engine')._repository() : null;
  const due = [];
  const gc = require('./groupCustomer');
  for (const [k, c] of Object.entries(root().chats)) {
    // Only a customer can be waiting (5 Nov, live: our people's talk in their own groups was reported as customers).
    const pending = ((c && c.on && c.pending) || []).filter((p) => !(p.m && p.m.from && gc.isStaffNumber(p.m.from)));
    if (!pending.length || gc.isInternal(k)) continue;
    const newest = pending[pending.length - 1];
    if (now - pending[0].at < REMIND_AFTER_MS || ackByList(newest.text)) continue;
    // At most every 6 hours (5 Nov, live: in a busy group the oldest message kept changing, and it repeated within
    // 90 minutes). Once a person has answered, a new wait starts its own clock.
    const answeredSince = c.handled && c.remindedAt && c.handled.at > c.remindedAt;
    if (c.remindedAt && now - c.remindedAt < REMIND_EVERY_MS && !answeredSince) continue;
    if (await ourPersonSpokeSince(k, newest.at, r)) continue;
    due.push({ k, c, pending, newest });
  }
  if (!due.length) return 0;
  const lines = due.map(({ k, c, pending, newest }) => `• ${nameOfChat(k)}: ${pending.length}${pending.length >= MAX_PENDING ? '+' : ''} message${pending.length > 1 ? 's' : ''}, ${Math.max(1, Math.round((now - pending[0].at) / (60 * 60 * 1000)))} ghante se${c.by ? ` (${c.by} ne li hai)` : ''} — "${String(newest.text).slice(0, 60)}"`);
  const text = ['⏰ Ye chats kisi ne bot se le rakhi hain, aur customer jawab ka wait kar rahe hain:', ...lines, '', 'Jawab de dijiye, ya bot ko wapas de dijiye.'].join('\n');
  const config = require('../config');
  let told = 0;
  for (const n of config.adminNumbers || []) {
    try {
      await require('./escalation').ensureWindow(bot.transport, n, 'Bot alert — details follow');
      await bot.transport.sendText(n, text);
      told++;
    } catch (e) {
      store.log('takeover', `reminder to ${n} failed: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  if (!told) return 0;
  for (const { c } of due) c.remindedAt = now;
  store.save();
  store.log('takeover', `reminded the admins of ${due.length} chat(s) with a customer waiting`);
  return due.length;
}

let tickTimer = null;
function start(bot) {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    tick(bot).catch(() => {});
    remindForgotten(bot).catch((e) => store.log('takeover', `reminder failed: ${String((e && e.message) || e).slice(0, 100)}`));
  }, 60 * 1000);
  if (tickTimer.unref) tickTimer.unref();
}

// A handover cut off by a restart is NOT run again by itself: its messages
// stay pending and the dashboard shows them unanswered.
function onBoot() {
  for (const c of Object.values(root().chats)) {
    if (c && c.resume && c.resume.status === 'processing') c.resume = { ...c.resume, status: 'interrupted' };
  }
}

function view(chatId) {
  const c = get(chatId);
  if (!c) return { on: false, version: 0, pending: [] };
  return {
    on: Boolean(c.on),
    version: c.version || 0,
    by: c.by || null,
    at: c.at || null,
    since: c.since || null,
    until: c.on ? c.until || null : null,
    handedBackAt: c.handedBackAt || null,
    pending: (c.pending || []).map((p) => ({ id: p.id, at: p.at, text: p.text })),
    handled: c.handled || null,
    resume: c.resume || null,
  };
}
function list() {
  return Object.entries(root().chats)
    .filter(([, c]) => c && (c.on || (c.pending || []).length))
    .map(([k]) => ({ chat: k, ...view(k) }));
}

module.exports = { remindForgotten, tick, start, isGroup, key, active, blocks, asAdmin, asCollection, asOrderDocs, unhold, adminName, holdIncoming, noteOutgoing, set, handBack, isAckOnly, onBoot, view, list, _ackByList: ackByList, _reset: () => (lastIn.clear(), lastOutAt.clear(), media.clear(), (store.load().takeover = {})) };
