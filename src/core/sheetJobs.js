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
    `If they ask what is available, or about that list, point them to that file (and its numbers above) — do not ask which part.`
  );
}

module.exports = { ackText, ackMin, minutesFor, done, last, brief, countLines, _reset: () => sent.clear() };
