'use strict';
// One part on the Dealer Portal twice (HTTP 409 "Duplicate active ERP products exist for part …") no longer blanks
// the whole cart: that part is set aside and said as it is; the rest are checked and priced (founder, 28 Nov; live,
// 51000M82P10 made 43511M55K10 and CT5W30SS50L show "Name — · MRP — · Stock being confirmed" cart after cart).
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.example.test/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test.sales';
process.env.DEALER_PORTAL_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_TOKEN = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dup-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const dp = config.dealerPortal;
const DUP = '51000M82P10';

// The portal, faked at the network: any analyze that carries the duplicate part is refused 409.
const analyzed = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const body = opts.body ? JSON.parse(opts.body) : null;
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
  if (/login/.test(u)) return json(200, { access_token: 'tok', expires_in: 3600 });
  if (u.includes(dp.analyzePath)) {
    const parts = JSON.stringify(body || {});
    analyzed.push(parts.includes(DUP) ? 'with dup' : 'clean');
    if (parts.includes(DUP)) return json(409, { detail: `Duplicate active ERP products exist for part ${DUP}. Consolidate their inventory before creating orders.` });
    const items = (body.items || body.lines || body.parts || []).map((x) => x.part_no || x.partNo || x.item);
    return json(200, { items: items.map((p) => ({ part_no: p, requested_part_no: p, name: 'Part ' + p, mrp: 500, available_qty: 4, quantity: 4, vendor: 'K' })) });
  }
  return json(404, { detail: 'Not Found' });
};

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra).slice(0, 400))); if (!cond) failures++; };

(async () => {
  const live = require('../src/core/convo/live');
  const told = [];
  live.portalRefused = async (x) => (told.push(x.parts), true);
  const portal = require('../src/integrations/dealerPortal');
  const out = await portal.analyze([{ item: DUP, partNo: DUP, qty: 1 }, { item: '43511M55K10', partNo: '43511M55K10', qty: 2 }, { item: 'CT5W30SS50L', partNo: 'CT5W30SS50L', qty: 1 }], null);
  check('the duplicate part is set aside, said as on the portal twice', out[0] && out[0].portalDuplicate && /twice/.test(out[0].eta), out[0]);
  check('...the other two are checked without it', out[1] && out[1].source !== 'unknown' && out[2] && out[2].source !== 'unknown' && !out[1].portalDuplicate, [out[1], out[2]]);
  check('...and the admins are told about that part', told.length === 1 && told[0].join() === DUP, told);
  check('...the clean batch really went without it', analyzed.includes('clean'), analyzed);
  const facts = require('../src/agent/tools/partFacts');
  const fn = facts.stockOf || (facts._internals && facts._internals.stockOf);
  if (fn) check('the cart says it plainly, not "being confirmed"', /do baar hai/.test(fn(out[0], 1).say), fn(out[0], 1));
  // The priced check (a customer chosen) refuses the same way: the rest are priced, the duplicate set aside.
  const priced = [];
  portal.commercialAnalyze = async (batch) => {
    priced.push(batch.map((l) => l.partNo || l.item).join(','));
    if (batch.some((l) => (l.partNo || l.item) === DUP)) throw new Error(`Dealer Portal POST /x -> HTTP 409 {"detail":"Duplicate active ERP products exist for part ${DUP}. Consolidate"}`);
    return batch.map((l) => ({ item: l.item, partNo: l.partNo || l.item, qty: l.qty, source: 'stock', available: 4, rate: 450, mrp: 500, name: 'Part' }));
  };
  const av = require('../src/core/availability');
  const res = await av.resolve([{ item: DUP, partNo: DUP, qty: 1 }, { item: '43511M55K10', partNo: '43511M55K10', qty: 2 }], { accountId: 4321 });
  const other = res.find((r) => (r.partNo || r.item) === '43511M55K10');
  const dupR = res.find((r) => (r.partNo || r.item) === DUP);
  check('priced check: the other part is priced for the customer', other && other.rate === 450 && other.source === 'stock', res);
  check('...the duplicate set aside, plainly', dupR && dupR.portalDuplicate, dupR);
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
