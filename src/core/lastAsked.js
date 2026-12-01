'use strict';
// THE BOT'S LATEST QUESTION IN EACH CHAT (founder, 1 Dec: "check ronak msg log why bot punch advance order when he
// setup discount"; live, Ronak 12:30–12:43 IST: "Advance order book kar dun? haan / nahi" for BALAJI EXTRUSION
// MACHINES, then "Isi customer ka discount setup karein? (haan / nahi)" — his "haan" to the discount was read as a
// yes to the 13-minute-old advance question and booked order 4764). Every message the bot sends that asks something
// is noted here (wa/transport.watched), so an older question can see a newer one was asked after it and leave the
// answer to that one.
const slot = require('./chatState').slot('lastAsked', { maxAgeMs: 4 * 24 * 60 * 60 * 1000 }); // chatId -> { at, text }

// A question: a "?" in its last lines, or a "haan / nahi" choice.
function isQuestion(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const tail = s.split('\n').slice(-3).join('\n');
  return /\?/.test(tail) || /\bhaan\b\s*\*?\s*\/\s*\*?\s*nahi\b/i.test(tail) || /\byes\s*\/\s*no\b/i.test(tail);
}

function note(chatId, text, at = Date.now()) {
  if (!chatId || !isQuestion(text)) return;
  const s = String(text);
  slot.set(String(chatId), { at, text: s.length > 600 ? s.slice(0, 300) + '\n…\n' + s.slice(-300) : s });
}

// -> the bot's question in this chat asked after `since` that is not `isOurs`, or null.
function newerThan(chatId, since, isOurs = () => false) {
  const last = slot.get(String(chatId || ''));
  if (!last || !(Number(last.at) > Number(since || 0) + 1500)) return null;
  return isOurs(last.text || '') ? null : last;
}

module.exports = { note, newerThan, isQuestion, _slot: slot };
