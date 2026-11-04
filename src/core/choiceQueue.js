'use strict';
// LINES WITH SEVERAL MATCHES, ASKED ONE BY ONE (founder, 8 Oct: "in multiple
// part available bot ask agent/customer which one one by one and then give
// final draft of available part cart"). A list reply shows what is in stock,
// on order and not on the portal; every line that matched several parts is
// then asked about in turn — "1", "2", a part number, "skip", or "sab 1st" for
// the first option of all the rest — and the final draft comes after the last.
//
// Live the same day (Shubham Maurya, a 23-line photo): the lines were shown
// together and he answered "Sabke 1st wale part", "20 ka 1st / 21 ka 1st"; none
// of it was understood and nothing went into the cart.
const lang = require('./lang');
const chatState = require('./chatState');

const TTL_MS = 60 * 60 * 1000;
const slot = chatState.slot('choiceQueue', { maxAgeMs: TTL_MS }); // chatId -> { at, idx, items, mode, ctx, picked }

// items: [{ asked, qty, top: [{ partNo, name }] }]
// mode: 'draft' (into the cart), 'held' (a salesman with no customer yet),
// 'inquiry' (an enquiry-only number: answered, never carted).
function start(chatId, items, { mode = 'draft', ctx = null, showCount = false } = {}) {
  const list = (items || []).filter((c) => c && c.top && c.top.length);
  if (!chatId || !list.length) return null;
  slot.set(chatId, { at: Date.now(), idx: 0, items: list.map((c) => ({ asked: c.asked, qty: Number(c.qty) || 1, ...(c.near ? { near: true } : {}), top: c.top.slice(0, 6).map((o) => ({ partNo: o.partNo, name: o.name || null, ...(o.stock === undefined ? {} : { stock: o.stock }) })) })), mode, ctx, showCount, picked: [] });
  return slot.get(chatId);
}
// Each option's stock, what is here first (founder, 3 Nov: "it show all option
// with there stock + part name"). The options as they were if it cannot be read.
// `available` stops at the quantity asked, so a large one reads what is really there.
const HOW_MANY_HERE = 9999;
async function withStock(items, ctx) {
  const key = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const parts = [...new Set((items || []).flatMap((c) => (c.top || []).map((o) => o.partNo)).filter(Boolean))];
  if (!parts.length) return items;
  const read = await require('./availability')
    .resolve(parts.map((p) => ({ item: p, qty: HOW_MANY_HERE, requested: p })), ctx)
    .catch(() => null);
  if (!read) return items;
  const stock = new Map(read.map((l) => [key(l.partNo || l.item), Math.floor(Number(l.available) || 0)]));
  return items.map((c) => ({
    ...c,
    top: c.top.map((o) => ({ ...o, stock: stock.get(key(o.partNo)) })).sort((a, b) => (b.stock > 0) - (a.stock > 0)),
  }));
}
function get(chatId) {
  const q = slot.get(chatId);
  return q && Date.now() - q.at < TTL_MS && q.idx < q.items.length ? q : null;
}
function clear(chatId) {
  slot.delete(chatId);
}

const cleanName = (n) =>
  String(n || '')
    .replace(/\s*#\S+\s*$/, '')
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean)
    .join(' | ')
    .slice(0, 60);

// The question for the line the queue is on.
function question(chatId) {
  const q = get(chatId);
  if (!q) return null;
  const t = lang.for(chatId);
  const c = q.items[q.idx];
  const stockOf = (o) => {
    if (o.stock === undefined) return '';
    if (!(o.stock > 0)) return ' — ' + t('❌ Not available', '❌ Stock mein nahi');
    return ' — ' + t('✅ In stock', '✅ Stock mein') + (q.showCount ? ` (${o.stock})` : '');
  };
  const opts = c.top.map((o, i) => `${i + 1}. *${o.partNo}*${o.name ? ' — ' + cleanName(o.name) : ''}${stockOf(o)}`).join('\n');
  const more = q.items.length - q.idx - 1;
  return [
    `❓ *${q.idx + 1}/${q.items.length} — ${c.asked}${c.qty ? ' x' + c.qty : ''}*`,
    c.near ? t('This exact number was not found. The closest, send its number:', 'Ye exact number nahi mila. Milta-julta, number bhejiye:') : t('Which one? Send its number:', 'Kaunsa part? Number bhejiye:'),
    opts,
    t(
      `_(skip = not needed${more ? ' · "all 1st" = the first option for the rest' : ''})_`,
      `_(skip = ye nahi chahiye${more ? ' · "sab 1st" = baaki sab mein pehla' : ''})_`,
    ),
  ].join('\n');
}

const ORD = { '1st': 1, first: 1, pehla: 1, pehle: 1, pahla: 1, ek: 1, '2nd': 2, second: 2, dusra: 2, doosra: 2, do: 2, '3rd': 3, third: 3, teesra: 3, tisra: 3, '4th': 4, '5th': 5, '6th': 6 };
const SKIP = /^(skip|skp|chhodo|chodo|chhod do|chod do|rehne do|rahne do|nahi|nhi|na|no|none|koi nahi|koi nhi|mat|nahi chahiye|nhi chahiye|cancel)\.?$/i;
const ALL_FIRST = /^(?:(?:sab|sabhi|sabke|sab ke|saare|sare|all|baaki|baki)\s+(?:mein\s+|me\s+|ka\s+|ke\s+)?)(?:1st|first|pehla|pehle|pahla|1)(?:\s+(?:wala|wale|vala|vale|option|part))*$/i;

// The answer to the open question. -> { pick: index } | { partNo } | { skip } |
// { allFirst } | null (not an answer: the message is for the normal flow).
function read(chatId, text) {
  const q = get(chatId);
  if (!q) return null;
  const s = String(text || '').trim().replace(/[.!]+$/, '');
  if (!s) return null;
  const c = q.items[q.idx];
  if (SKIP.test(s)) return { skip: true };
  if (ALL_FIRST.test(s)) return { allFirst: true };
  const n = s.match(/^(?:no\.?\s*|number\s*|option\s*)?(\d{1,2})(?:\s*(?:no\.?|number|wala|wale|vala|option))?$/i);
  if (n && Number(n[1]) >= 1 && Number(n[1]) <= c.top.length) return { pick: Number(n[1]) - 1 };
  const w = s.toLowerCase().replace(/\s+(wala|wale|vala|vale|option|part)$/, '');
  if (ORD[w] && ORD[w] <= c.top.length) return { pick: ORD[w] - 1 };
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const byNo = c.top.findIndex((o) => norm(o.partNo) === norm(s));
  if (byNo >= 0) return { pick: byNo };
  return null;
}

// Settles the open line; -> the picks made [{ partNo, qty, asked }].
function settle(chatId, answer) {
  const q = get(chatId);
  if (!q || !answer) return [];
  const made = [];
  const take = (c, i) => made.push({ partNo: c.top[i].partNo, name: c.top[i].name, qty: c.qty, asked: c.asked });
  if (answer.allFirst) {
    for (let k = q.idx; k < q.items.length; k++) take(q.items[k], 0);
    q.idx = q.items.length;
  } else {
    if (!answer.skip) take(q.items[q.idx], answer.pick);
    q.idx += 1;
  }
  q.picked = (q.picked || []).concat(made);
  q.at = Date.now();
  slot.set(chatId, q);
  return made;
}

// The queue as it was, once finished (for the final draft), or null.
function finished(chatId) {
  const q = slot.get(chatId);
  return q && q.idx >= q.items.length ? q : null;
}

module.exports = { withStock, start, get, clear, question, read, settle, finished, TTL_MS };
