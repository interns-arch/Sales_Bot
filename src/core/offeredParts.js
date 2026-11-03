'use strict';
// THE PARTS THEY SEARCHED ONE BY ONE, BROUGHT TOGETHER TO ORDER (founder, 3 Nov, Khalsa Motors:
// "in last bot compile all the available parts to punch order"; live: 11710M67L10, then
// 55810M78L00, then 55810M75J..., and each answer asked only about its own part). What was
// offered with a quantity is kept per chat until it is ordered, declined or they start again.
const store = require('../store');
const slot = require('./chatState').slot('offeredParts');

const keyOf = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const lineKey = (l) => keyOf(l && (l.partNo || l.item));

function note(chatId, lines) {
  const row = slot.get(chatId) || { at: 0, lines: [] };
  for (const l of lines || []) {
    const k = lineKey(l);
    if (!k) continue;
    row.lines = row.lines.filter((x) => lineKey(x) !== k);
    const { raw, ...kept } = l;
    row.lines.push(kept);
  }
  row.lines = row.lines.slice(-30);
  row.at = Date.now();
  slot.set(chatId, row);
  store.save();
}

// None named: all of them.
function forget(chatId, partNumbers) {
  const row = slot.get(chatId);
  if (!row) return;
  if (!partNumbers || !partNumbers.length) {
    slot.delete(chatId);
  } else {
    const out = new Set(partNumbers.map(keyOf));
    row.lines = row.lines.filter((x) => !out.has(lineKey(x)));
    if (row.lines.length) slot.set(chatId, row);
    else slot.delete(chatId);
  }
  store.save();
}

// What they were offered before, other than these: first the cart's, then the rest.
function earlier(chatId, shown, cartLines = []) {
  const now = new Set((shown || []).map(lineKey));
  const out = new Map();
  for (const l of cartLines || []) if (lineKey(l) && !now.has(lineKey(l))) out.set(lineKey(l), { ...l, inCart: true });
  const row = slot.get(chatId);
  for (const l of (row && row.lines) || []) if (!now.has(lineKey(l)) && !out.has(lineKey(l))) out.set(lineKey(l), l);
  return [...out.values()];
}

const inStock = (l) => l.source !== 'unavailable' && Number(l.available) > 0;

// One message: what is there to order, what would follow as an advance order, and the question.
// withLater false: no advance orders here, so only what is there.
function text(lines, t, { withLater = true } = {}) {
  const { shortLine } = require('./partCard');
  const qtyOf = (l) => Math.max(1, Number(l.qty) || 1);
  const ready = lines.filter(inStock).map((l) => shortLine(l, t, Math.min(qtyOf(l), Math.floor(Number(l.available)))));
  const later = !withLater
    ? []
    : lines.map((l) => (!inStock(l) ? shortLine(l, t, qtyOf(l)) : Number(l.available) < qtyOf(l) ? shortLine(l, t, qtyOf(l) - Math.floor(Number(l.available))) : null)).filter(Boolean);
  return [
    t('🛒 *All your parts — in stock now:*', '🛒 *Aapke saare parts — stock mein hain:*'),
    ...ready,
    ...(later.length ? [t('⏳ *Not in stock (advance order):*', '⏳ *Stock mein nahi (advance order):*'), ...later] : []),
    later.length
      ? t('Shall I place the order for what is in stock? The rest can go as an advance order right after it. (yes / no)', 'Jo stock mein hai uska order laga dun? Baaki parts ka advance order uske turant baad ho jayega. (haan / nahi)')
      : t('Shall I place the order for all of these? (yes / no)', 'In sab ka order place kar dun? (haan / nahi)'),
  ].join('\n');
}

module.exports = { note, forget, earlier, inStock, text };
