'use strict';
// core/forcedOutOfStock — offline, on the mock portal (no live calls).
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'fo-'));
// The mock portal, never the live one (the real .env is loaded; empty values win over it).
for (const k of ['DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'DEALER_PORTAL_ACCOUNT_ID']) process.env[k] = '';
const assert = require('assert');
const fo = require('../src/core/forcedOutOfStock');
const dp = require('../src/integrations/dealerPortal');

let pass = 0;
let fail = 0;
const ok = async (name, fn) => {
  try {
    await fn();
    pass++;
    console.log('  ok  ' + name);
  } catch (e) {
    fail++;
    console.log('  FAIL ' + name + ' — ' + e.message);
  }
};

(async () => {
  await ok('the two parts are on the list, any spelling', () => {
    assert.ok(fo.isForced('48110M66T40D3L') && fo.isForced('48110m666T40D3L') && fo.isForced('48110m66T10HLF') && fo.isForced('48110-M66T10-HLF'));
    assert.ok(!fo.isForced('16510M68K20'));
  });
  const inStock = { item: '48110M66T40D3L', partNo: '48110M66T40D3L', qty: 2, source: 'portal', available: 5, partial: false, vendors: [{ name: 'D', qty: 5 }], price: 900, mrp: 1200, portalStatus: 'Available', otherBranchQty: 3 };
  await ok('an in-stock line comes back out of stock, price and MRP kept', () => {
    const l = fo.line(inStock);
    assert.deepStrictEqual([l.source, l.available, l.vendors.length, l.portalStatus, l.shortfall, l.otherBranchQty, l.price, l.mrp], ['unavailable', 0, 0, 'Not Available', 2, 0, 900, 1200]);
  });
  await ok('other parts untouched', () => {
    const o = { ...inStock, partNo: '16510M68K20' };
    assert.strictEqual(fo.line(o), o);
  });
  await ok('an unknown part stays unknown', () => assert.strictEqual(fo.line({ partNo: '48110M66T10HLF', source: 'unidentified', available: 0 }).source, 'unidentified'));
  await ok('name search: the forced part shows no stock and goes after parts in stock', () => {
    const r = fo.search({ total: 2, top: [{ partNo: '48110M66T10HLF', available: 4, dealers: [{ qty: 4 }] }, { partNo: 'X1', available: 1, dealers: [{ qty: 1 }] }] });
    assert.deepStrictEqual(r.top.map((x) => [x.partNo, x.available]), [['X1', 1], ['48110M66T10HLF', 0]]);
  });
  await ok('the portal client is wrapped (analyze on the mock)', async () => {
    assert.ok(dp.isMock, 'must be the mock portal');
    dp.setMockStock([{ part_no: '48110M66T40D3L', name: 'Steering Wheel', quantity: 9, price: 900, mrp: 1200 }, { part_no: '16510M68K20', name: 'Oil Filter', quantity: 9, price: 90, mrp: 120 }]);
    const r = await dp.analyze([{ item: '48110M66T40D3L', partNo: '48110M66T40D3L', qty: 1 }, { item: '16510M68K20', partNo: '16510M68K20', qty: 1 }], {});
    assert.strictEqual(r[0].available, 0);
    assert.strictEqual(r[0].source, 'unavailable');
    assert.ok(r[1].available > 0);
  });
  await ok('left out of the brand stock-list PDFs', async () => {
    const sl = require('../src/core/stockLists');
    const csv = 'part_no,part_name,brand,warehouse_name,quantity,mrp\n48110M66T10HLF,Steering Wheel,MARUTI,BIJWASAN WAREHOUSE,4,1200\n16510M68K20,Oil Filter,MARUTI,BIJWASAN WAREHOUSE,9,120\n';
    const r = await sl.build([csv], { date: '2026-12-16' });
    assert.strictEqual(r.rows, 1);
  });
  await ok('FORCE_OUT_OF_STOCK=off clears the list; a list replaces it', () => {
    process.env.FORCE_OUT_OF_STOCK = 'off';
    const off = !fo.isForced('48110M66T40D3L');
    process.env.FORCE_OUT_OF_STOCK = 'ABC1, X-2';
    const other = fo.isForced('x2') && !fo.isForced('48110M66T40D3L');
    delete process.env.FORCE_OUT_OF_STOCK;
    assert.ok(off && other);
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
