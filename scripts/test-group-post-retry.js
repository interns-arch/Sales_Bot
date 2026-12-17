'use strict';
// core/groupRetry (14 Dec): group posts the group number refused (Whapi 401, logged out 10:00–11:45) are kept and
// sent once it works again — bills, dispatched / delivered messages, SO PDFs, Sales Invoice copies.
// node scripts/test-group-post-retry.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grpretry-'));
process.env.DATA_DIR = dir;
process.env.SHARED_DIR = dir;
process.env.DEALER_PORTAL_URL = '';
process.env.WA_TOKEN = '';
process.env.SALES_INVOICE_GROUP = '120363430505171361';

let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name}${!ok && extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`);
};

const portal = require('../src/integrations/dealerPortal');
portal.invoicePdf = async () => Buffer.from('%PDF bill');
portal.podFor = async () => ({ found: true, mime: 'application/pdf', buffer: Buffer.from('%PDF pod'), invoiceNo: 'CT-DL-26-27/5202', customer: 'Deep Motors' });
portal.account = async () => ({ name: 'Motorrific Private Limited' });
portal.homeBranchOf = async () => null;
require('../src/core/customerAgent').agentFor = async () => null;
const gc = require('../src/core/groupCustomer');
gc.groupFor = (id) => (Number(id) === 404 ? 'wag-120363421293979801@whapi' : null);

let down = true;
const calls = [];
const transport = {
  sendToChat: async (to, text) => (calls.push({ to, text }), down ? null : 'id' + calls.length),
  sendDocument: async (to, buf, name, mime, caption) => (calls.push({ to, name, caption }), down ? null : 'id' + calls.length),
};
const bot = { transport, recordOutgoing: () => {} };

const retry = require('../src/core/groupRetry');
const ou = require('../src/core/orderUpdates');
const ig = require('../src/core/invoiceGroup');

(async () => {
  // 1. A dispatched message refused -> kept.
  ou._seen.set('5347', { stage: 'dispatched', sent: { bill: 1 } });
  const tellD = ou._tellGroupDispatched;
  await tellD(bot, 'wag-120363431775218092@whapi', '5347', { stage: 'dispatched', on: '14 Dec', invoiceNo: 'CT-DL-26-27/5198' }, { odoo: '239286' });
  check('dispatched refused -> kept', retry.list().some((x) => x.key === 'dispatched:5347'), retry.list());

  // 2. A delivered message refused -> kept.
  ou._seen.set('5351', { stage: 'delivered', sent: { bill: 1 } });
  await ou._tellGroupDelivered(bot, 'wag-120363413149871315@whapi', '5351', { invoice_no: 'CT-DL-26-27/5202', customer_name: 'Deep Motors' }, '239289');
  check('delivered refused -> kept', retry.list().some((x) => x.key === 'delivered:5351'));

  // 3. A bill refused 3 times -> kept (no 1:1).
  ou._seen.set('5383', { stage: 'packed', sent: {} });
  await ou._tellBill(bot, '', { so: '5383', invoiceNo: 'CT-DL-26-27/5219', odoo: '239317', buyerId: 404, _tries: 3 });
  check('bill refused after its 3 tries -> kept', retry.list().some((x) => x.key === 'bill:5383'));
  check('bill: nothing sent 1:1', !calls.some((c) => !String(c.to).includes('@whapi')), calls.map((c) => c.to));

  // 4. A Sales Invoice copy refused -> kept.
  await ig.onEvent(bot, { order_id: '5373', status: 'invoiced', invoice_no: 'CT-DL-26-27/5218', odoo_so_name: '239309', buyer_id: 1, customer_name: 'Anil rebello' }, { mine: true });
  check('Sales Invoice copy refused -> kept', retry.list().some((x) => x.kind === 'invoice'));

  // 5. Still down: a round tries one and stops.
  const firstAt = retry.list().find((x) => x.key === 'dispatched:5347').at;
  const before = calls.length;
  let r = await retry.runOnce(bot);
  check('still down: one try, round stops', r.failed === 1 && r.sent === 0 && calls.length - before <= 2, { r, n: calls.length - before });
  check('still down: all 4 still kept', retry.list().length === 4, retry.list().map((x) => x.key));
  const again = retry.list().find((x) => x.key === 'dispatched:5347');
  check('refused again: kept with its first time', again && again.at === firstAt && again.tries === 1, again);

  // 6. Back up: every one goes in one round, each marked sent.
  down = false;
  const mark = calls.length;
  r = await retry.runOnce(bot);
  check('back up: all 4 sent in one round', r.sent === 4 && retry.list().length === 0, { r, left: retry.list() });
  const now = calls.slice(mark);
  check('dispatched text posted to its group', now.some((c) => c.to === 'wag-120363431775218092@whapi' && /dispatch ho gaya/.test(c.text || c.caption || '')), now); // the bill with the line as its caption (17 Dec)
  check('delivered + signed bill posted', now.some((c) => c.to === 'wag-120363413149871315@whapi' && /deliver ho gaya/.test(c.text || '')) && now.some((c) => c.to === 'wag-120363413149871315@whapi' && /Signed bill/.test(c.caption || '')));
  check('bill PDF posted to the customer group', now.some((c) => c.to === 'wag-120363421293979801@whapi' && /5383/.test(c.name || '')));
  check('Sales Invoice copy posted', now.some((c) => /120363430505171361/.test(c.to) && /5373/.test(c.name || '')));
  check('dispatched marked sent', ou._seen.get('5347').sent.dispatched > 0);
  check('delivered marked sent', ou._seen.get('5351').sent.delivered > 0);
  check('bill marked sent', ou._seen.get('5383').sent.bill > 0);

  // 7. Nothing twice: a round now sends nothing.
  const n2 = calls.length;
  await retry.runOnce(bot);
  check('next round sends nothing', calls.length === n2);

  // 8. Sent some other way meanwhile -> dropped without a send.
  retry.add('dispatched:5347', 'dispatched', { group: 'wag-x@whapi', so: '5347', s: { stage: 'dispatched' }, extra: {} }, 'again');
  const n3 = calls.length;
  r = await retry.runOnce(bot);
  check('already sent -> dropped, nothing posted', calls.length === n3 && retry.list().length === 0 && r.sent === 1);

  // 9. Older than 3 days -> dropped.
  retry.add('dispatched:9999', 'dispatched', { group: 'wag-y@whapi', so: '9999', s: { stage: 'dispatched' }, extra: {} }, 'old');
  const st = require('../src/store').load();
  const slot = st.chatState && st.chatState['groupRetry.waiting'];
  const rec = slot && (slot['dispatched:9999'] || {});
  if (rec && rec.value) rec.value.at = Date.now() - 4 * 86400000;
  else if (rec) rec.at = Date.now() - 4 * 86400000;
  const n4 = calls.length;
  r = await retry.runOnce(bot);
  check('older than 3 days -> dropped, not sent', calls.length === n4 && retry.list().length === 0, { r, left: retry.list() });

  // 10. Switch off.
  process.env.GROUP_RETRY = 'off';
  retry.add('dispatched:1', 'dispatched', {}, 'x');
  check('GROUP_RETRY=off keeps nothing', retry.list().length === 0);

  console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('threw', e);
  process.exit(1);
});
