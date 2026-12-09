'use strict';
// Every Dealer Portal approval card goes to Prateek Sir as it comes, without waiting for his answer to the one before
// (founder, 9 Dec: "bot sent all one by one even prateek sir approve or not"). PORTAL_APPROVAL_ONE_BY_ONE=true: the queue.
const path = require('path');
const fs = require('fs');
const os = require('os');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-all-'));
process.env.SHARED_DIR = process.env.DATA_DIR;
process.env.DEALER_PORTAL_URL = '';
delete process.env.PORTAL_APPROVAL_ONE_BY_ONE;
const lb = require('../src/core/lossBilling');
lb.approvers = () => ({ '919999000001': 'Prateek Sir' });
require('../src/core/escalation').ensureWindow = async () => {};
const pa = require('../src/core/portalApprovals');

let fail = 0;
const check = (name, ok, got) => {
  if (!ok) fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(got)}`);
};
const sent = [];
const bot = { transport: { sendText: async () => {} }, sendForApproval: async (p, t, id) => sent.push({ p, id, t }) };

(async () => {
  const a = await pa.askSuper(bot, { refs: ['1'], customer: 'First Motors', okBy: 'Arun Sir', label: 'DSB-A' });
  const b = await pa.askSuper(bot, { refs: ['2'], customer: 'Kamla Motors', okBy: 'Arun Sir', label: 'DSB-B' });
  const c = await pa.askSuper(bot, { refs: ['3'], customer: 'Third Motors', okBy: 'Arun Sir', label: 'DSB-C' });
  check('three cards, three sent at once', sent.map((x) => x.id).join(',') === [a, b, c].join(','), sent.map((x) => x.id));
  check('all three open with him', [a, b, c].every((id) => pa.get(id).status === 'open'), [a, b, c].map((id) => pa.get(id).status));
  check('no "more waiting" line on a card', sent.every((x) => !/more waiting/.test(x.t)), sent.map((x) => x.t));
  console.log(fail ? `\n${fail} FAILED` : '\nall passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('ERR', e.stack);
  process.exit(1);
});
