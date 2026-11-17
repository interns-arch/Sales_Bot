#!/usr/bin/env node
'use strict';
// Prateek Sir's answer with part numbers is looked up, never passed on as written (founder, 17 Nov: "if prateek sir
// reply with part number then bot not directly forward prateek sir msg bot understand that msg or part no. re search
// the part and give answer to agent or customer").
const path = require('path');
const os = require('os');
process.env.SCRATCH = path.join(os.tmpdir(), 'autoflow-helper-pn-' + process.pid);
require('fs').mkdirSync(process.env.SCRATCH, { recursive: true });
require('fs').writeFileSync(path.join(process.env.SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = process.env.SCRATCH;
process.env.ESCALATION_NUMBER = '919999492550';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
let portalRows = [];
const CATALOGUE = [
  { partNo: '22400M68P00', name: 'Clutch Plate | Baleno', available: 3 },
  { partNo: '22100M68P00', name: 'Clutch Cover | Baleno', available: 0 },
  { partNo: 'PVA30480YELLOW', name: 'ABRO PVC Tape Yellow', available: 12 },
];
function stub(mod, exports) {
  const p = require.resolve(mod);
  require.cache[p] = { id: p, filename: p, loaded: true, exports, children: [], paths: [] };
}
const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
stub('../src/integrations/dealerPortal', {
  searchByName: async (q) => {
    const k = norm(q);
    const top = portalRows.length ? portalRows : CATALOGUE.filter((r) => norm(r.partNo).includes(k) || k.includes(norm(r.partNo)));
    return { top };
  },
  analyze: async (p) => p, commercialAnalyze: async () => null,
});
const realMatchTrustworthy = require('../src/core/availability').matchTrustworthy;
stub('../src/core/availability', {
  resolve: async (l) => l.map((x) => ({ item: x.item, partNo: x.item, qty: 1, source: 'available' })),
  describe: (l) => l.item + ' - available',
  matchTrustworthy: realMatchTrustworthy,
});
stub('../src/core/orders', { getOrCreateDraft: () => ({ id: 'SO', lines: [] }), addLines: (o, l) => o.lines.push(...l), ack: (l) => 'added: ' + l.map((x) => x.item).join(', ') });
const escalation = require('../src/core/escalation');
let toHelper = [];
let toCustomer = [];
let offered = [];
const transport = {
  number: '919289015775', mode: 'CLOUD', state: 'connected',
  sendText: async (to, t) => { toHelper.push({ to, t }); return 'wamid.H' + toHelper.length; },
  sendToChat: async (c, t) => { toCustomer.push({ chat: c, t }); return 'w'; },
  onMessage: () => {},
};
const bot = { key: 'customer', transport, inquiryOnly: () => false, askToConfirmLater: () => {}, answerInquiry: async () => 'inq', offerPriced: async (m, base, rows) => { offered.push(rows.map((r) => r.partNo)); } };
bot._allBots = { customer: bot };
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? '  ' + JSON.stringify(d).slice(0, 400) : '')); } };
const ask = (item, phone) => escalation.create(bot, { chatId: phone + '@c.us', item, qty: 1, kind: 'order', reason: 'NOT_IN_CATALOGUE', customerPhone: phone, customerMessageId: 'wamid.C' });
const openId = () => [...escalation._pending.keys()].pop();
(async () => {
  // 1. Two part numbers in his reply: shown priced, his words never sent.
  escalation._forgetInMemory(); toHelper = []; toCustomer = []; offered = []; portalRows = [{ partNo: 'X1' }, { partNo: 'X2' }];
  await ask('baleno clutch set', '917000000101');
  portalRows = [];
  const id1 = openId();
  check('a question was opened', id1 != null, [...(escalation._pending || new Map()).keys()]);
  await escalation.handleReply({ from: '919999492550', body: `#${id1} 22400M68P00 aur 22100M68P00 dono de do, plate stock mein hai`, isGroup: false });
  check('his message is not sent to the customer as written', !toCustomer.some((x) => /dono de do/.test(x.t)), toCustomer);
  check('both parts are shown from the portal', offered.length === 1 && offered[0].join(',') === '22400M68P00,22100M68P00', offered);
  check('he is told the portal details went', toHelper.some((x) => /portal's details for 22400M68P00, 22100M68P00/.test(x.t)), toHelper.map((x) => x.t));

  // 2. A swipe-reply starting with the question's own number, the part typed with spaces.
  escalation._forgetInMemory(); toHelper = []; toCustomer = []; offered = []; portalRows = [{ partNo: 'X1' }, { partNo: 'X2' }];
  await ask('ABRO PVC Black Tape', '917000000102');
  portalRows = [];
  const id2 = openId();
  const q = escalation._pending.get(id2);
  await escalation.handleReply({ from: '919999492550', body: `#${id2} PV A30 480 YELLOW`, isGroup: false, contextId: q && q.wamid });
  const aliases = require('../src/core/knowledge').all().aliases || {};
  check('the question number is not learned as part of the part number', !Object.values(aliases).some((v) => String(v.partNo || v).includes('#')), aliases);
  check('his spaced number is found on the portal', toHelper.some((x) => /PVA30480YELLOW/.test(x.t)) || toCustomer.some((x) => /PVA30480YELLOW/.test(x.t)), { toHelper: toHelper.map((x) => x.t), toCustomer });

  // 3. One part number in a sentence: looked up (resolveWithAnswer), never his sentence.
  escalation._forgetInMemory(); toHelper = []; toCustomer = []; offered = []; portalRows = [{ partNo: 'X1' }, { partNo: 'X2' }];
  await ask('some rare part', '917000000103');
  portalRows = [];
  const id3 = openId();
  await escalation.handleReply({ from: '919999492550', body: `#${id3} iska number 22400M68P00 hai, wahi dena`, isGroup: false });
  check('one part in a sentence: the part is looked up, his sentence not sent', toCustomer.length && !toCustomer.some((x) => /wahi dena/.test(x.t)), toCustomer);

  // 4. A part number not on the portal: nothing to the customer, he is asked again.
  escalation._forgetInMemory(); toHelper = []; toCustomer = []; offered = []; portalRows = [{ partNo: 'X1' }, { partNo: 'X2' }];
  await ask('another rare part', '917000000104');
  portalRows = [];
  const id4 = openId();
  await escalation.handleReply({ from: '919999492550', body: `#${id4} ZZ99999QQ ya YY88888WW, dono mein se koi`, isGroup: false });
  check('not on the portal: nothing sent to the customer', !toCustomer.length, toCustomer);
  check('...he is told it is not on the portal', toHelper.some((x) => /not on the Dealer Portal/.test(x.t)), toHelper.map((x) => x.t).slice(-1));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
