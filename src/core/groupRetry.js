'use strict';
// GROUP POSTS THE GROUP NUMBER REFUSED, SENT ONCE IT WORKS AGAIN (founder, 14 Dec: "check whatsapp group is all invoices
// bot has to send which is in queue and not send"; live 14 Dec 10:00–11:45 IST: the Whapi channel lost its WhatsApp login
// — every post answered 401 "need channel authorization" — and 4 bills, 3 dispatch messages, a delivered message, an SO
// PDF and 7 Sales Invoice copies were never sent: a bill was tried 3 times in 40 minutes, the rest waited for a "next
// round" of the 15-minute portal read, which is off since 20 Nov).
//
// A refused order document (bill, SO PDF, dispatched / delivered message, Sales Invoice copy) is kept here, in
// state.json, with what is needed to send it again. Every 5 minutes the oldest is tried; when it goes the rest follow
// in the same round, when it is refused again the round stops (the number is still down). Kept 3 days, then dropped
// with a log line. Each kind is sent by the module that owns it (handle()), which marks it sent there as usual; a
// handler answers true when it was sent OR there is nothing left to send (already sent some other way).
//
//   GROUP_RETRY=off   nothing is kept or tried again (back to before)
const store = require('../store');
const chatState = require('./chatState');

const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const EVERY_MS = 5 * 60 * 1000;
const waiting = chatState.slot('groupRetry.waiting', { maxAgeMs: KEEP_MS }); // key -> { kind, args, at, tries, label }
const handlers = new Map(); // kind -> async (bot, args) => true when sent
let timer = null;
let running = false;

const on = () => !/^(off|false|0|no)$/i.test(String(process.env.GROUP_RETRY || '').trim());

function handle(kind, fn) {
  handlers.set(kind, fn);
}

// A refused post, kept to be sent again. Kept once per key: a second refusal keeps the first time.
function add(key, kind, args, label) {
  if (!on()) return;
  const k = String(key);
  const was = waiting.get(k);
  waiting.set(k, { kind, args, label: label || k, at: (was && was.at) || Date.now(), tries: ((was && was.tries) || 0) + (was ? 1 : 0) });
  if (!was) store.log('group-retry', `${label || k}: refused by the group number — kept, tried again every 5 min once it works`);
}

function drop(key) {
  waiting.delete(String(key));
}

function list() {
  const out = [];
  for (const [k, v] of waiting.entries()) out.push({ key: k, ...v });
  return out.sort((a, b) => a.at - b.at);
}

// One round. -> { sent, failed, dropped }
async function runOnce(bot) {
  const r = { sent: 0, failed: 0, dropped: 0 };
  if (running || !on()) return r;
  running = true;
  try {
    for (const item of list()) {
      if (Date.now() - item.at > KEEP_MS) {
        drop(item.key);
        r.dropped++;
        store.log('group-retry', `${item.label}: still not sent after 3 days — dropped`);
        continue;
      }
      const fn = handlers.get(item.kind);
      if (!fn) continue; // its module not loaded yet: next round
      // Taken off first: a handler that is refused again puts it back (add), keeping its first time.
      drop(item.key);
      let ok = false;
      try {
        ok = Boolean(await fn(bot, item.args));
      } catch (e) {
        store.log('group-retry', `${item.label}: failed — ` + String((e && e.message) || e).slice(0, 120));
      }
      if (ok) {
        r.sent++;
        store.log('group-retry', `${item.label}: sent now (kept since ${new Date(item.at).toISOString().slice(11, 16)} UTC)`);
        continue;
      }
      // Refused again: back on the list with its first time (as its handler put it back, if it did).
      const back = waiting.get(item.key) || { kind: item.kind, args: item.args, label: item.label };
      waiting.set(item.key, { ...back, at: item.at, tries: (item.tries || 0) + 1 });
      r.failed++;
      break; // the number is still refusing: the rest wait for the next round
    }
  } finally {
    running = false;
  }
  return r;
}

function start(bot) {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => runOnce(bot).catch((e) => store.log('group-retry', 'round failed: ' + String((e && e.message) || e).slice(0, 100))), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { add, drop, list, handle, runOnce, start, on };
