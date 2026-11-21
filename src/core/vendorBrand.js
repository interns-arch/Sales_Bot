'use strict';
// A VENDOR'S BRAND AND ITS DISCOUNT ON THE DEALER PORTAL (founder, 21 Nov: the portal team's "Vendor Brand Mapping
// and Discount Integration" guide — "use this api and follow the instruction"; live: PARTAP SINGH AND SONS was given
// 40.32% on "HARISON", a brand no vendor group has — the master says HARISONS — and with no mapping the vendor never
// showed under the brand).
//
// The guide's order, every time:
//   1. the vendor by its exact portal name (dealer_id, active)
//   2. the brand exactly as the master writes it — case does not matter, spelling does: HARISON is never HARISONS
//      on its own; a near name is offered back to the person and used only on their yes
//   3. the vendor-brand mapping (skipped when the portal already has it; "already mapped" is checked, not trusted)
//   4. the mapping read back
//   5. the discount, with the same brand
//   6. the discount read back
// Done only when every step says so.
const store = require('../store');

const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const up = (s) => String(s || '').trim().toUpperCase();

function distance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 9;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// -> { brand } exactly as the master has it | { near: [..] } to ask about | { none: true }
function matchBrand(asked, master) {
  const q = up(asked);
  if (!q) return { none: true };
  const exact = master.find((b) => up(b) === q);
  if (exact) return { brand: exact };
  const n = norm(q);
  const scored = master
    .map((b) => ({ b, d: distance(n, norm(b)), part: norm(b).startsWith(n) || n.startsWith(norm(b)) }))
    .filter((x) => x.d <= 2 || (x.part && n.length >= 4))
    .sort((x, y) => x.d - y.d)
    .slice(0, 5)
    .map((x) => x.b);
  return scored.length ? { near: scored } : { none: true };
}

// -> { dealer } | { choose: [..] } | { none: true }
function matchVendor(asked, dealers, dealerId) {
  if (dealerId) {
    const d = dealers.find((x) => Number(x.dealer_id) === Number(dealerId));
    return d ? { dealer: d } : { none: true };
  }
  const q = up(asked).replace(/\s+/g, ' ');
  if (!q) return { none: true };
  const same = dealers.filter((x) => up(x.dealer_name).replace(/\s+/g, ' ') === q);
  const live = same.filter((x) => x.is_active !== false);
  if (live.length === 1) return { dealer: live[0] };
  if (same.length > 1) return { choose: same.slice(0, 8) };
  const words = q.split(' ').filter((w) => w.length > 1 && !['AND', 'THE', '&'].includes(w));
  const hits = dealers.filter((x) => x.is_active !== false && words.every((w) => up(x.dealer_name).includes(w)));
  if (hits.length) return { choose: hits.slice(0, 8) };
  const nq = norm(q);
  const near = dealers.filter((x) => x.is_active !== false && distance(nq, norm(x.dealer_name)) <= 3).slice(0, 8);
  return near.length ? { choose: near } : { none: true };
}

const mapped = (rows, dealerId, brand) => rows.find((m) => Number(m.dealer_id) === Number(dealerId) && up(m.brand) === up(brand));
const discountOf = (rows, dealerId, brand) => rows.find((r) => Number(r.dealer_id) === Number(dealerId) && up(r.brand) === up(brand));

// Steps 1–2 and what is there now. -> { ok, vendor, brand, percent, mappedNow, discountNow } | { ok:false, ask/choose/error }
async function check({ vendor, dealerId, brand, percent }) {
  const portal = require('../integrations/dealerPortal');
  const pct = Math.round(Number(percent) * 100) / 100;
  if (!(pct >= 0 && pct <= 90)) return { ok: false, error: 'discount must be a number from 0 to 90' };
  const [dealers, master] = await Promise.all([portal.vendorDealers(), portal.vendorMasterBrands()]);
  const v = matchVendor(vendor, dealers, dealerId);
  if (v.none) return { ok: false, error: `no vendor "${vendor || dealerId}" on the portal — ask for the exact firm name` };
  if (v.choose) return { ok: false, choose: v.choose.map((d) => ({ dealerId: d.dealer_id, name: d.dealer_name, address: String(d.dealer_address || '').slice(0, 60) })) };
  const b = matchBrand(brand, master);
  if (b.none) return { ok: false, error: `no brand "${brand}" in the product master — ask for the brand name again` };
  if (b.near) return { ok: false, vendor: v.dealer.dealer_name, dealerId: v.dealer.dealer_id, brandNotFound: brand, near: b.near };
  const [maps, discs] = await Promise.all([portal.vendorMappings(), portal.vendorBrandDiscounts()]);
  const d = discountOf(discs, v.dealer.dealer_id, b.brand);
  return {
    ok: true,
    vendor: v.dealer.dealer_name,
    dealerId: v.dealer.dealer_id,
    brand: b.brand,
    percent: pct,
    mappedNow: Boolean(mapped(maps, v.dealer.dealer_id, b.brand)),
    discountNow: d ? Number(d.discount_percent) : null,
  };
}

// Steps 3–6, on a check() that came back ok. -> { done, steps: [..], error? }
async function apply(c) {
  const portal = require('../integrations/dealerPortal');
  const steps = [];
  const fail = (error) => {
    store.log('vendor-brand', `${c.vendor} / ${c.brand} ${c.percent}%: STOPPED — ${error}`);
    return { done: false, steps, error };
  };
  try {
    if (!mapped(await portal.vendorMappings(), c.dealerId, c.brand)) {
      const r = await portal.uploadVendorMapping(c.vendor, c.brand);
      const errs = JSON.stringify((r && r.errors) || []);
      if (r && Number(r.failed_rows) > 0 && !/already mapped/i.test(errs)) return fail('mapping refused: ' + errs.slice(0, 200));
      steps.push('mapping uploaded');
    } else steps.push('mapping was already there');
    if (!mapped(await portal.vendorMappings(), c.dealerId, c.brand)) return fail('the mapping is not on the portal after the upload');
    steps.push('mapping checked');
    const r2 = await portal.uploadVendorDiscount(c.vendor, c.brand, c.percent);
    if (!r2 || Number(r2.failed) > 0 || !(Number(r2.successful) >= 1)) return fail('discount refused: ' + JSON.stringify((r2 && r2.failed_rows) || r2 || {}).slice(0, 200));
    steps.push('discount uploaded');
    const d = discountOf(await portal.vendorBrandDiscounts(), c.dealerId, c.brand);
    if (!d || Math.abs(Number(d.discount_percent) - c.percent) > 0.001) return fail(`the portal holds ${d ? d.discount_percent + '%' : 'no discount'} after the upload`);
    steps.push('discount checked');
  } catch (e) {
    return fail(String((e && e.message) || e).slice(0, 200));
  }
  store.log('vendor-brand', `${c.vendor} (dealer ${c.dealerId}) / ${c.brand}: mapped, discount ${c.percent}% — ${steps.join(', ')}`);
  return { done: true, steps, stockUpdatedNote: 'a 0 stock update only means the vendor has no stock of that brand yet' };
}

// Who may change the vendor master from chat: the admins, the discount approvers and the account approvers.
function mayChange(phone) {
  const config = require('../config');
  const p = store.normPhone(phone);
  const lists = [config.adminNumbers || [], Object.keys(config.creation.discountApprovers || {}), Object.keys(config.creation.approvers || {})];
  return lists.some((l) => l.map((x) => store.normPhone(x)).includes(p));
}

module.exports = { check, apply, matchBrand, matchVendor, mayChange, _distance: distance };
