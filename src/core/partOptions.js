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
  // One part too: the bot's own card for the one close part, "1" is it (core/optionCard).
  if (!chatId || list.length < 1) return;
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
    .map(({ p, c }) => ({ partNo: p, asked: c.asked, parts: c.parts, shownAt: c.shownAt || 0 }));
}

// EVERY CHOICE LEFT, WRITTEN OUT WITH ITS NAME AND STOCK (founder, 3 Nov: "when bot get similar
// part like this it show all option with there stock + part name"; live, Shubham Maurya's
// eight wiper sizes: each had an in-stock CTWBSI26P and a CTWIPER that was not, the bot said
// "options hain, serial number bhejiye" three times and showed none, and the wrong ones
// went in by hand). What is in stock first. byAsked: [[asked, [partNo]]]; lines: the portal's.
function heldText(byAsked, lines, t) {
  const key = (l) => norm(l && (l.partNo || l.item));
  const { shortLine } = require('./partCard');
  // The whole count at their branch when it was read (part_details'), else what was checked.
  const countOf = (l) => Math.floor(Number(l.stockTotal != null ? l.stockTotal : l.available) || 0);
  const chooseFrom = [];
  const blocks = byAsked.map(([asked, parts], i) => {
    const rows = parts
      .map((p) => (lines || []).find((l) => key(l) === norm(p)) || { partNo: p, available: 0 })
      .sort((a, b) => (countOf(b) > 0) - (countOf(a) > 0));
    const letter = (n) => String.fromCharCode(97 + n);
    chooseFrom.push({ asked, options: rows.map((l, n) => ({ mark: `${i + 1}${letter(n)}`, partNo: l.partNo || l.item, inStock: countOf(l) > 0 })) });
    return [
      `*${i + 1}. ${asked}*`,
      ...rows.map((l, n) => {
        const have = countOf(l) > 0;
        const stock = have ? t(`✅ In stock (${countOf(l)})`, `✅ Stock mein (${countOf(l)})`) : t('❌ Not available', '❌ Stock mein nahi');
        const other = (l.otherBranches || []).map((b) => `${b.name} ${b.qty}`).join(', ');
        return `${letter(n)}) ${shortLine(l, t, 1).replace(/^•\s*/, '')} — ${stock}${other ? ` · 📍 ${other}` : ''}`;
      }),
    ].join('\n');
  });
  const text = [
    t('🔎 *More than one part fits — which one?*', '🔎 *Ek se zyada part mile — kaunsa chahiye?*'),
    ...blocks,
    t('Reply with number + letter for each, e.g. *1a 2b*.', 'Har ek ka number + letter bhejiye, jaise *1a 2b*.'),
  ].join('\n');
  return { text, chooseFrom };
}

// A PART FOUND IN PLACE OF THE NUMBER THEY WROTE (founder's report, 3 Nov, Car Shoppe: "17821M55R00
// Bracket", not on the portal, was answered with 71821M55R00, a bumper, without a word). Kept for
// the next stock answer, which says so and asks; asked once.
const instead = chatState.slot('partOptions.instead', { maxAgeMs: 30 * 60 * 1000 }); // chatId -> { PARTNO: asked }
function noteInstead(chatId, parts, asked) {
  if (!chatId || !asked) return;
  const all = { ...(instead.get(chatId) || {}) };
  for (const p of parts || []) if (norm(p) && norm(p) !== norm(asked)) all[norm(p)] = String(asked);
  instead.set(chatId, all);
}
function takeInstead(chatId, partNos) {
  const all = { ...((chatId && instead.get(chatId)) || {}) };
  const out = [];
  for (const p of partNos || []) {
    if (all[norm(p)]) {
      out.push({ partNo: p, asked: all[norm(p)] });
      delete all[norm(p)];
    }
  }
  if (out.length) instead.set(chatId, all);
  return out;
}

const ASK = (n) => `Kaunsa chahiye? Serial number bhejiye (${Array.from({ length: Math.min(n, 5) }, (_, i) => i + 1).join(n === 2 ? ' ya ' : ', ')}).`;

module.exports = { noteInstead, takeInstead, set, get, clear, pick, ASK, markChoice, markShown, unchosen, heldText };
