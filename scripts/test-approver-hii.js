'use strict';
// An approver's "Hii" with questions waiting also closes what was open (founder, 11 Nov; live, Prateek Sir: his "Hii"
// brought up his parts questions, the new-account form stayed open, and "Iska Group bana do" got "GST nahi bheja").
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-approver-hii-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const store = require('../src/store');
const escalation = require('../src/core/escalation');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const P = '919999492550';
(async () => {
  const sent = [];
  const fresh = [];
  const transport = { onMessage: () => {}, sendText: async (to, text) => (sent.push({ to, text }), 'id'), sendToChat: async (to, text) => (sent.push({ to, text }), 'id'), sendInteractive: async (to, x) => (sent.push({ to, text: JSON.stringify(x) }), 'id'), sendButtons: async (to, text) => (sent.push({ to, text }), 'id') };
  let closes = ['account form for 8587801969'];
  const bot = { key: 'customer', transport, freshStaffStart: (chatId) => (fresh.push(chatId), closes) };
  const st = store.load();
  st.escalationsOpen = { 658: { id: 658, askedAt: Date.now() - 60000, botKey: 'customer', sentTo: P, chatId: '919217030415@cloud', item: '74L20', qty: 5, kind: 'part', customerPhone: '919217030415' } };
  st.escalationSeq = 658;
  store.save && store.save();
  escalation.attach({ customer: bot });
  const took = await escalation.handleReply({ from: P, chatId: P + '@cloud', isGroup: false, body: 'Hii' });
  check('his Hii is taken (his questions put in front of him)', took === true, { took, sent });
  check('...and what was open in his chat is closed', fresh.length === 1 && fresh[0] === P + '@cloud', fresh);
  check('...told in one line what was closed', sent.some((x) => /Pichla kaam band kar diya: account form for 8587801969/.test(x.text)), sent);
  // nothing open: no "closed" line
  sent.length = 0; fresh.length = 0; closes = [];
  await escalation.handleReply({ from: P, chatId: P + '@cloud', isGroup: false, body: 'hello' });
  check('nothing open: no closed line', fresh.length === 1 && !sent.some((x) => /Pichla kaam/.test(x.text)), sent);
  // "pending" is not a greeting: nothing closed
  sent.length = 0; fresh.length = 0;
  await escalation.handleReply({ from: P, chatId: P + '@cloud', isGroup: false, body: 'pending' });
  check('"pending" shows the questions and closes nothing', fresh.length === 0, fresh);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
