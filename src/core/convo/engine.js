'use strict';
// THE GLOBAL CONVERSATION ENGINE, MODULE 1 (founder, 3 Nov): every message in and out, in 1:1
// chats and groups, stored with who said it, when, in which conversation and in answer to what.
//
// It only listens. It never sends, never touches a cart or an order, and nothing the bot decides
// reads it yet. core/chatLog hands it each message after logging it; the work happens later on
// a queue per chat, so it cannot slow or change a reply, and a failure here is counted and dropped.
//   CONVERSATION_ENGINE=off (default) | shadow | on. In this module shadow and on do the same.
//
// WHICH CONVERSATION is decided by rules, not a model, so the same messages always land the same
// way. A later module may do better with the meaning; these are what is sure:
//   1. a reply goes with the message it quotes;
//   2. a 1:1 chat has one conversation at a time, per customer (an agent's chat moves between
//      customers, and they are never mixed);
//   3. in a group each person has their own, so two people asking at once stay apart;
//   4. our staff in a group, with no quote, join the conversation just active;
//   5. after CONVERSATION_IDLE_HOURS of quiet, or a bare "hi", a new one starts. The old one is
//      not closed (keep open work): what it left unanswered is still found on their return.
const crypto = require('crypto');
const config = require('../../config');
const store = require('../../store');

const IDLE_MS = () => Number(config.conversationEngine.idleHours) * 60 * 60 * 1000;
const STAFF_JOINS_MS = 30 * 60 * 1000;
const QUEUE_MAX = 500;
const SUMMARY_CHARS = 1500;
const UNRESOLVED_MAX = 10;
const PARTS_MAX = 30;
const LINE_CHARS = 200;
const SEEN_MAX = 5000;

let repo = null;
let clock = () => Date.now();
const chains = new Map(); // chat key -> the last job
const seen = new Set(); // keys already taken: Whapi hands many over twice, seconds apart
let queued = 0;
const counts = { stored: 0, judged: 0, duplicates: 0, dropped: 0, errors: 0 };

const mode = () => config.conversationEngine.mode;
const enabled = () => mode() === 'shadow' || mode() === 'on';
const digits = (v) => String(v == null ? '' : v).replace(/\D/g, '');
const words = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function repository() {
  if (repo) return repo;
  const db = require('../kb/db');
  if (!db.configured()) return null;
  repo = require('./pgRepo').create(db.query);
  return repo;
}

// ------------------------------------------------------------- reading a message

// "wag-<id>@whapi", "sbg-<id>@sensibot", "<id>@g.us", "<id>~<phone>" -> the group's digits; else null.
function groupIdOf(chatId) {
  const s = String(chatId || '');
  if (/^(wag|sbg)-|@whapi|@sensibot|@g\.us/.test(s)) return digits(s.split('@')[0]) || null;
  if (s.includes('~')) return digits(s.split('~')[0]) || null;
  return null;
}
function chatOf(chatId, fallbackPhone) {
  const g = groupIdOf(chatId);
  if (g) return { chat_key: 'g:' + g, chat_type: 'group', group_id: g };
  const phone = digits(String(chatId || '').split('@')[0]) || digits(fallbackPhone);
  const ten = phone.length === 10 ? '91' + phone : phone;
  return { chat_key: 'c:' + ten, chat_type: 'individual', group_id: null };
}

const KINDS = { image: 'image', photo: 'image', sticker: 'sticker', ptt: 'voice', audio: 'voice', voice: 'voice', document: 'document', file: 'document', video: 'video', location: 'location', live_location: 'location', contact: 'contact', contacts: 'contact' };
function kindOfIncoming(m) {
  if (m.reaction) return 'reaction';
  if (m.edit) return 'edit';
  if (m.revoke) return 'deleted';
  if (m.location) return 'location';
  if (m.contacts && m.contacts.length) return 'contact';
  if (m.sticker) return 'sticker';
  return KINDS[String(m.mediaType || '').toLowerCase()] || (m.hasMedia ? 'document' : 'text');
}
const mentionsIn = (text) => [...new Set((String(text).match(/@\d{6,}/g) || []).map((x) => x.slice(1)))];

function keyOf(row) {
  if (row.msg_id) return row.chat_key + '|' + row.msg_id;
  // No id from the provider: the same words, the same way, in the same ten seconds are one message.
  return crypto.createHash('sha1').update([row.chat_key, row.dir, row.sender_phone, row.text, Math.floor(row.at / 10000)].join('|')).digest('hex');
}

// In one of our own groups nobody is a customer, whether or not they are on a list (4 Nov, live: the
// collection group's approvers were stored as customers, and "waiting").
function senderKind(phone, chat) {
  try {
    const gc = require('../groupCustomer');
    if (chat && chat.chat_type === 'group' && isOwnGroup(chat.group_id)) return 'staff';
    return gc.isStaffNumber(phone) ? 'staff' : 'customer';
  } catch (_) {
    return 'customer';
  }
}

const isOwnGroup = (g) => {
  const gc = require('../groupCustomer');
  return gc.isInternal(`wag-${g}@whapi`) || g === String((config.payments || {}).collectionGroup || '');
};

// The account this chat is about, from what is already known here: never a portal call.
function customerOf(chatId, chat, phone) {
  try {
    if (chat.chat_type === 'group') {
      const c = require('../groupCustomer').get(`wag-${chat.group_id}@whapi`) || require('../groupCustomer').get(String(chatId || ''));
      return c ? { id: Number(c.buyerId) || null, name: c.name || null } : { id: null, name: null };
    }
    const active = require('../salesOrder').activeCustomer(String(chatId || ''));
    if (active && active.buyerId) return { id: Number(active.buyerId), name: active.name || null };
    const hit = require('../customers').known(phone);
    return hit && hit.found && hit.buyerId ? { id: Number(hit.buyerId), name: hit.name || null } : { id: null, name: null };
  } catch (_) {
    return { id: null, name: null };
  }
}

function groupAccountPhone(chat) {
  try {
    const c = require('../groupCustomer').get(`wag-${chat.group_id}@whapi`);
    return (c && c.phone) || null;
  } catch (_) {
    return null;
  }
}
function isTakenOver(chatId) {
  try {
    return Boolean(require('../takeover').blocks(String(chatId || '')));
  } catch (_) {
    return false;
  }
}

function rowFromIncoming(m) {
  const at = clock();
  const phone = digits(m.from);
  const chat = chatOf(m.chatId, m.from);
  const customer = customerOf(m.chatId, chat, phone);
  const kind = kindOfIncoming(m);
  const text = words(kind === 'edit' ? m.edit && m.edit.text : m.body);
  const row = {
    ...chat,
    msg_id: m.id ? String(m.id) : null,
    customer_id: customer.id,
    customer_name: customer.name,
    at,
    dir: 'in',
    sender_phone: phone || null,
    sender_name: words(m.profileName) || null,
    sender_kind: senderKind(phone, chat),
    kind,
    text,
    // The words on a photo or file are about that photo or file, and a later module must know.
    is_caption: Boolean(text && m.hasMedia && kind !== 'voice'),
    quoted_id: (m.contextId && String(m.contextId)) || (m.reaction && m.reaction.messageId && String(m.reaction.messageId)) || (m.edit && m.edit.originalId && String(m.edit.originalId)) || (m.revoke && m.revoke.originalId && String(m.revoke.originalId)) || null,
    mentions: mentionsIn(m.body),
    delivery: null,
  };
  row.msg_key = keyOf(row);
  row.file_name = m.fileName || null;
  row.account_phone = chat.chat_type === 'group' ? groupAccountPhone(chat) : null;
  row.taken_over = isTakenOver(m.chatId);
  return row;
}

function rowFromOutgoing({ to, text, kind, wamid, admin, notDelivered, quotedId }) {
  const at = clock();
  const chat = chatOf(to);
  const customer = customerOf(to, chat, chat.chat_key.slice(2));
  const row = {
    ...chat,
    msg_id: wamid && typeof wamid === 'string' ? wamid : null,
    customer_id: customer.id,
    customer_name: customer.name,
    at,
    dir: 'out',
    sender_phone: null,
    sender_name: admin ? words(admin) : null,
    sender_kind: admin ? 'admin' : 'bot',
    kind: KINDS[String(kind || '').toLowerCase()] || 'text',
    text: words(text),
    is_caption: false,
    quoted_id: quotedId || null,
    mentions: [],
    delivery: notDelivered ? 'failed' : 'sent',
  };
  row.msg_key = keyOf(row);
  return row;
}

function rowFromGroupMessage({ group, dir = 'in', kind = 'text', type, text = '', sender = '', senderName = '', id, admin }) {
  const at = clock();
  const g = digits(group);
  const phone = digits(sender);
  const row = {
    chat_key: 'g:' + g,
    chat_type: 'group',
    group_id: g,
    msg_id: id ? String(id) : null,
    customer_id: null,
    customer_name: null,
    at,
    dir,
    sender_phone: dir === 'in' ? phone || null : null,
    sender_name: words(dir === 'in' ? senderName : admin) || null,
    sender_kind: dir === 'in' ? senderKind(phone, { chat_type: 'group', group_id: g }) : admin ? 'admin' : 'bot',
    kind: KINDS[String(type || kind || '').toLowerCase()] || (kind === 'text' ? 'text' : 'document'),
    text: words(text),
    // Incoming only: a post of ours is not anyone's caption (4 Nov, live: our payment photo was marked).
    is_caption: Boolean(dir === 'in' && words(text) && kind !== 'text'),
    quoted_id: null,
    mentions: mentionsIn(text),
    delivery: dir === 'out' ? 'sent' : null,
  };
  const customer = customerOf(`wag-${g}@whapi`, { chat_type: 'group', group_id: g }, phone);
  row.customer_id = customer.id;
  row.customer_name = customer.name;
  row.msg_key = keyOf(row);
  return row;
}

// ------------------------------------------------------------- which conversation

const isOurs = (row) => row.dir === 'out' || row.sender_kind === 'staff' || row.sender_kind === 'admin';
const sameCustomer = (t, row) => !t.customer_id || !row.customer_id || t.customer_id === row.customer_id;
const isHello = (row) => row.dir === 'in' && /^(hi+|hello|helo|hey|namaste|namaskar)[\s!.]*$/i.test(row.text);

async function threadFor(r, row) {
  if (row.quoted_id) {
    const quoted = await r.threadOfMessage(row.chat_key, row.quoted_id);
    if (quoted) {
      const t = await r.thread(quoted);
      if (t && sameCustomer(t, row)) return t;
    }
  }
  const recent = (await r.recentThreads(row.chat_key, 20)).filter((t) => row.at - t.last_at < IDLE_MS() && sameCustomer(t, row));
  if (!isHello(row)) {
    if (row.chat_type === 'individual') {
      if (recent[0]) return recent[0];
    } else if (isOurs(row)) {
      // A reply of ours with no quote goes to whoever is waiting, else what was just active.
      const waiting = recent.find((t) => t.unresolved.length);
      if (waiting) return waiting;
      const own = row.sender_phone && recent.find((t) => t.owner_phone === row.sender_phone);
      if (own) return own;
      if (recent[0] && row.at - recent[0].last_at < STAFF_JOINS_MS) return recent[0];
    } else {
      const own = recent.find((t) => t.owner_phone === row.sender_phone);
      if (own) return own;
    }
  }
  return r.createThread({
    chat_key: row.chat_key,
    chat_type: row.chat_type,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    owner_phone: row.dir === 'in' ? row.sender_phone : null,
    owner_name: row.dir === 'in' ? row.sender_name : null,
    started_at: row.at,
  });
}

// ------------------------------------------------------------- what the conversation holds

const whoSaid = (row) => row.sender_name || (row.dir === 'out' ? (row.sender_kind === 'admin' ? 'Admin' : 'Bot') : row.sender_phone) || 'Someone';
const stamp = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

// Our own reference numbers look like part numbers (4 Nov, live: "OK PAY-0DG8" was kept as a part).
const OUR_REFERENCE = /^(PAY|CHQ|DSC|DSB|ORD|INQ|ENQ|REQ|CNR|MRP|WA)-/i;

// Part numbers in their words, each kept with the message it came from.
function partsIn(row) {
  if (row.dir !== 'in' || !row.text) return [];
  const partish = require('../partish');
  const found = row.text
    .split(/[\s,;:()]+/)
    .map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
    .filter((w) => /[A-Za-z]/.test(w) && /\d/.test(w) && !OUR_REFERENCE.test(w) && partish.isPartNumber(w))
    .map((w) => w.toUpperCase());
  return [...new Set(found)];
}

// Our question at the end of a message: a mark, or the (haan / nahi) we always put.
const asksSomething = (text) => /\?\s*(\(.*\))?\s*$|\((haan|yes)\s*\/\s*(nahi|no)\)\s*$/i.test(String(text || ''));

function apply(t, row) {
  const out = { ...t };
  out.last_at = Math.max(t.last_at, row.at);
  out.message_count = t.message_count + 1;
  if (row.customer_id && !t.customer_id) {
    out.customer_id = row.customer_id;
    out.customer_name = row.customer_name;
  }
  if (row.sender_phone) out.participants = { ...t.participants, [row.sender_phone]: { name: row.sender_name, kind: row.sender_kind } };

  const entry = { msgId: row.msg_id || row.msg_key, by: whoSaid(row), at: row.at, text: row.text.slice(0, LINE_CHARS) };
  const delivered = row.dir === 'in' || row.delivery !== 'failed';
  if (row.dir === 'in' && row.sender_kind === 'customer' && row.kind !== 'reaction' && row.kind !== 'deleted') {
    // What a customer said waits for an answer. Whether it needs one is for a later module.
    out.unresolved = [...t.unresolved, entry].slice(-UNRESOLVED_MAX);
    // They have answered, or moved on. Not a photo or file: words on one are never an answer (Module 10).
    if (row.kind === 'text' || row.kind === 'voice') out.pending_bot = null;
  } else if (isOurs(row) && delivered) {
    // A reply that was refused answered nobody (3 Nov, live: Meta refused every 1:1 reply for an
    // hour, and the log looked as if they had all gone).
    out.unresolved = row.quoted_id && t.unresolved.some((u) => u.msgId === row.quoted_id) ? t.unresolved.filter((u) => u.msgId !== row.quoted_id) : [];
    if (row.dir === 'out' && row.sender_kind === 'bot') out.pending_bot = asksSomething(row.text) ? { msgId: entry.msgId, at: row.at, text: entry.text } : null;
  }

  const have = new Set(t.parts.map((p) => p.partNo));
  const fresh = partsIn(row).filter((p) => !have.has(p)).map((partNo) => ({ partNo, msgId: entry.msgId, by: entry.by, at: row.at }));
  out.parts = [...t.parts, ...fresh].slice(-PARTS_MAX);

  const what = row.text ? row.text.slice(0, 120) : `[${row.kind}]`;
  const line = `[${stamp(row.at)}] ${entry.by}${row.delivery === 'failed' ? ' (not delivered)' : ''}: ${what}`;
  const all = t.summary ? t.summary + '\n' + line : line;
  out.summary = all.length > SUMMARY_CHARS ? all.slice(all.indexOf('\n', all.length - SUMMARY_CHARS) + 1) : all;
  return out;
}

async function store1(row) {
  const r = repository();
  if (!r || !(await r.ensure())) return;
  const isNew = await r.insertMessage(row);
  if (!isNew) {
    counts.duplicates++;
    return;
  }
  const before = row.dir === 'in' && intelligenceOn() ? await r.chatMessages(row.chat_key, 2).catch(() => []) : [];
  const t = await threadFor(r, row);
  if (!t) return;
  await r.setMessageThread(row.msg_key, t.id);
  await r.saveThread(apply(t, row));
  counts.stored++;
  // MODULE 6: the thread as it was, before this message.
  if (row.dir === 'out') await observeHandover(r, row, null, t);
  if (row.dir === 'out') await require('./orderStatus').onOutgoing(r, row).catch(orderFailed(row));
  if (row.dir === 'out') await require('./lossApproval').audit(r, row, { ours: isOursChat(row) }).catch(orderFailed(row));
  if (row.dir === 'out') await require('./docLinks').onOutgoing(r, row).catch(orderFailed(row));
  if (row.dir === 'out') await require('./decision').settle(r, row).catch(orderFailed(row));
  if (row.dir === 'out') await require('./promises').onOutgoing(r, row, { ours: isOursChat(row) }).catch(orderFailed(row));
  if (row.dir === 'in' && intelligenceOn()) await judge(r, row, t, before);
  else if (row.dir === 'out' && tasksOn()) {
    await r.ensure().then(() => require('./tasks').link(r, row, t)).catch(taskFailed(row));
    await require('./partSearch').compare(r, row).catch(taskFailed(row));
  }
}

// MODULE 6: who is handling it. Written down, read by nothing, and a failure costs only this.
async function observeHandover(r, row, insight, thread) {
  await require('./handover')
    .observe(r, row, { insight, thread, own: row.chat_type === 'group' && isOwnGroup(row.group_id) })
    .catch((e) => {
      counts.errors++;
      store.log('convo', `${row.chat_key}: no handover record: ${String((e && e.message) || e).slice(0, 120)}`);
    });
}

// MODULE 8: a chat only our people read: our own group, or one of our own numbers.
function isOursChat(row) {
  if (row.chat_type === 'group') return isOwnGroup(row.group_id);
  try {
    return Boolean(require('../groupCustomer').isStaffNumber(row.chat_key.slice(2)));
  } catch (_) {
    return false;
  }
}

// MODULE 7: what the portal says. Written down, read by nothing, and a failure costs only this.
const orderFailed = (row) => (e) => {
  counts.errors++;
  store.log('convo', `${row.chat_key}: no order check: ${String((e && e.message) || e).slice(0, 120)}`);
};

// MODULE 3: which task it belongs to. Needs Module 2's judgement. Written down and read by nothing.
const tasksOn = () => config.conversationEngine.tasks === 'shadow' && config.conversationEngine.intelligence === 'shadow';
const taskFailed = (row) => (e) => {
  counts.errors++;
  store.log('convo', `${row.chat_key}: no task: ${String((e && e.message) || e).slice(0, 120)}`);
};

// MODULE 2: what it would decide. Written down, read by nothing, and a failure costs only this.
const intelligenceOn = () => config.conversationEngine.intelligence === 'shadow';
async function judge(r, row, thread, before) {
  try {
    const intel = require('./intelligence');
    const quoted = row.quoted_id ? await r.messageById(row.chat_key, row.quoted_id) : null;
    // `before` was read ahead of this message, but a retry may hold it: never itself.
    const lastInChat = before.filter((m) => m.msg_key !== row.msg_key).pop() || null;
    const others = row.chat_type === 'group' ? await r.recentThreads(row.chat_key, 5) : [];
    const asked = others.find((t) => t.id !== thread.id && t.pending_bot && row.at - t.pending_bot.at < 60 * 60 * 1000);
    const insight = intel.analyse(row, {
      otherPending: asked ? asked.pending_bot : null,
      quoted,
      lastInChat,
      thread,
      threadIsNew: thread.message_count === 0,
      fileName: row.file_name,
      customerPhone: row.account_phone,
      groupLinked: Boolean(row.customer_id),
      internalGroup: row.chat_type === 'group' && isOwnGroup(row.group_id),
      takenOver: row.taken_over,
      now: row.at,
    });
    const final = await intel.refineIntent(insight, row);
    await r.insertInsight(final);
    counts.judged++;
    await observeHandover(r, row, final, thread);
    // STEP 9: one decision per message, after Module 6 has seen it. A failure costs only this.
    await require('./decision').record(r, row, final, thread).catch(orderFailed(row));
    await require('./orderStatus').onIncoming(r, row, final).catch(orderFailed(row));
    if (!tasksOn()) return;
    const task = await require('./tasks').assign(r, row, final, thread, row.chat_type === 'group' && isOwnGroup(row.group_id)).catch(taskFailed(row));
    // MODULE 4: only for an account, and never from our own groups.
    const memory = require('./memory');
    const own = row.chat_type === 'group' && isOwnGroup(row.group_id);
    if (memory.enabled() && !own) await memory.learn(r, row, task).catch(taskFailed(row));
    // MODULE 5: the same rules in every chat. A failure costs only this record.
    await require('./partSearch').learn(r, row, final, task).catch(taskFailed(row));
  } catch (e) {
    counts.errors++;
    store.log('convo', `${row.chat_key}: not judged: ${String((e && e.message) || e).slice(0, 120)}`);
  }
}

// One chat's messages in the order they came, and never in a reply's way.
function enqueue(row) {
  if (seen.has(row.msg_key)) {
    counts.duplicates++;
    return;
  }
  seen.add(row.msg_key);
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
  if (queued >= QUEUE_MAX) {
    counts.dropped++;
    return;
  }
  queued++;
  const next = (chains.get(row.chat_key) || Promise.resolve())
    .then(() => store1(row))
    .catch((e) => {
      counts.errors++;
      store.log('convo', `${row.chat_key}: not stored: ${String((e && e.message) || e).slice(0, 120)}`);
    })
    .finally(() => {
      queued--;
      if (chains.get(row.chat_key) === next) chains.delete(row.chat_key);
    });
  chains.set(row.chat_key, next);
}

function take(build) {
  if (!enabled()) return;
  try {
    const row = build();
    if (row && row.chat_key.length > 2) enqueue(row);
  } catch (e) {
    counts.errors++;
  }
}
const incoming = (m) => m && take(() => rowFromIncoming(m));
const outgoing = (o) => o && take(() => rowFromOutgoing(o));
const groupMessage = (o) => o && take(() => rowFromGroupMessage(o));
const settled = () => Promise.all([...chains.values()]);

// ------------------------------------------------------------- reading it back

// A chat key from anything: a chat id, a member's key, a phone number.
const keyFor = (chatId) => chatOf(chatId).chat_key;

// THE THREE LEVELS: the chat (or group), the customer across every chat, and one conversation.
async function context({ chatId, customerId = null, threadId = null, messages = 30 } = {}) {
  const r = repository();
  if (!r || !(await r.ensure())) return null;
  const chatKey = chatId ? keyFor(chatId) : null;
  const chatThreads = chatKey ? await r.recentThreads(chatKey, 20) : [];
  const thread = threadId ? await r.thread(threadId) : chatThreads[0] || null;
  const custId = customerId || (thread && thread.customer_id) || null;
  const custThreads = custId ? await r.customerThreads(custId, 20) : [];
  const unresolvedOf = (list) => list.flatMap((t) => t.unresolved.map((u) => ({ ...u, threadId: t.id })));
  return {
    chat: chatKey && {
      key: chatKey,
      type: chatKey.startsWith('g:') ? 'group' : 'individual',
      recent: await r.chatMessages(chatKey, messages),
      conversations: chatThreads,
      participants: Object.assign({}, ...chatThreads.slice().reverse().map((t) => t.participants)),
      unresolved: unresolvedOf(chatThreads),
    },
    customer: custId && {
      id: custId,
      name: (custThreads.find((t) => t.customer_name) || {}).customer_name || null,
      conversations: custThreads,
      parts: custThreads.flatMap((t) => t.parts),
      unresolved: unresolvedOf(custThreads),
      lastSeen: custThreads.length ? custThreads[0].last_at : null,
    },
    conversation: thread && { thread, messages: await r.threadMessages(thread.id, messages), summary: thread.summary, unresolved: thread.unresolved, pendingQuestion: thread.pending_bot, parts: thread.parts },
  };
}

// THEY CAME BACK AFTER DAYS: what we were on, and what was left. Their conversation in this chat
// when the sender is known, so one member of a group does not get another's.
async function resume({ chatId, phone = null, customerId = null } = {}) {
  const r = repository();
  if (!r || !(await r.ensure())) return null;
  const list = chatId ? await r.recentThreads(keyFor(chatId), 20) : customerId ? await r.customerThreads(customerId, 20) : [];
  const who = digits(phone);
  const mine = who ? list.filter((t) => t.owner_phone === who || (t.participants && t.participants[who])) : list;
  const last = mine[0];
  if (!last) return null;
  const open = mine.filter((t) => t.unresolved.length || t.pending_bot);
  return {
    threadId: last.id,
    lastAt: last.last_at,
    daysAway: Math.floor((clock() - last.last_at) / (24 * 60 * 60 * 1000)),
    summary: last.summary,
    parts: last.parts,
    unresolved: open.flatMap((t) => t.unresolved.map((u) => ({ ...u, threadId: t.id }))),
    pendingQuestions: open.filter((t) => t.pending_bot).map((t) => ({ ...t.pending_bot, threadId: t.id })),
  };
}

// MODULE 7: the live model read an order from the portal. Behind that chat's messages, and never in
// the tool's way: it returns before anything happens.
function orderToolUsed({ chatId, phone = null, orderId = null } = {}) {
  if (!enabled() || config.conversationEngine.orderStatus !== 'shadow' || !chatId) return;
  const chat = chatOf(chatId);
  const customer = customerOf(chatId, chat, phone);
  const kind = senderKind(phone, chat);
  const reader = kind === 'staff' || kind === 'admin' ? 'staff' : 'customer';
  const job = { chatKey: chat.chat_key, chatId, customerId: customer.id, customerName: customer.name, reader, orderId, at: clock() };
  const next = (chains.get(chat.chat_key) || Promise.resolve())
    .then(async () => {
      const r = repository();
      if (r) await require('./orderStatus').onTool(r, job);
    })
    .catch((e) => {
      counts.errors++;
      store.log('convo', `${chat.chat_key}: no order check: ${String((e && e.message) || e).slice(0, 120)}`);
    })
    .finally(() => {
      if (chains.get(chat.chat_key) === next) chains.delete(chat.chat_key);
    });
  chains.set(chat.chat_key, next);
}

// MODULE 8: what core/lossPortal really did. Copied now, written later, and never in its way.
function lossEvent(kind, { order, loss = null, requestNumber = null, why = null } = {}) {
  if (!enabled() || config.conversationEngine.loss !== 'shadow' || !order || !order.id) return;
  const pc = order.portalCustomer || {};
  const job = { orderId: order.id, customer: pc.name || null, chatId: order.chatId || null, requestedBy: order.requestedBy || null, loss: loss ? JSON.parse(JSON.stringify(loss)) : null, requestNumber, why, at: clock() };
  const key = 'loss|' + order.id;
  const next = (chains.get(key) || Promise.resolve())
    .then(async () => {
      const r = repository();
      if (r) await require('./lossApproval').observe(r, kind, job);
    })
    .catch((e) => {
      counts.errors++;
      store.log('convo', `${order.id}: no loss record: ${String((e && e.message) || e).slice(0, 120)}`);
    })
    .finally(() => {
      if (chains.get(key) === next) chains.delete(key);
    });
  chains.set(key, next);
}

const stats = () => ({ mode: mode(), queued, ...counts });

module.exports = {
  enabled,
  incoming,
  outgoing,
  orderToolUsed,
  lossEvent,
  _repository: repository,
  groupMessage,
  context,
  resume,
  stats,
  settled,
  _chatOf: chatOf,
  _rowFromIncoming: rowFromIncoming,
  _rowFromOutgoing: rowFromOutgoing,
  _rowFromGroupMessage: rowFromGroupMessage,
  _useRepo: (x) => {
    repo = x;
  },
  _useClock: (fn) => {
    clock = fn;
  },
  _reset: () => {
    repo = null;
    clock = () => Date.now();
    seen.clear();
    chains.clear();
    queued = 0;
    for (const k of Object.keys(counts)) counts[k] = 0;
  },
};
