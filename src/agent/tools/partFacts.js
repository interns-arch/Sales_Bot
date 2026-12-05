'use strict';
// ONE PART, AS THE CUSTOMER NEEDS TO HEAR ABOUT IT.
//
// check_stock_and_price and resolve_order_list both answer "do you have it,
// how many, what does it cost me". They used to say only a status and a
// price: a short line was "part_in_stock_rest_on_order" with no number, so
// the customer could not be told how many they would get now, and the
// discount was folded into a price string the agent could not explain —
// "Isme discount ke baad kitna hoga" went to a person (25 Sep, live).
//
// Stock stays internal (prompt: never tell a customer how many we have).
// The one number given is when we are SHORT of what they asked for: how many
// of THEIR pieces we can send now. That is their order, not our shelf.
const appConfig = require('../../config');
const availability = require('../../core/availability');

// HOW SOON WHAT IS SHORT CAN COME (founder, 14 Nov; live, Sea Hawk: 11610M76M00 was none at their branch and one at
// CT_MSP, 3 days away, and they were told "about 7 days"). Our other branches first: the fewest days of those that
// together hold what is short; nothing there, the usual wait for a part on order. The branch is not named here — a
// customer hears only the days.
function etaFor(line, short) {
  const eta = appConfig.onOrderEtaDays;
  const need = Math.max(1, Math.floor(Number(short) || 1));
  const at = (line.otherBranches || []).filter((b) => b && Number(b.qty) > 0 && b.tatDays != null).sort((a, b) => Number(a.tatDays) - Number(b.tatDays));
  let got = 0;
  for (const b of at) {
    got += Number(b.qty);
    if (got >= need) return Math.min(eta, Math.max(1, Number(b.tatDays)));
  }
  return eta;
}

function stockOf(line, qty) {
  const src = line.source || 'unknown';
  if (src === 'unidentified') return { status: 'not_recognised_by_portal', say: 'Not recognised by the portal — checking.' };
  // On the portal twice (dealerPortal.analyze): said as it is, not "being confirmed" for ever (founder, 28 Nov).
  if (line.portalDuplicate) return { status: 'portal_duplicate', say: 'Dealer Portal pe ye part do baar hai — portal team ke theek karne tak stock aur rate nahi dikh sakta.' };
  if (src === 'unknown') return { status: 'not_confirmed_yet', say: 'Stock being confirmed.' };
  const have = Math.max(0, Number(line.available) || 0);
  const eta = etaFor(line, Math.max(1, qty - have));
  // SAID PLAINLY (founder, 13 Oct: "if customer ask for 2pcs but portal has
  // 1 stock then bot tell user that partial available"; and, of the home
  // branch: "if ... stock not available then bot show not available").
  if (src === 'unavailable' || have === 0) return { status: 'not_available', canSupplyNow: 0, etaDays: eta, say: `❌ Not available — comes in about ${eta} days.` };
  if (have < qty || src === 'partial') {
    const now = Math.min(have, qty);
    if (now >= qty) return { status: 'in_stock', say: `✅ In stock (${qty}).` };
    return { status: 'partially_available', canSupplyNow: now, restOnOrder: qty - now, etaDays: eta, say: `🟡 Partially available — ${now} of ${qty} in stock now, the other ${qty - now} in about ${eta} days.` };
  }
  // EVERY STATUS HAS ITS LINE (founder, 13 Oct: "stock availability not give
  // correct answer" — an in-stock part had no words, so the model left the
  // stock out or wrote its own).
  return { status: 'in_stock', say: `✅ In stock (${qty}).` };
}

// Money for THIS customer only (availability.priceOf decides what may be
// shown). The discount fields appear only when the price is theirs.
function moneyOf(line) {
  const price = availability.priceOf(line).replace(/^\s*—\s*/, '') || null;
  const out = { price };
  const pct = Number(line.discountPercent);
  if (line.pricedForCustomer && pct > 0) {
    out.discount = {
      percent: pct,
      rule: line.discountRule || null,
      mrp: Number(line.mrp) > 0 ? 'Rs.' + Math.round(Number(line.mrp)) : null,
      priceAfterDiscount: Number(line.rate) > 0 ? 'Rs.' + Math.round(Number(line.rate)) : null,
      gstIncluded: Number(line.taxPercent) > 0 ? Number(line.taxPercent) + '%' : null,
    };
  }
  return out;
}

function partFacts(line, { asked, qty, qtyGiven } = {}) {
  const q = Math.max(1, Number(qty) || Number(line.qty) || 1);
  return {
    asked: asked || line.item || line.partNo,
    partNo: line.partNo || line.item,
    name: availability.displayName(line),
    qtyAsked: qtyGiven === false ? null : q,
    ...stockOf(line, q),
    ...moneyOf(line),
    // Pieces in one box, when the pack-size list has it (core/packs; founder, 7 Nov).
    ...(require('../../core/packs').pcsOf(line.partNo || line.item) ? { piecesPerBox: require('../../core/packs').pcsOf(line.partNo || line.item) } : {}),
  };
}

module.exports = { partFacts, stockOf, moneyOf, etaFor };
