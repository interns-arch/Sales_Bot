'use strict';
// A SHEET BEING CHECKED, AND WHAT WE SENT BACK (founder, 17 Dec; live, Prateek Sir, 2:30 pm: a 152-line PO sheet took
// nearly 4 minutes with nothing said, his "Tell me what is available" was answered "Kis part ke liye check karun
// sir?" right under the availability file, and his "Hi" closed the 129-item cart).
//
//   ackText(n, t)   the line sent at once when a big sheet comes in: how many parts, about how long
//   done(chatId, …) the file sent back, remembered for 2 hours
//   brief(chatId)   that, in words, for the chat reply's brief (core/smallTalk) — so a question right after it
//                   is answered from the file, not with "which part?"
//
//   SHEET_ACK_MIN   lines from which the "checking" line is sent (15)
const KEEP_MS = 2 * 60 * 60 * 1000;
const sent = new Map(); // chatId -> { file, items, inStock, partial, none, at }

const ackMin = () => Math.max(1, Number(process.env.SHEET_ACK_MIN) || 15);
// About 1.5 seconds a line on the live line (152 lines, 3 min 40 s on 17 Dec), at least a minute.
const minutesFor = (n) => Math.max(1, Math.round((Number(n) || 0) * 1.5 / 60));

function ackText(n, t, file) {
  const m = minutesFor(n);
  const f = file ? ` (${file})` : '';
  return t(
    `📄 Got your sheet${f} — ${n} parts. Checking stock for all of them, it takes about ${m} minute${m === 1 ? '' : 's'}. The answer comes as an Excel file here.`,
    `📄 Aapki sheet mil gayi${f} — ${n} parts. Sabka stock check kar raha hoon, lagbhag ${m} minute lagega. Jawab yahin Excel file mein aayega.`,
  );
}

// How the lines stand, from the cart lines after the stock check.
function countLines(lines) {
  let inStock = 0;
  let partial = 0;
  let none = 0;
  for (const l of lines || []) {
    const qty = Number(l.qty) || 1;
    const av = Number(l.available) || 0;
    if (av >= qty) inStock++;
    else if (av > 0) partial++;
    else none++;
  }
  return { items: (lines || []).length, inStock, partial, none };
}

function done(chatId, { file, lines, now = Date.now() } = {}) {
  if (!chatId) return null;
  const c = { file: file || 'the sheet', ...countLines(lines), at: now };
  sent.set(String(chatId), c);
  for (const [k, v] of sent) if (now - v.at > KEEP_MS) sent.delete(k);
  return c;
}

function last(chatId, now = Date.now()) {
  const c = sent.get(String(chatId));
  return c && now - c.at <= KEEP_MS ? c : null;
}

// One line for the chat reply's brief, or ''.
function brief(chatId, now = Date.now()) {
  const c = last(chatId, now);
  if (!c) return '';
  const mins = Math.max(1, Math.round((now - c.at) / 60000));
  return (
    `${mins} min ago we sent them an Excel file "${c.file}" answering the order sheet they sent: ${c.items} items, ` +
    `${c.inStock} fully in stock, ${c.partial} partly, ${c.none} not in stock — with stock and rate for each line, and the cart made from it. ` +
    `If they ask about that list, point them to that file (and its numbers above) — do not ask which part. (Asking for only the available items is handled before you: the cart is cut to what is in stock and sent back.)`
  );
}

// Do they want only what is in stock from that list? Read by the model (founder, 17 Dec: "when he say give only avilable
// part the bot should give only avilable part"; live, Prateek Sir: "Tell me what is available"). Asked only right after
// a sheet we answered, with a cart open. -> true / false (false when the model cannot be asked).
async function asksAvailable(text) {
  const said = String(text || '').trim();
  if (!said) return false;
  const ai = require('./ai');
  if (!(ai.modelAvailable() || ai._stubbed())) return false;
  try {
    const r = await ai._model(
      'A car-parts shop\'s bot just sent a customer an Excel file answering the order list they sent: each line in stock, partly, or not in stock, and a cart made of all of it. The customer then wrote the message below (English, Hindi or Hinglish). Return ONLY JSON {"onlyAvailable": true|false}. onlyAvailable is true when they want only the parts that are in stock / available from that list — "tell me what is available", "jo available hai wahi do", "avl wala bhejo", "stock wala hi", "only available", "jo hai wo bhej do". false for anything else: a new part, a question about one part, price, discount, delivery, a yes/no to the order, a greeting.',
      JSON.stringify({ message: said.slice(0, 300) }),
      { timeoutMs: 8000 },
    );
    return Boolean(r && r.onlyAvailable === true);
  } catch (_) {
    return false;
  }
}

module.exports = { ackText, ackMin, minutesFor, done, last, brief, countLines, asksAvailable, _reset: () => sent.clear() };
