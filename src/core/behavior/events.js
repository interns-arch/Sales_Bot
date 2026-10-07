'use strict';
// CUSTOMER BEHAVIOUR — THE EVENTS (founder, 7 Oct: "make the bot capable of
// understanding and remembering useful behavioral patterns about individual
// customers … only store behavior that can be supported by actual
// conversation/order events").
//
// An append-only record of what a customer DID: wrote a message (in which
// language, by text / photo / voice, asking a price, stock, a discount or a
// person), asked for a part, placed or cancelled an order, took or turned down
// an offered alternative or ETA, was handed to a person, named a car. Nothing
// here is an opinion; core/behavior/profile counts these and nothing else.
//
// Who: the customer's phone, and the dealer portal account when known. A
// staff number is never the subject — an agent's order is recorded against
// the customer's account, and a salesman's own messages are not "customer
// behaviour".
//
// Where: Postgres table bot_customer_events (created here when missing, as
// core/pocBook does; migrations/006 is the record of it). With the database
// down the row goes to SHARED_DIR/behavior-events.jsonl instead, and reads
// take both, so nothing is lost and nothing waits on the database.

const fs = require('fs');
const path = require('path');
const config = require('../../config');
const store = require('../../store');

const db = () => require('../kb/db');
const KEEP_DAYS = 365;
const TYPES = new Set([
  'message',
  'part_enquiry',
  'order_placed',
  'order_cancelled',
  'options_offered',
  'alternative_accepted',
  'alternative_rejected',
  'eta_offer_accepted',
  'eta_offer_declined',
  'escalation',
  'vehicle',
]);

// ---------------------------------------------------------------- who
const norm = (p) => store.normPhone(String(p || '').replace(/^sim-/, '').split('@')[0]) || null;
// EVERY NUMBER THE CONFIG NAMES is ours: admins, sales team, approvers, the
// accounts / MRP / Tez / warehouse teams, report recipients, the bot's own
// lines (7 Oct, backfill: Shubham Kumar, on the Tez and MRP teams only, and
// the old test number came out as the two busiest "customers"). The one list
// of customers in it — numbers that only ever ask — is left out. Test and
// skip numbers come from the environment.
const NOT_STAFF_KEYS = new Set(['inquiryOnlyNumbers']);
const PHONE = /^(?:\+?91)?[6-9]\d{9}$/;
let staffCache = null;
function staffNumbers() {
  if (staffCache && Date.now() - staffCache.at < 60000) return staffCache.set;
  const out = new Set();
  const take = (v) => {
    const d = String(v || '').replace(/[^\d+]/g, '');
    if (PHONE.test(d)) out.add(store.normPhone(d));
  };
  const walk = (v, depth) => {
    if (depth > 4 || v == null) return;
    if (typeof v === 'string' || typeof v === 'number') return take(v);
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if (NOT_STAFF_KEYS.has(k)) continue;
        take(k); // name maps are keyed by the number
        walk(x, depth + 1);
      }
  };
  walk(config, 0);
  for (const name of ['CREATION_TEST_REQUESTERS', 'RESTOCK_SKIP_NUMBERS', 'GROUP_DEFAULT_MEMBERS', 'BEHAVIOR_SKIP_NUMBERS'])
    for (const x of String(process.env[name] || '').split(/[,\s]+/)) take(x.split(':')[0]);
  staffCache = { at: Date.now(), set: out };
  return out;
}
const isStaff = (phone) => Boolean(phone) && staffNumbers().has(store.normPhone(phone));

// ---------------------------------------------------------------- what they asked
// Read from the words, as a count — never a judgement. Hinglish and English.
const ASKS = {
  price: /\b(rate|rates|price|prices|pricing|mrp|cost|daam|dam|kitne\s*k[aei]|kitna|kitne\s*ka|kya\s*rate|net\s*rate)\b|₹|\brs\.?\s*\d/i,
  stock: /\b(stock|available|availability|avail|hai\s*kya|h\s*kya|milega|milegi|mil\s*jayeg[ai]|in\s*stock|aaya\s*kya|aa\s*gaya)\b/i,
  discount: /\b(discount|disc|dis\.?\s*\d|kam\s*kar|kam\s*karo|kuch\s*kam|best\s*(rate|price)|less\s*(rate|price)|offer|scheme|margin|extra\s*%)/i,
  human: /\b(call\s*(me|karo|kariye|kar\s*do|back)|baat\s*kar(ni|a|o|wa)?|person|insaan|human|manager|kisi\s*se\s*baat|phone\s*kar(o|iye|na)?|sales\s*person|staff\s*se)\b/i,
};
function asksIn(text) {
  const t = String(text || '');
  const out = {};
  for (const [k, re] of Object.entries(ASKS)) if (re.test(t)) out[k] = true;
  return out;
}
function hasPartNumber(text) {
  const partish = require('../partish');
  return String(text || '')
    .split(/[\s,;/()]+/)
    .some((w) => w && partish.isPartNumber(w));
}
// WhatsApp's media types, as chatLog names them.
function kindOf(m) {
  const t = String((m && m.mediaType) || '').toLowerCase();
  if (/^(ptt|audio|voice)$/.test(t)) return 'voice';
  if (/^(image|photo|sticker)$/.test(t)) return 'photo';
  if (/^(document|file)$/.test(t)) return 'file';
  return 'text';
}

// ---------------------------------------------------------------- storage
let tableReady = false;
async function ensureTable() {
  if (tableReady) return true;
  if (!db().configured()) return false;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_customer_events (
       id          bigserial PRIMARY KEY,
       phone       text,
       account_id  bigint,
       type        text        NOT NULL,
       chat_id     text,
       data        jsonb       NOT NULL DEFAULT '{}'::jsonb,
       at          timestamptz NOT NULL DEFAULT now()
     );
     CREATE INDEX IF NOT EXISTS bot_customer_events_phone   ON bot_customer_events (phone, at DESC);
     CREATE INDEX IF NOT EXISTS bot_customer_events_account ON bot_customer_events (account_id, at DESC);`,
    undefined,
    null,
  );
  tableReady = Boolean(r);
  return tableReady;
}
const fallbackFile = () => path.join(config.sharedDir, 'behavior-events.jsonl');
function appendFallback(row) {
  try {
    fs.mkdirSync(path.dirname(fallbackFile()), { recursive: true });
    fs.appendFileSync(fallbackFile(), JSON.stringify(row) + '\n');
  } catch (e) {
    store.log('behavior', 'could not keep an event: ' + String((e && e.message) || e).slice(0, 80));
  }
}
function readFallback({ phone, accountId, since }) {
  let text = '';
  try {
    text = fs.readFileSync(fallbackFile(), 'utf8');
  } catch (_) {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (Date.parse(r.at) < since) continue;
      if ((phone && r.phone === phone) || (accountId && Number(r.accountId) === Number(accountId))) out.push(r);
    } catch (_) {
      /* a torn line is skipped */
    }
  }
  return out;
}

// Writes still on their way to the database (tests wait on these).
const pending = new Set();
const seenMessages = new Map(); // message id -> at, so a message is counted once

// record('order_placed', { phone, accountId, chatId, ...facts }) -> the row, or null.
function record(type, { phone, accountId, chatId, ...data } = {}) {
  if (!TYPES.has(type)) return null;
  let p = norm(phone);
  const acct = Number(accountId) > 0 ? Number(accountId) : null;
  // A staff number is never the customer: with an account it is the
  // account's event (an agent's order), without one it is nobody's.
  if (p && isStaff(p)) p = null;
  if (!p && !acct) return null;
  const row = { phone: p, accountId: acct, type, chatId: chatId || null, data, at: new Date().toISOString() };
  // A new order, offer or hand-off changes the picture at once; one more
  // message does not — the ten-minute profile stands.
  if (type !== 'message') require('./profile').invalidate(p, acct);
  const write = (async () => {
    const okTable = await ensureTable();
    const res = okTable
      ? await db().query('INSERT INTO bot_customer_events (phone, account_id, type, chat_id, data, at) VALUES ($1,$2,$3,$4,$5,$6)', [p, acct, type, row.chatId, JSON.stringify(data), row.at], null)
      : null;
    if (!res) appendFallback(row);
  })().catch((e) => {
    appendFallback(row);
    store.log('behavior', 'event kept in the file: ' + String((e && e.message) || e).slice(0, 80));
  });
  pending.add(write);
  write.finally(() => pending.delete(write));
  return row;
}
const flush = () => Promise.all([...pending]);

// Everything known about one customer, newest first, over KEEP_DAYS.
async function list({ phone, accountId } = {}, { days = KEEP_DAYS, limit = 3000 } = {}) {
  const p = norm(phone);
  const acct = Number(accountId) > 0 ? Number(accountId) : null;
  if (!p && !acct) return [];
  const since = Date.now() - days * 86400000;
  let rows = [];
  if (await ensureTable()) {
    const res = await db().query(
      `SELECT phone, account_id, type, chat_id, data, at FROM bot_customer_events
        WHERE (phone = $1 OR ($2::bigint IS NOT NULL AND account_id = $2::bigint)) AND at > $3
        ORDER BY at DESC LIMIT $4`,
      [p, acct, new Date(since).toISOString(), limit],
      null,
    );
    if (res && res.rows)
      rows = res.rows.map((r) => ({
        phone: r.phone,
        accountId: r.account_id == null ? null : Number(r.account_id),
        type: r.type,
        chatId: r.chat_id,
        data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data || {},
        at: new Date(r.at).toISOString(),
      }));
  }
  rows = rows.concat(readFallback({ phone: p, accountId: acct, since }));
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

// A placed order as event facts — the same for a live punch and the backfill.
// Against the customer's number when they ordered themselves, against their
// portal account when an agent ordered for them.
function orderFacts(order) {
  // The agent's cart keeps the account object as order.customer; the bot's, the number.
  const who = norm(typeof order.customer === 'string' ? order.customer : order.chatId);
  const byStaff = isStaff(who);
  const placedLines = (order.lines || []).filter((l) => l.partNo && l.source !== 'unidentified');
  const rateOf = (l) => Number(l.rate || l.price || 0);
  return {
    phone: byStaff ? null : who,
    accountId: (order.portalCustomer && order.portalCustomer.buyerId) || (order.customer && typeof order.customer === 'object' && order.customer.buyerId) || null,
    chatId: order.chatId,
    orderId: order.id,
    so: order.soNumber || null,
    via: byStaff ? 'agent' : 'self',
    ...(byStaff ? { by: ((config.creation && config.creation.team) || {})[who] || null } : {}),
    lines: placedLines.slice(0, 60).map((l) => ({ partNo: l.partNo, qty: Number(l.qty) || 0, rate: rateOf(l) || null, mrp: Number(l.mrp) || null, disc: Number(l.discountPercent) || null })),
    value: Math.round(placedLines.reduce((s, l) => s + rateOf(l) * (Number(l.qty) || 0), 0)),
  };
}
// One inbound chat-log entry (core/chatLog) as message facts — the backfill's
// reading of what message() records live.
function messageFacts(entry) {
  const body = String(entry.text || '');
  const typedText = entry.kind === 'text' ? body : '';
  const lang = typedText.trim() ? require('../lang').detect(typedText) : null;
  return {
    phone: entry.phone,
    chatId: entry.chatId,
    kind: ['voice', 'photo', 'file'].includes(entry.kind) ? entry.kind : 'text',
    ...(lang ? { lang } : {}),
    chars: typedText.trim().length,
    hasPartNo: hasPartNumber(typedText),
    asks: asksIn(typedText),
    ...(entry.group ? { group: true } : {}),
  };
}

// ---------------------------------------------------------------- the hooks
// One inbound message. Called once per message from the customer bot.
function message(m, { text } = {}) {
  if (!m || !m.from) return null;
  if (m.id) {
    if (seenMessages.has(m.id)) return null;
    seenMessages.set(m.id, Date.now());
    if (seenMessages.size > 5000) for (const k of [...seenMessages.keys()].slice(0, 1000)) seenMessages.delete(k);
  }
  const body = String(text != null ? text : m.body || '');
  const kind = kindOf(m);
  const lang = body.trim() ? require('../lang').detect(body) : null;
  return record('message', {
    phone: m.from,
    chatId: m.chatId,
    kind,
    ...(lang ? { lang } : {}),
    chars: body.trim().length,
    hasPartNo: hasPartNumber(body),
    asks: asksIn(body),
    ...(m.isGroup ? { group: true } : {}),
  });
}

// ALTERNATIVES: parts we offered when they asked for one we could not name
// outright (find_part "options"). Taking one of them is an accepted
// alternative; asking for a person instead, soon after, is a turned-down one.
const OFFER_MS = 2 * 60 * 60 * 1000;
const offered = new Map(); // chatId -> { parts:Set, at, phone }
function optionsOffered(chatId, phone, parts) {
  const list = [...new Set((parts || []).map((p) => String(p || '').toUpperCase()).filter(Boolean))];
  if (!chatId || list.length < 2) return null;
  offered.set(chatId, { parts: new Set(list), at: Date.now(), phone });
  return record('options_offered', { phone, chatId, parts: list.slice(0, 10) });
}
const normNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function tookPart(chatId, phone, partNo) {
  const o = offered.get(chatId);
  if (!o || Date.now() - o.at > OFFER_MS) return null;
  const hit = [...o.parts].find((p) => normNo(p) === normNo(partNo));
  if (!hit) return null;
  offered.delete(chatId);
  return record('alternative_accepted', { phone: phone || o.phone, chatId, partNo: hit, of: o.parts.size });
}
function turnedDown(chatId, phone, how) {
  const o = offered.get(chatId);
  if (!o || Date.now() - o.at > OFFER_MS) return null;
  offered.delete(chatId);
  return record('alternative_rejected', { phone: phone || o.phone, chatId, offered: o.parts.size, how });
}

module.exports = {
  record,
  list,
  flush,
  orderFacts,
  messageFacts,
  ensureTable,
  message,
  optionsOffered,
  tookPart,
  turnedDown,
  asksIn,
  hasPartNumber,
  kindOf,
  isStaff,
  norm,
  TYPES,
  KEEP_DAYS,
  _reset: () => {
    staffCache = null;
    tableReady = false;
    offered.clear();
    seenMessages.clear();
  },
  _fallbackFile: fallbackFile,
};
