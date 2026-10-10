'use strict';
// ONE ORDER, HELD UNTIL PRATEEK SIR HAS ANSWERED EVERY LINE (founder, 10 Oct:
// "if any multiple option part send to prateek sir untill sir not reply bot
// don't send available stock . bot send part detail when prateek sir reply
// all question answer (and bot search all that part on dealer portal) and
// then finally give result to customer where 1 msg has stock available, 1 msg
// has eta order and one which not available").
//
// The order's lines are kept with the questions asked about them
// (core/escalation, batchId). Each answer fills its line — the part he chose,
// or "not available" — and the last one runs the whole order again on the
// portal (customerBot.processOrderLines, fromBatch), so the result comes as
// one: in stock, on order, not available.
const store = require('../store');
const chatState = require('./chatState');

const batches = chatState.slot('partBatch', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 }); // PB-n -> batch

function nextId() {
  let n = 0;
  for (const [k] of batches.entries()) n = Math.max(n, parseInt(String(k).split('-')[1], 10) || 0);
  return `PB-${n + 1}`;
}

// The order as it came in, kept to be run again.
function open(m, lines, heading, opts) {
  const id = nextId();
  batches.set(id, {
    id,
    chatId: m.chatId,
    from: store.normPhone(m.from),
    profileName: m.profileName || null,
    body: String(m.body || '').slice(0, 2000),
    heading: heading || null,
    opts: { ...(opts || {}), fromBatch: true },
    lines: (lines || []).map((l) => ({ item: l.item, qty: l.qty, qtyMissing: l.qtyMissing || undefined, requested: l.requested || undefined, unit: l.unit || undefined, ref: l.ref || undefined, key: l.key || undefined })),
    waiting: {}, // question id -> what was asked
    answers: {}, // what was asked -> part no. | null (not available)
    at: Date.now(),
  });
  return id;
}

function add(batchId, questionId, asked) {
  const b = batches.get(batchId);
  if (!b || !questionId) return;
  b.waiting[String(questionId)] = asked;
  batches.set(batchId, b);
}

// A question asked could not be sent: the line is run as it was.
function drop(batchId) {
  const b = batches.get(batchId);
  if (b && !Object.keys(b.waiting).length) batches.delete(batchId);
}

const left = (b) => Object.keys(b.waiting).filter((q) => !(b.waiting[q] in b.answers));

// His answer to one question. -> { done, left } ; runs the order when done.
async function answered(bot, e, partNo) {
  const b = batches.get(e.batchId);
  if (!b) return { done: false, missing: true };
  const asked = b.waiting[String(e.id)] || e.item;
  b.answers[asked] = partNo ? String(partNo).trim() : null;
  batches.set(b.id, b);
  const rest = left(b);
  store.log('partBatch', `${b.id}: #${e.id} "${asked}" -> ${partNo || 'not available'}; ${rest.length} still waiting`);
  if (rest.length) return { done: false, left: rest.length };
  await finish(bot, b.id);
  return { done: true, left: 0 };
}

// Every answer in: the whole order once more, on the portal, as one result.
async function finish(bot, id) {
  const b = batches.get(id);
  if (!b) return false;
  batches.delete(id);
  const notAvailable = [];
  const lines = b.lines
    .map((l) => {
      const asked = l.requested || l.item;
      if (!(asked in b.answers)) return l;
      const chosen = b.answers[asked];
      if (!chosen) {
        notAvailable.push(`${asked}${Number(l.qty) > 1 ? ' x' + l.qty : ''}`);
        return null;
      }
      return { ...l, item: chosen, requested: undefined };
    })
    .filter(Boolean);
  const lang = require('./lang');
  const t = lang.for(b.chatId);
  const reply = async (text) => {
    if (!text) return true;
    const mid = await bot.transport.sendToChat(b.chatId, text);
    if (bot.recordOutgoing) bot.recordOutgoing(b.chatId, mid, text);
    return true;
  };
  await reply(t('✅ Prateek Sir has confirmed the parts — here is the full result:', '✅ Prateek Sir ne parts confirm kar diye — poora result:'));
  const m = { from: b.from, chatId: b.chatId, body: b.body, isGroup: false, mediaType: 'text', profileName: b.profileName, _batch: id };
  store.log('partBatch', `${id}: all answered — running ${lines.length} line(s) again${notAvailable.length ? `, not available: ${notAvailable.join(', ')}` : ''}`);
  try {
    if (lines.length) await bot.processOrderLines(m, lines, reply, b.heading, b.opts);
    // What Prateek Sir said is not available: its own message.
    if (notAvailable.length)
      await reply(t(`❌ *Not available* (confirmed by Prateek Sir):\n${notAvailable.map((x) => '• ' + x).join('\n')}`, `❌ *Available nahi hai* (Prateek Sir ne confirm kiya):\n${notAvailable.map((x) => '• ' + x).join('\n')}`));
  } catch (err) {
    store.log('partBatch', `${id}: could not run the order again: ${String((err && err.message) || err).slice(0, 120)}`);
    await reply(t('Sorry — the result could not be put together just now. Please send the list again.', 'Maaf kijiye — abhi result nahi ban paya. List dobara bhej dijiye.'));
  }
  return true;
}

const get = (id) => batches.get(id) || null;

module.exports = { open, add, drop, answered, finish, get };
