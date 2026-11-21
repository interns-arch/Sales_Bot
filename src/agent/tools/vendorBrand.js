'use strict';
// A VENDOR'S BRAND DISCOUNT, FROM CHAT (founder, 21 Nov: "Bot does it from chat" — core/vendorBrand follows the
// portal team's guide: exact master brand, the mapping first, the discount second, both read back).
// send:false shows what will be set; send:true sets it. Only the admins and approvers (vendorBrand.mayChange).
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');
const vendorBrand = require('../../core/vendorBrand');

const vendorBrandDiscount = tool(
  async ({ vendor, dealerId, brand, discount, send }, cfg) => {
    const c = (cfg && cfg.configurable) || {};
    if (!vendorBrand.mayChange(c.phone)) return JSON.stringify({ done: false, error: 'only the admins and approvers can set a vendor brand discount — say so politely' });
    let chk;
    try {
      chk = await vendorBrand.check({ vendor, dealerId, brand, percent: discount });
    } catch (e) {
      store.log('staff-tools', `${c.chatId}: vendor_brand_discount could not read the portal: ${String((e && e.message) || e).slice(0, 120)}`);
      return JSON.stringify({ done: false, error: 'the Dealer Portal could not be read just now — try again in a minute' });
    }
    if (!chk.ok) {
      if (chk.choose) return JSON.stringify({ done: false, choose: chk.choose, note: 'several vendors match: show them numbered (name and address), ask which one, then call again with its dealerId' });
      if (chk.near) return JSON.stringify({ done: false, brandNotFound: chk.brandNotFound, near: chk.near, note: `"${chk.brandNotFound}" is not a brand in the master. Ask which of these they mean (exact spelling matters); call again with the one they pick` });
      return JSON.stringify({ done: false, error: chk.error });
    }
    const what = { vendor: chk.vendor, brand: chk.brand, discount: chk.percent + '%', mappedNow: chk.mappedNow, discountNow: chk.discountNow != null ? chk.discountNow + '%' : null };
    if (chk.mappedNow && chk.discountNow === chk.percent) return JSON.stringify({ done: true, already: true, ...what, note: 'already set exactly so on the portal — nothing to change' });
    if (!send) {
      return JSON.stringify({
        preview: true,
        dealerId: chk.dealerId,
        ...what,
        note: `Show them: vendor, brand (as the master writes it), discount${chk.discountNow != null ? ', and that it is ' + chk.discountNow + '% now' : ''}${chk.mappedNow ? '' : ', and that the vendor will also be mapped to this brand'}. Ask "Portal pe set kar dun?". On their yes call again with send:true and this dealerId. Nothing has changed yet.`,
      });
    }
    const r = await vendorBrand.apply(chk);
    store.log('staff-tools', `${c.chatId}: vendor_brand_discount ${chk.vendor} / ${chk.brand} ${chk.percent}% by ${store.normPhone(c.phone)} = ${r.done ? 'done' : 'stopped: ' + r.error}`);
    return JSON.stringify(
      r.done
        ? { done: true, ...what, note: 'Set and checked on the portal: tell them in one line — vendor mapped to the brand and the discount saved.' }
        : { done: false, ...what, stoppedAt: r.steps.length, note: 'It did NOT go through fully. Tell them plainly it could not be set on the portal and the purchase team should look at it; no technical words.' },
    );
  },
  {
    name: 'vendor_brand_discount',
    description:
      "Set a VENDOR's (supplier's) discount on one BRAND on the Dealer Portal, e.g. \"PARTAP SINGH AND SONS ko HARISONS pe 40.32% discount\". It maps the vendor to the brand first (so the vendor shows under that brand), then saves the discount, and checks both. The brand must be exactly as the product master writes it — a near spelling comes back for them to choose. First call with send:false and show what will be set; on their yes call again with send:true. Not for a CUSTOMER's discount (that is discount_setup).",
    schema: z.object({
      vendor: z.string().optional().describe('the vendor firm name, as written'),
      dealerId: z.number().int().optional().describe('the vendor dealerId, when an earlier answer listed several and they picked one'),
      brand: z.string().describe('the brand, as written (or the one they picked from near)'),
      discount: z.number().describe('the discount percent, e.g. 40.32'),
      send: z.boolean().optional().describe('false (default): only show what would be set; true: set it on the portal'),
    }),
  },
);

module.exports = { vendorBrandDiscount, TOOLS: [vendorBrandDiscount] };
