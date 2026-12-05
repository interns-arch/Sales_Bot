'use strict';
// SEVERAL PARTS FIT: THE LIST ALWAYS SAYS STOCK AND MRP (founder, 5 Nov: "i already told you to tell stock and mrp
// of duplicate and similar part"; live, Shubham's "cartrend horn": two bare numbers, one with 637 in stock and one
// with none, and nothing to tell them apart. In 48 hours 48 of 109 staff lists had neither). It was an instruction
// to the model, which could skip it, so it is built here and sent by the bot. `optioncard` in CONVERSATION_LIVE.
//
// In stock first, then none, and the serial numbers follow that order. The full card of core/partCard: number, name,
// MRP, their rate once a customer is chosen, stock. Our people see the whole count; a customer sees whether it is
// there. Duplicates are not merged: both show, and stock says which.
//
// A portal that cannot answer a line sends nothing here: the model goes on as before, and "no stock" is never said
// for a part nobody could check. The stock and rate check adds an enquiry row on the portal, as it does for any
// price the bot reads. The count comes from the plain search, which adds none.
const store = require('../store');

const on = () => require('./convo/live').isLive('optioncard');
const stockOf = (l) => (l.source === 'unavailable' ? 0 : Number(l.stockTotal != null ? l.stockTotal : l.available) || 0);

// -> { text, parts: [{ sno, partNo, name, inStock }] }, or null if it cannot say for every one.
async function build({ parts, customer = null, staff = false, asked = '', t = (en) => en, deps = {} }) {
  const availability = deps.availability || require('./availability');
  const portal = deps.portal || require('../integrations/dealerPortal');
  const partCard = require('./partCard');
  const wanted = [...new Set((parts || []).map((p) => String((p && p.partNo) || p || '').trim()).filter(Boolean))];
  // ONE CLOSE PART TOO (founder, 7 Nov; live, Shubham Maurya: "motul 200 ltr drum" got CT003372, a 210 L drum, as a
  // bare line with no stock or MRP): the same card, and "is this the one?".
  if (wanted.length < 1) return null;
  let lines;
  try {
    lines = await availability.resolve(wanted.map((item) => ({ item, qty: 1 })), { ...(customer || {}), packVariants: false });
  } catch (e) {
    store.log('option-card', `not built, the portal did not answer: ${String((e && e.message) || e).slice(0, 100)}`);
    return null;
  }
  if (!lines || lines.length !== wanted.length || lines.some((l) => !l || l.source === 'unknown')) return null;
  let known = lines.filter((l) => l.source !== 'unidentified');
  // The pack size they named, or the nearest two when we have none of it (core/packSize).
  const sized = require('./packSize').bySize(asked, known, (l) => [partCard.nameOf(l), l.partNo || l.item].filter(Boolean).join(' '));
  known = sized.items;
  // The brand they named, when some of these are of it (core/askedBrand).
  const branded = require('./askedBrand').keep(asked, known, (l) => l.brand);
  if (branded.brand) store.log('option-card', `"${String(asked).slice(0, 40)}": ${known.length - branded.items.length} of another brand than ${branded.brand} left out`);
  known = branded.items;
  // THE CAR MAKER THEY NAMED (live, 3 Dec, INDO AUTOMOBILE: "Genuine ford required" got Chevrolet, Honda and
  // Mahindra parts, twice, and no person was asked). A part whose name or brand is another maker's car is not an
  // option; one that names no maker stays. None left: no card, and the caller asks a person.
  const makerOf = require('../agent/tools/web')._internals.makerOf;
  const wantMaker = makerOf(asked);
  if (wantMaker && known.length) {
    const theirs = (l) => makerOf([partCard.nameOf(l), l.brand].filter(Boolean).join(' ').replace(/\bcity\b/gi, ' '));
    const fit = known.filter((l) => {
      const m = theirs(l);
      return !m || m === wantMaker;
    });
    if (fit.length !== known.length) store.log('option-card', `"${String(asked).slice(0, 40)}": ${known.length - fit.length} part(s) for another car than ${wantMaker} left out`);
    if (!fit.length) return { none: true, maker: wantMaker, text: null, parts: [] };
    known = fit;
  }
  if (known.length < 1) return null;
  // A customer's card too: a name the price check did not give comes from the plain search (founder, 30 Nov).
  if (!staff && known.some((l) => !partCard.nameOf(l))) {
    await Promise.all(
      known.filter((l) => !partCard.nameOf(l)).map(async (l) => {
        const no = l.partNo || l.item;
        const res = await portal.searchByName(no, 3).catch(() => null);
        const row = ((res && res.top) || []).find((r) => String(r.partNo).toUpperCase() === String(no).toUpperCase());
        if (row && row.name) l.partName = row.name;
      }),
    );
  }
  // No quantity is said yet: our people are shown the whole count at the home branch, and where else it is.
  if (staff) {
    const home = Number((customer && customer.branchId) || require('../config').dealerPortal.sourceBranchDealerId) || null;
    await Promise.all(
      known.map(async (l) => {
        const no = l.partNo || l.item;
        const res = await portal.searchByName(no, 3).catch(() => null);
        const row = ((res && res.top) || []).find((r) => String(r.partNo).toUpperCase() === String(no).toUpperCase());
        if (!row) return;
        // THE NAME, when the price check had none (founder, 30 Nov; live, Nirmal: "Name: —" on every option).
        if (!partCard.nameOf(l) && row.name) l.partName = row.name;
        const dealers = row.dealers || [];
        l.stockTotal = dealers.length ? dealers.filter((d) => Number(d.dealerId) === home).reduce((s, d) => s + (Number(d.qty) || 0), 0) : Number(row.available) || 0;
        l.otherBranches = dealers.filter((d) => Number(d.dealerId) !== home && Number(d.qty) > 0).map((d) => ({ name: partCard.placeName(d.name), qty: Number(d.qty), tatDays: d.tatDays == null ? null : d.tatDays }));
        l.qtyMissing = true;
      }),
    );
  }
  const sorted = known.map((l, i) => ({ l, i })).sort((a, b) => Number(stockOf(b.l) > 0) - Number(stockOf(a.l) > 0) || stockOf(b.l) - stockOf(a.l) || a.i - b.i).map((x) => x.l);
  const inStock = sorted.filter((l) => stockOf(l) > 0);
  const none = sorted.filter((l) => stockOf(l) <= 0);
  const numbered = { staff, numbered: true };
  let n = 0;
  const card = (list) => list.map((l) => (sorted.length > partCard.BLOCKS_UP_TO ? partCard.row(l, ++n, t, numbered) : partCard.render([l], t, numbered).replace(/^1\./, `${++n}.`))).join('\n\n');
  const body = [
    inStock.length && none.length ? t('✅ *In stock*', '✅ *Stock mein hai*') : null,
    inStock.length ? card(inStock) : null,
    inStock.length && none.length ? t('❌ *Not in stock*', '❌ *Stock mein nahi*') : null,
    none.length ? card(none) : null,
  ].filter(Boolean);
  const single = known.length === 1;
  const head = single
    ? asked ? t(`🔎 *${asked}*: the closest part we have`, `🔎 *${asked}* ke liye ye mila`) : t('🔎 The closest part we have', '🔎 Ye part mila')
    : asked ? t(`🔎 *${asked}*: more than one part fits`, `🔎 *${asked}* ke liye ye mile`) : t('🔎 More than one part fits', '🔎 Ek se zyada part mile');
  const size = sized.exact === false ? require('./packSize').say(sized.size, sized.unit) : null;
  const noSize = !size ? null : sized.unit === 'inch' ? t(`We have no ${size}. The nearest sizes:`, `${size} nahi hai. Sabse paas ke size:`) : t(`We have no ${size} pack. The nearest sizes:`, `${size} ka pack nahi hai. Sabse paas ke size:`);
  const ask = single ? t('Is this the one? (yes / no)', 'Yehi chahiye? (haan / nahi)') : require('./partOptions').ASK(sorted.length);
  const text = [head, ...(noSize ? [noSize] : []), ...body, ask].join('\n\n');
  return { text, parts: sorted.map((l, i) => ({ sno: i + 1, partNo: l.partNo || l.item, name: partCard.nameOf(l) || null, inStock: stockOf(l) > 0 })) };
}

// Built, sent, and the serial numbers kept. -> what the model is told, or null: it goes on as before.
async function send({ bot, chatId, parts, customer = null, staff = false, asked = '', deps = {} }) {
  if (!on() || !bot || !bot.transport || !chatId) return null;
  const partOptions = require('./partOptions');
  const t = deps.t || require('./lang').for(chatId);
  const built = await build({ parts, customer, staff, asked, t, deps });
  if (!built) return null;
  // Every option was for another maker's car: nothing is sent (the caller asks a person).
  if (built.none) return built;
  const id = await bot.transport.sendToChat(chatId, built.text);
  if (!id) return null;
  if (typeof bot.recordOutgoing === 'function') bot.recordOutgoing(chatId, id, built.text);
  const numbers = built.parts.map((p) => p.partNo);
  partOptions.set(chatId, numbers);
  partOptions.markShown(chatId, numbers);
  store.log('option-card', `${chatId}: ${built.parts.length} options sent with stock and MRP for "${String(asked).slice(0, 50)}"`);
  return built;
}

module.exports = { on, build, send };
