#!/usr/bin/env node
'use strict';
// A slow punch that ends in loss billing or approval is sent for approval, as a fast one is (26 Nov, ORD-2082).
// No real portal, Gemini or WhatsApp.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'slowloss-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const config = require('../src/config');
config.salesTeamNumbers = ['919217030415'];
const { _finishLate: finishLate } = require('../src/agent/tools/orders');

const mk = (approve) => {
  const out = [];
  const asks = [];
  return { out, asks, bot: {
    transport: { sendToChat: async (chat, text) => { out.push({ chat, text }); return 'id'; } },
    recordOutgoing() {},
    requestOrderApproval: async (order, opts) => { asks.push({ id: order.id, opts }); return approve; },
  } };
};
const order = { id: 'ORD-T1', lines: [] };
const loss = { lines: [{ partNo: '33400M68PA0' }], total: 0 };

(async () => {
  let b = mk(1);
  await finishLate(b.bot, '919217030415@cloud', order, { loss }, null, Date.now());
  check('agent, late loss: sent for loss approval', b.asks.length === 1 && b.asks[0].opts.loss === loss, b.asks);
  check('...no "final check" line to the agent (the loss notice comes from the approval)', !b.out.length, b.out);

  b = mk(1);
  await finishLate(b.bot, '919811339775@cloud', order, { loss }, null, Date.now());
  check('customer, late loss: sent for approval, told of the final check', b.asks.length === 1 && b.out.length === 1 && /final check/.test(b.out[0].text), b.out);

  b = mk(1);
  await finishLate(b.bot, '919217030415@cloud', order, { blocked: true }, null, Date.now());
  check('late "needs approval": sent for approval with no loss', b.asks.length === 1 && !b.asks[0].opts.loss && b.out.length === 1, b);

  b = mk(0);
  await finishLate(b.bot, '919217030415@cloud', order, { loss }, null, Date.now());
  check('approval could not be sent: told it is NOT placed', b.out.length === 1 && /NAHI|NOT/.test(b.out[0].text), b.out);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
