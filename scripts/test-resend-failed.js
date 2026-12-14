'use strict';
// core/resendFailed (14 Dec): an approver's message WhatsApp took and then failed (131042 payment, 131000) goes again.
// node scripts/test-resend-failed.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resend-'));
process.env.DATA_DIR = dir;
process.env.SHARED_DIR = dir;
process.env.ADMIN_NUMBERS = '';

let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name}${!ok && extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`);
};

require('../src/core/lossBilling').approvers = () => ({ '919999492550': 'Prateek Sir' });
const rf = require('../src/core/resendFailed');

const P = '919999492550';
const card = { messaging_product: 'whatsapp', to: P, type: 'text', text: { body: '📉 *LOSS-13 — loss billing request*' } };
let refuse = false;
const posted = [];
let n = 0;
const transport = { _post: async (p, b) => { posted.push(b); if (refuse) throw new Error('CloudAPI: (#131042) payment'); return { messages: [{ id: 'wamid.new' + ++n }] }; } };

(async () => {
  // 1. Kept only for an approver.
  rf.remember('wamid.1', '123/messages', card);
  rf.remember('wamid.2', '123/messages', { ...card, to: '918000000001' });
  rf.remember('wamid.3', '123/messages', { messaging_product: 'whatsapp', status: 'read', message_id: 'x', to: P });
  check('approver message kept', Boolean(rf._sent.get('wamid.1')));
  check('customer message not kept', !rf._sent.get('wamid.2'));
  check('a read mark not kept', !rf._sent.get('wamid.3'));

  // 2. A later failure: a passing one queues it, one that means what it says does not.
  check('131042 payment failure -> queued', rf.onFailed({ id: 'wamid.1', to: P, code: 131042, why: 'payment' }) === true);
  rf.remember('wamid.4', '123/messages', card);
  check('131047 (no 24h window) -> not queued', rf.onFailed({ id: 'wamid.4', to: P, code: 131047 }) === false);
  check('unknown id -> nothing', rf.onFailed({ id: 'wamid.zz', to: P, code: 131000 }) === false);

  // 3. Meta still refusing: kept, round stops.
  refuse = true;
  let r = await rf.runOnce(transport);
  check('still refused: kept for the next round', r.failed === 1 && rf._queue.get('wamid.1'), r);

  // 4. Meta back: the same body goes again, kept under its new id.
  refuse = false;
  posted.length = 0;
  r = await rf.runOnce(transport);
  check('back: sent again, same body', r.sent === 1 && posted.length === 1 && posted[0].text.body === card.text.body, { r, posted });
  check('queue empty after', [...rf._queue.entries()].length === 0);
  const again = rf._sent.get('wamid.new' + n);
  check('kept under its new id with the try counted', again && again.tries === 2, again);

  // 5. Fails again later -> queued again; a round sends it.
  check('its new id fails again -> queued again', rf.onFailed({ id: 'wamid.new' + n, to: P, code: 131000 }) === true);
  r = await rf.runOnce(transport);
  check('sent once more', r.sent === 1);

  // 6. Given up after 6 tries.
  rf.remember('wamid.9', '123/messages', card, { tries: 6, first: Date.now() });
  check('after 6 resends -> given up', rf.onFailed({ id: 'wamid.9', to: P, code: 131042 }) === false);

  // 7. Older than 6 hours -> not sent again.
  rf.remember('wamid.10', '123/messages', card, { tries: 0, first: Date.now() - 7 * 3600000 });
  check('older than 6 hours -> not queued', rf.onFailed({ id: 'wamid.10', to: P, code: 131042 }) === false);

  // 8. The Cloud transport keeps what it posts.
  const CT = require('../src/wa/cloudTransport');
  const Klass = CT.CloudTransport || CT;
  const of = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ messages: [{ id: 'wamid.ct1' }] }) });
  try {
    const t = Object.create(Klass.prototype);
    t.botKey = 'customer';
    await t._post('123/messages', card);
    check('cloudTransport._post keeps an approver message', Boolean(rf._sent.get('wamid.ct1')));
  } finally {
    global.fetch = of;
  }

  // 9. Off.
  process.env.RESEND_FAILED = 'off';
  rf.remember('wamid.11', '123/messages', card);
  check('RESEND_FAILED=off keeps nothing', !rf._sent.get('wamid.11'));

  console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('threw', e);
  process.exit(1);
});
