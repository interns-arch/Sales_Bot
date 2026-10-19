'use strict';
// SEVERAL PARTS FIT: CHOOSE BY SERIAL NUMBER FIRST, THEN THE QUANTITY (founder,
// 19 Oct: "if bot has multiple option then it first ask for which part with
// s.no. customer can reply serial no. after confirmation ask for piece of that
// part and remaining flow remain same" — agents and customers alike).
//
// The numbered list last shown in a chat is kept here, so a bare "2" is read
// as the second part of that list — not a quantity, and not left to a guess.
const chatState = require('./chatState');

const shown = chatState.slot('partOptions.shown', { maxAgeMs: 6 * 60 * 60 * 1000 }); // chatId -> { parts: [partNo], at }

function set(chatId, parts) {
  const list = (parts || []).map((p) => String(p || '').trim()).filter(Boolean);
  if (!chatId || list.length < 2) return;
  shown.set(chatId, { parts: list, at: Date.now() });
}

const get = (chatId) => (chatId && shown.get(chatId)) || null;
const clear = (chatId) => shown.delete(chatId);

// "2", "2.", "no 2", "option 2", "2 wala" -> the part number, or null.
function pick(chatId, n) {
  const s = get(chatId);
  const k = Number(String(n == null ? '' : n).replace(/^(no\.?|number|option|s\.?\s?no\.?)\s*/i, '').replace(/\s*(wala|wali|number)?[.)\s]*$/i, ''));
  if (!s || !Number.isInteger(k) || k < 1 || k > s.parts.length) return null;
  return s.parts[k - 1];
}

const ASK = (n) => `Kaunsa chahiye? Serial number bhejiye (${Array.from({ length: Math.min(n, 5) }, (_, i) => i + 1).join(n === 2 ? ' ya ' : ', ')}).`;

module.exports = { set, get, clear, pick, ASK };
