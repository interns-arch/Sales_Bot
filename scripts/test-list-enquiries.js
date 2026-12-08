#!/usr/bin/env node
'use strict';
// A LIST'S PARTS ARE ENQUIRIES TOO (founder, 8 Dec): Part trend counted a part asked one by one, never a part on a
// list. core/listJob.keepEnquiries: once per list, the cart lines it added (not ones there before) with what the portal
// said, and named items with nothing in stock as not available. Made-up parts and numbers; nothing leaves the test.
//
//   npm run test:list-enquiries
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-list-enq-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'INVENTORY_INTELLIGENCE_ENABLED']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const listJob = require('../src/core/listJob');

let failures = 0;
const check = (name, ok, got) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — ' + String(JSON.stringify(got)).slice(0, 400)}`);
  if (!ok) failures++;
};

const CHAT = '919000095101@cloud';
store.load().inquiries = [];
store.orders().length = 0;
store.orders().push({
  id: 'ORD-T1',
  chatId: CHAT,
  status: 'draft',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  lines: [
    { item: 'TEST0001', partNo: 'TEST0001', qty: 1, available: 5, source: 'portal' }, // in the cart before the list
    { item: 'TEST1001', partNo: 'TEST1001', qty: 4, available: 10, source: 'portal', partName: 'TEST FILTER' },
    { item: 'TEST1002', partNo: 'TEST1002', qty: 3, available: 1, source: 'portal', partial: true },
    { item: 'TEST1003', partNo: 'TEST1003', qty: 2, available: 0, source: 'unavailable' },
    { item: 'TEST1004', partNo: 'TEST1004', qty: 1, source: 'unidentified' },
  ],
});
const job = { chatId: CHAT, phone: '919000095101', cartBefore: ['TEST0001'] };
const n = listJob._keepEnquiries(job, [{ item: 'test mirror glass', qty: 2 }]);
const rows = store.load().inquiries;
const by = (k) => rows.find((r) => r.partNo === k || r.item === k);
check('every list line kept once, the earlier cart line left out', n === 5 && rows.length === 5 && !by('TEST0001'), rows.map((r) => r.partNo || r.item));
check('in stock → available, short → partial, none → na', by('TEST1001').outcome === 'available' && by('TEST1002').outcome === 'partial' && by('TEST1003').outcome === 'na', rows.map((r) => r.outcome));
check('unknown part number → unknown, not "available"', by('TEST1004').outcome === 'unknown', by('TEST1004'));
check('named item with nothing in stock → na', by('test mirror glass') && by('test mirror glass').outcome === 'na' && by('test mirror glass').qty === 2, by('test mirror glass'));
check('quantity and customer kept', by('TEST1001').qty === 4 && by('TEST1001').customer === '919000095101', by('TEST1001'));
check('a resumed list does not count again', listJob._keepEnquiries(job, []) === 0 && store.load().inquiries.length === 5);

// Parts settled after the list (Prateek Sir's answers, the customer's picks).
store.orders()[0].lines.push({ item: 'TEST2001', partNo: 'TEST2001', qty: 2, available: 7, source: 'portal' });
const s1 = listJob._keepSettled(CHAT, '919000095101', ['test horn', 'test wiper'], [{ partNumber: 'TEST2001', qty: 2 }], ['test wiper']);
const s2 = listJob._keepSettled(CHAT, '919000095101', ['test horn', 'test wiper'], [{ partNumber: 'TEST2001', qty: 2 }], ['test wiper']);
const after = store.load().inquiries;
check("Prateek Sir's part kept with the portal's answer, his 'not available' as na", s1 === 2 && after.some((r) => r.partNo === 'TEST2001' && r.outcome === 'available') && after.some((r) => r.item === 'test wiper' && r.outcome === 'na'), after.slice(5));
check('the same answers again keep nothing', s2 === 0 && after.length === 7, after.length);
check('finish() keeps them', /keepSettled\(chatId, \(job && job\.phone\) \|\| phone, items, add, notAvailable\)/.test(fs.readFileSync(path.join(__dirname, '../src/core/listJob.js'), 'utf8')));

const src = fs.readFileSync(path.join(__dirname, '../src/core/listJob.js'), 'utf8');
check('called when the list is done, from the job (step 5 is outside the block that fills it; live 8 Dec: "outAsked is not defined" after every list)', /keepEnquiries\(job, job\.outAsked \|\| \[\]\);\s*\n\s*store\.log\('list', `\$\{job\.chatId\}: list done/.test(src.replace(/\r/g, '')) && /const outAsked = \(job\.outAsked = \[\]\)/.test(src) && !/keepEnquiries\(job, outAsked\)/.test(src));
check('the cart before the list is noted at the start', /cartBefore: /.test(src));

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
fs.rmSync(SCRATCH, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
