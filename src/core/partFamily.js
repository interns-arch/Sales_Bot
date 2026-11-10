'use strict';
// THE SAME MARUTI PART UNDER ANOTHER NUMBER (founder, 2 Nov: "in dealer portal two
// part has similar but bot only reply one ... after last R(maruti) or P like that on
// part number all are same"). What comes after a Maruti number's last letter is only
// its revision: 33400M68P20 and 33400M68P21 are one part. The portal keeps each as
// its own row with its own stock, so a question about one is answered with all of
// them, and they choose. 4,769 such families in the catalogue on 2 Nov.
//
// THE EXACT NUMBER FIRST (founder, 5 Nov; this replaces "all of them, and they choose"): in stock, only
// that number is answered, with no other. Not in stock, the family's numbers that ARE in stock are shown
// beside it with their real count. None in stock: only that number, not available.
//
// Once per family in a chat, for half an hour: their pick, or the quantity after it,
// is checked again and must not bring the question back.
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const MAX_TWINS = 5;
const MAX_ASKED = 3; // a list has its own road (core/listJob)
const SHOWN_MS = 30 * 60 * 1000;
const WAIT_MS = 15000;
const shown = new Map(); // chatId|STEM -> when

// "33400M68P21" -> "33400M68P"; null when it does not end in a letter and digits.
function stemOf(partNo) {
  const m = norm(partNo).match(/^(.*[A-Z])(\d{1,3})$/);
  return m && m[1].length >= 6 && /\d/.test(m[1]) ? m[1] : null;
}
const revision = (partNo) => Number(norm(partNo).slice(-3).replace(/^\D+/, '')) || 0;

// The family's other numbers in our catalogue, newest revision first. Maruti only.
async function twinsOf(partNo) {
  const stem = stemOf(partNo);
  if (!stem) return [];
  const rows = (await require('./parts').family(stem).catch(() => null)) || [];
  const same = new RegExp('^' + stem + '\\d{1,3}$');
  return rows
    .filter((r) => /^MARUTI/i.test(String(r.brand || '')) && same.test(norm(r.partNo)) && norm(r.partNo) !== norm(partNo))
    .sort((a, b) => revision(b.partNo) - revision(a.partNo))
    .slice(0, MAX_TWINS)
    .map((r) => r.partNo);
}

const isKnown = (l) => Boolean(l) && l.source !== 'unidentified' && l.source !== 'unknown';

// The count at their home branch, read from the stock list: an order check answers only up to the
// quantity asked. null: could not be read.
async function homeStock(partNo, ctx) {
  try {
    const home = Number((ctx && ctx.branchId) || require('../config').dealerPortal.sourceBranchDealerId) || null;
    const res = await require('../integrations/dealerPortal').searchByName(partNo, 3);
    const row = ((res && res.top) || []).find((r) => norm(r.partNo) === norm(partNo));
    if (!row || !home) return null;
    return (row.dealers || []).filter((d) => Number(d.dealerId) === home).reduce((sum, d) => sum + (Number(d.qty) || 0), 0);
  } catch (_) {
    return null;
  }
}

// `asked`: the numbers as written, `lines`: what the portal answered for them, in order.
// -> { add: [{ item, qty, line }], replace: Map (always empty: what they asked for keeps its place),
//      found, instead: [{ asked, parts: [line] }] }
async function expand({ chatId, asked, lines, ctx, qtyOf = () => 1 }) {
  const out = { add: [], replace: new Map(), found: false, instead: [] };
  const run = async () => {
    const seenHere = new Set((asked || []).map(norm));
    for (let i = 0; i < Math.min((asked || []).length, MAX_ASKED); i++) {
      const line = lines[i];
      if (isKnown(line) && Number(line.available) > 0) continue; // the exact number is there: nothing else
      const number = (isKnown(line) && line.partNo) || asked[i];
      const stem = stemOf(number);
      const key = String(chatId) + '|' + stem;
      if (!stem || Date.now() - (shown.get(key) || 0) < SHOWN_MS) continue;
      const twins = (await twinsOf(number)).filter((p) => !seenHere.has(norm(p)));
      if (!twins.length) continue;
      const qty = qtyOf(i);
      const got = await require('./availability').resolve(twins.map((item) => ({ item, qty })), ctx);
      const real = (got || []).filter((l, k) => isKnown(l) && norm(l.partNo || twins[k]) === norm(twins[k]) && Number(l.available) > 0);
      if (!real.length) continue;
      await Promise.all(real.map(async (l) => {
        const count = await homeStock(l.partNo, ctx);
        if (count != null && count > 0) l.stockTotal = count;
      }));
      shown.set(key, Date.now());
      out.found = true;
      for (const l of real) seenHere.add(norm(l.partNo));
      out.add.push(...real.map((l) => ({ item: l.partNo, qty, line: l })));
      out.instead.push({ asked: number, parts: real });
    }
    return out;
  };
  // Never at the cost of the answer they asked for.
  try {
    return await Promise.race([run(), new Promise((r) => setTimeout(() => r({ add: [], replace: new Map(), found: false, instead: [] }), WAIT_MS))]);
  } catch (e) {
    require('../store').log('parts', 'other numbers of the same part not read: ' + String((e && e.message) || e).slice(0, 100));
    return { add: [], replace: new Map(), found: false, instead: [] };
  }
}

// 41800M67L02 – Not Available / 41800M67L01 – 2 PCS Available, and what that means.
function insteadText(instead, t) {
  const { shortLine } = require('./partCard');
  const blocks = (instead || []).map(({ asked, parts }) =>
    [
      `*${asked}* – Not Available`,
      ...parts.map((l) => {
        const count = Math.floor(Number(l.stockTotal != null ? l.stockTotal : l.available) || 0);
        const rest = shortLine(l, t, 1).replace(/^•\s*\*[^*]+\*\s*(—\s*)?/, '');
        return `*${l.partNo}* – ${count} PCS Available${rest ? ' — ' + rest : ''}`;
      }),
    ].join('\n'),
  );
  return [
    ...blocks,
    t(
      'The part number you asked for is not available, but the same item is available with another vendor code. Tell us if you want it.',
      'Aapka maanga hua part number available nahi hai, par yahi item doosre vendor code mein available hai. Chahiye to bata dijiye.',
    ),
  ].join('\n\n');
}

const TEXT = {
  which: (t) => t('These are the same part under different numbers. Which one do you want? Send its number.', 'Ye sab ek hi part ke numbers hain. Inme se kaunsa chahiye? Number bhejiye.'),
};

module.exports = { homeStock, insteadText, stemOf, twinsOf, expand, TEXT, _reset: () => shown.clear() };
