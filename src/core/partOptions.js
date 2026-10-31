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

// A SEARCH THAT FOUND SEVERAL PARTS FOR ONE THING ASKED is a choice still to
// make (founder, 31 Oct, Shubham Singh: "if multiple part present then why bot
// not show" — "cartrend horn" found two horns and the one out of stock went in
// the cart; "motul 8000 performax" found only the 4100 Ecomile, and it went
// in; "abro 300 mL" put both the 300 ml and the 50 ml in). Each part of it is
// kept with what was asked, until it is shown to them (part_details options)
// and they answer, or they name the part number themselves.
const choices = chatState.slot('partOptions.choices', { maxAgeMs: 6 * 60 * 60 * 1000 }); // chatId -> { PARTNO: { asked, parts, at, shownAt } }
const norm = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function markChoice(chatId, asked, parts) {
  const list = (parts || []).map((p) => String((p && p.partNo) || p || '').trim()).filter(Boolean);
  if (!chatId || !list.length) return;
  const all = { ...(choices.get(chatId) || {}) };
  for (const p of list) all[norm(p)] = { asked: String(asked || ''), parts: list, at: Date.now(), shownAt: (all[norm(p)] && all[norm(p)].shownAt) || 0 };
  choices.set(chatId, all);
}
function markShown(chatId, parts) {
  const all = choices.get(chatId);
  if (!all) return;
  for (const p of parts || []) if (all[norm(p)]) all[norm(p)].shownAt = Date.now();
  choices.set(chatId, { ...all });
}
// The parts of `partNos` still to be chosen: never shown before this message
// (`since`, when it came), and not named in it (`said`). -> [{ partNo, asked, parts }]
function unchosen(chatId, partNos, said, since) {
  const all = (chatId && choices.get(chatId)) || {};
  const words = norm(said);
  return (partNos || [])
    .map((p) => ({ p, c: all[norm(p)] }))
    .filter(({ p, c }) => c && !(c.shownAt && c.shownAt < since) && !(norm(p) && words.includes(norm(p))))
    .map(({ p, c }) => ({ partNo: p, asked: c.asked, parts: c.parts }));
}

const ASK = (n) => `Kaunsa chahiye? Serial number bhejiye (${Array.from({ length: Math.min(n, 5) }, (_, i) => i + 1).join(n === 2 ? ' ya ' : ', ')}).`;

module.exports = { set, get, clear, pick, ASK, markChoice, markShown, unchosen };
