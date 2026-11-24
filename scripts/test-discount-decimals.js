#!/usr/bin/env node
'use strict';
// The agent's lowered discount goes to the portal with 2 decimals at most, rounded DOWN (24 Nov, ORD-2037:
// 49.45652173913044% was refused with HTTP 422 decimal_max_places). No real portal.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'discdec-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const portal = require('../src/integrations/dealerPortal');
portal.listDiscountRules = async () => [{ id: 7, rule_id: 7, dealer_id: 8631, discount_value: 49.46, brand: 'CARTRENDS', status: 'APPROVED', is_active: true, active: true }];

(async () => {
  const line = (cap) => ({ partNo: 'CT5W30SS210L', qty: 1, mrp: 92000, brand: 'CARTRENDS', discountCap: cap, _raw: { part_no: 'CT5W30SS210L', brand: 'CARTRENDS', mrp: 92000, discount_percent: 49.46, allocations: [{ dealer_id: 23, qty: 1, mrp: 92000, discount_percent: 49.46 }] } });
  const order = (cap) => ({ id: 'ORD-T', portalCustomer: { buyerId: 8631 }, lines: [line(cap)] });

  const a = (await portal._discountForPunch(order(49.45652173913044))).lines[0];
  check('a long agent figure goes as 49.45 (2 decimals, rounded down)', a._raw.admin_discount_override_percent === 49.45 && a.discountPercent === 49.45, a._raw);
  check('...every allocation too', a._raw.allocations.every((x) => x.discount_percent === 49.45), a._raw.allocations);
  check('...price is not below what the agent agreed (Rs 46,500)', a._raw.price >= 46500, a._raw.price);

  const b = (await portal._discountForPunch(order(40))).lines[0];
  check('a round figure is untouched', b._raw.admin_discount_override_percent === 40, b._raw);

  const c = (await portal._discountForPunch(order(null))).lines[0];
  check('no agent figure: the rule as before', c._raw.discount_percent === 49.46 && c._raw.admin_discount_override_percent === undefined, c._raw);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
