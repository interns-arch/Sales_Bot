'use strict';
// ONE DISCOUNT RULE, CHECKED BEFORE IT IS ASKED FOR — the same checks for a
// single rule (agent/tools/staffOrders request_discount) and for every row of
// a bulk sheet (core/bulkDiscount). Founder, 9 Oct: "bulk discount setup using
// bot where agent select brand wise or part wise and then they give excel file
// which has multiple partwise or brand wise with discount or sale rate with
// minimum and max. credit or quantity".
//
//   input  { kind: 'brand'|'part', target, percent?, salePrice?, minQty?,
//            maxQty?, minAmount?, maxAmount?, validDays? }
//   ctx    { row (the customer's portal account), dealer ({ dealerId }), bot }
//   ->     { ok: true, d (the rule as discountSetup files it), change }
//        | { ok: false, why, needsChoice?, options?, needs? }
//
// The brand as the portal writes it (its brand list), the part on the portal
// and its MRP, a sale rate turned into a %, the limits sane, and a rule the
// customer already has for the same thing (then it is a change).
const discountSetup = require('./discountSetup');

async function checkRule(input, { row, dealer, bot }) {
  const portal = require('../integrations/dealerPortal');
  const target = String(input.target == null ? '' : input.target).trim();
  if (!target) return { ok: false, why: 'no brand or part number' };
  const d = { kind: input.kind === 'brand' ? 'brand' : 'part' };
  if (d.kind === 'brand') {
    const f = await findBrand(target);
    if (f.options) return { ok: false, why: `"${target}" matches several brands on the portal: ${f.options.slice(0, 6).join(' / ')}`, needsChoice: 'brand', options: f.options.slice(0, 8) };
    if (!f.pick) return { ok: false, why: `"${target}" is not a brand on the portal${f.near && f.near.length ? ' — did you mean ' + f.near.slice(0, 4).join(' / ') + '?' : ''}`, options: f.near };
    d.target = f.pick;
  } else {
    const [line] = await require('./availability').resolve([{ item: target, qty: 1 }]).catch(() => []);
    if (!line || line.source === 'unidentified' || line.source === 'unknown') return { ok: false, why: `${target} is not on the portal` };
    d.target = line.partNo || target;
    d.partName = discountSetup.partNameOf(line, d.target) || null;
    const mrp = bot && bot.mrpOf ? await bot.mrpOf(d.target, Number(row.id)).catch(() => null) : null;
    if (mrp) d.mrp = mrp;
  }

  // How much: a % off, or — part-wise, with an MRP — the price to sell at.
  if (input.salePrice != null && input.salePrice !== '') {
    if (!d.mrp) return { ok: false, why: `the portal has no MRP for ${d.target}, so a sale rate cannot be turned into a % — give a % instead` };
    const pct = discountSetup.pctFromPrice(d.mrp, Number(input.salePrice));
    if (pct === null) return { ok: false, why: `the sale rate ₹${input.salePrice} must be below the MRP (₹${d.mrp})` };
    d.value = pct;
    d.minPrice = Number(input.salePrice);
  } else if (input.percent != null && input.percent !== '') {
    const p = Number(input.percent);
    if (!(p > 0 && p < 100)) return { ok: false, why: `the discount must be a % between 0 and 100 (got ${input.percent})` };
    d.value = p;
  } else {
    return { ok: false, why: 'no discount % or sale rate', needs: 'how much — a % off' + (d.mrp ? `, or the price to sell at (MRP ₹${d.mrp})` : '') };
  }
  const num = (v) => (v == null || v === '' ? null : Number(v));
  d.minQty = num(input.minQty) != null ? Math.max(1, Math.round(num(input.minQty))) : 1;
  d.maxQty = num(input.maxQty) != null ? Math.round(num(input.maxQty)) : null;
  if (d.maxQty != null && d.maxQty < d.minQty) return { ok: false, why: `the maximum quantity (${d.maxQty}) is below the minimum (${d.minQty})` };
  d.minAmount = num(input.minAmount);
  d.maxAmount = num(input.maxAmount);
  if (d.minAmount != null && d.maxAmount != null && d.maxAmount < d.minAmount) return { ok: false, why: `the maximum amount (₹${d.maxAmount}) is below the minimum (₹${d.minAmount})` };
  d.days = num(input.validDays) > 0 ? Math.round(num(input.validDays)) : null;
  d.durationLabel = d.days ? `${d.days} days` : 'no end date';
  d.ruleName = discountSetup.ruleName(row.name, d.target, d.value);

  // A rule for the same thing already on the portal: this changes it.
  // Only a rule still in force (not rejected, not ended) — an ended one is not changed but a new rule made beside it.
  const existing = bot && bot.conflictingRule ? await bot.conflictingRule({ rule: { kind: d.kind, target: d.target }, dealerId: dealer.dealerId }, { current: true }).catch(() => null) : null;
  const change = existing ? { ruleId: existing.rule_id || existing.id, oldValue: Number(existing.discount_value) } : null;
  if (change && change.oldValue === Number(d.value) && String(existing.discount_mode || 'PERCENT').toUpperCase() === 'PERCENT') return { ok: false, why: `already ${d.value}% — nothing to change` };
  return { ok: true, d, change };
}

// THE BRAND AS THE PORTAL WRITES IT. -> { pick } | { options: several } | { near: [maybe] }.
// One word of what was said being exactly a brand counts (11 Dec, live, Ronak by voice: "Sati Hi-Q pe 30%" — HI-Q);
// nothing near is ever taken on its own, only offered ("did you mean").
async function findBrand(target) {
  const portal = require('../integrations/dealerPortal');
  const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const said = String(target || '').trim();
  const brands = await portal.listBrands(said).catch(() => []);
  const exact = brands.find((b) => norm(b) === norm(said));
  if (exact) return { pick: exact };
  if (brands.length === 1) return { pick: brands[0] };
  if (brands.length > 1) return { options: brands };
  const words = said.split(/\s+/).filter((w) => norm(w).length >= 2);
  if (words.length < 2) return { near: [] };
  const hits = new Set();
  const near = new Set();
  for (const w of words) {
    const found = await portal.listBrands(w).catch(() => []);
    for (const b of found) (norm(b) === norm(w) ? hits : near).add(b);
  }
  if (hits.size === 1) return { pick: [...hits][0] };
  return { near: [...hits, ...near].slice(0, 6) };
}

module.exports = { checkRule, findBrand };
