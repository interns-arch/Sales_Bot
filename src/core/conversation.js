'use strict';
// What we were just talking about.
//
// Until now every message was handled in isolation. That is what makes a bot
// feel like a bot: the customer writes "pakka?" or "Wait" or "This also" and
// the reply either ignores it or asks them to repeat themselves. In the Kalra
// Motor replay 62 messages got no answer at all, and a good number of them
// were only understandable in the light of the message before.
//
// Kept deliberately small:
//
//   * the last MAX turns of the chat, both sides
//   * one line of state the customer can hear — what is in their cart
//   * how they write: language, and formal or casual
//
// Persisted with everything else, so a restart does not wipe the thread of a
// conversation that is still going on.
const store = require('../store');
const lang = require('./lang');

// SUMMARY + THE LAST 20 (founder, 10 Oct: "add context summarization plus
// last n = 20 msg in all the memory"). The last MAX turns are kept word for
// word (up to TURN_CHARS each — a 23-line list is not cut at 300 any more);
// what leaves them is folded into a running summary, by the model a few turns
// at a time (FOLD_BATCH), plainly when there is no model. A chat quiet for
// MAX_AGE_MS is folded whole into the summary rather than thrown away — this
// morning's message still is not answered with last night's subject, because
// the summary says when it was — and the summary itself lasts SUMMARY_AGE_MS.
// "Hi" (clear) wipes both.
const MAX = Number(process.env.CONVERSATION_KEEP || 20);
const TURN_CHARS = 1500;
const FOLD_BATCH = 6;
const SUMMARY_CHARS = 1500;
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const SUMMARY_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function bank() {
  const s = store.load();
  if (!s.conversations) s.conversations = {};
  return s.conversations;
}

const label = (x) => `${x.role === 'customer' ? 'Customer' : x.role === 'admin' ? 'Admin' + (x.by ? ' (' + x.by + ')' : '') + ' — a person at our shop' : 'Us'}: ${x.text}`;
const when = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// The plain fold, when there is no model: who said what, shortened, newest last.
function plainFold(summary, gone) {
  const lines = gone.map((x) => `[${when(x.at)}] ${label({ ...x, text: String(x.text).slice(0, 140) })}`);
  const all = [summary, ...lines].filter(Boolean).join('\n');
  return all.length > SUMMARY_CHARS ? '…' + all.slice(-SUMMARY_CHARS) : all;
}

const folding = new Set();
// The turns waiting in t.pending go into t.summary — by the model, in the background.
async function fold(chatId) {
  const t = bank()[chatId];
  if (!t || !t.pending || !t.pending.length || folding.has(chatId)) return;
  folding.add(chatId);
  const gone = t.pending.splice(0, t.pending.length);
  try {
    const ai = require('./ai');
    let next = null;
    if (ai.modelAvailable() || ai._stubbed()) {
      const r = await ai
        ._model(
          'You keep a running summary of a WhatsApp chat between a car-parts dealer (Cartrends: "Us") and a customer or sales agent ("Customer"). Merge the earlier summary with the new messages into ONE summary of at most 120 words: the customer and parts discussed, quantities, prices quoted, orders and their numbers (ORD-, SO, DSC-, ETA-, CRX-, LRN-), what was agreed, what is still open. Keep every id and number exactly. No greetings or filler. Return ONLY JSON: {"summary": string}.',
          `Earlier summary:\n${t.summary || '(none)'}\n\nNew messages (oldest first, with time):\n${gone.map((x) => `[${when(x.at)}] ${label(x)}`).join('\n')}`,
          { feature: 'chat summary' },
        )
        .catch(() => null);
      if (r && r.summary) next = String(r.summary).slice(0, SUMMARY_CHARS);
    }
    t.summary = next || plainFold(t.summary, gone);
    t.summaryAt = Date.now();
    store.save();
  } finally {
    folding.delete(chatId);
  }
}

function thread(chatId) {
  const b = bank();
  if (!b[chatId]) b[chatId] = { turns: [], at: Date.now() };
  const t = b[chatId];
  // Quiet since yesterday: the turns go into the summary (plainly, now), the
  // summary only after SUMMARY_AGE_MS.
  if (Date.now() - (t.at || 0) > MAX_AGE_MS && t.turns.length) {
    t.summary = plainFold(t.summary, [...(t.pending || []), ...t.turns]);
    t.summaryAt = Date.now();
    t.pending = [];
    t.turns = [];
  }
  if (t.summary && Date.now() - (t.summaryAt || t.at || 0) > SUMMARY_AGE_MS) {
    t.summary = null;
    t.pending = [];
  }
  return t;
}

// `by`: who typed it, for a person at the shop answering by hand (core/takeover).
function record(chatId, role, text, by) {
  if (!chatId || !text) return;
  const t = thread(chatId);
  const line = String(text).replace(/\s+/g, ' ').trim().slice(0, TURN_CHARS);
  if (!line) return;
  t.turns.push({ role, text: line, at: Date.now(), ...(by ? { by: String(by).slice(0, 40) } : {}) });
  if (t.turns.length > MAX) {
    t.pending = (t.pending || []).concat(t.turns.splice(0, t.turns.length - MAX));
    if (t.pending.length >= FOLD_BATCH) fold(chatId).catch(() => {});
  }
  t.at = Date.now();
  store.save();
}

// The running summary of what came before the last MAX turns, or null.
function summary(chatId) {
  const t = thread(chatId);
  const waiting = (t.pending || []).length ? plainFold(null, t.pending) : '';
  const all = [t.summary, waiting].filter(Boolean).join('\n');
  return all || null;
}

// The recent exchange, oldest first, as plain text a model can read — the
// summary of what came before it first.
function recent(chatId, n) {
  const t = thread(chatId);
  const sum = summary(chatId);
  const last = t.turns.slice(-(n || MAX)).map(label).join('\n');
  return sum ? `Earlier in this chat (summary): ${sum}\n${last}` : last;
}

function turns(chatId) {
  return thread(chatId).turns.slice();
}

// How this customer writes. `language` is the sticky one from lang.js;
// formality is read fresh each time because the same person is brisk in the
// morning and polite when they need a favour.
const FORMAL = /\b(sir|please|kindly|madam|respected|regards|dear)\b/i;
const CASUAL = /\b(bhai|yaar|arre|bro|dude|ji haan|abey)\b|😂|😅|🙏/i;

function styleOf(chatId, text) {
  const t = String(text || '');
  let formality = 'neutral';
  if (CASUAL.test(t)) formality = 'casual';
  else if (FORMAL.test(t)) formality = 'formal';
  return { language: lang.of(chatId), formality };
}

function clear(chatId) {
  delete bank()[chatId];
  store.save();
}

module.exports = { record, recent, turns, summary, styleOf, clear, MAX, _fold: fold };
