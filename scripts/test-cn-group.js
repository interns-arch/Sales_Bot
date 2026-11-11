#!/usr/bin/env node
'use strict';
// ANYTHING ABOUT A CREDIT NOTE GOES TO THE CREDIT NOTE GROUP (founder, 11 Nov). Car Shoppe's words of 6 Nov; the
// group post is stubbed, nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:cn-group
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-cn-group-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'CREDIT_NOTE_GROUP_ID']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
const whapi = require('../src/integrations/whapi');
const posts = [];
whapi.postToGroup = async (text, { group, mentions }) => (posts.push({ text, group, mentions }), 'wag-1');
whapi.sendFile = async (group, buffer, mime, name, caption, kind, opts) => (posts.push({ text: caption, group, photo: buffer.length, kind, mentions: opts && opts.mentions }), 'wag-2');
whapi.groupName = async () => 'CARTRENDS🤝CAR SHOPPE';
const cn = require('../src/core/cnGroup');
const { creditNoteRequest } = require('../src/agent/tools/askAgent');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
const GROUP = 'wag-120363401667103074@whapi';
const customer = { buyerId: 336, name: 'M/S Car Shoppe' };
const cfg = (chatId, phone, message) => ({ configurable: { chatId, phone, customer, message } });

(async () => {
  console.log('[1] In a customer group (Car Shoppe, 6 Nov)');
  let r = JSON.parse(await creditNoteRequest.invoke({ theirWords: 'Request you to please generate CN of 99 — MRP difference' }, cfg(GROUP, '919891055003', { body: 'x' })));
  console.log((posts[0] || { text: '' }).text.split('\n').map((l) => '      | ' + l).join('\n'));
  check('posted in Issue Credit Notes Directly', r.sent === true && posts.length === 1 && posts[0].group === '120363431318298831', posts);
  check('...with the customer, account, who, where and their words', /M\/S Car Shoppe \(account 336\)/.test(posts[0].text) && /\+91 98910 55003/.test(posts[0].text) && /CAR SHOPPE/.test(posts[0].text) && /generate CN of 99/.test(posts[0].text), posts[0].text);
  check('the finance head tagged by number, and no name', /@919958896978/.test(posts[0].text) && JSON.stringify(posts[0].mentions) === '["919958896978"]' && !/bSirb/.test(posts[0].text), posts[0]);
  r = JSON.parse(await creditNoteRequest.invoke({ theirWords: 'Request you to please generate CN of 99 — MRP difference' }, cfg(GROUP, '919891055003', { body: 'x' })));
  check('the same words again: once', r.sent === true && posts.length === 1, posts.length);

  console.log('\n[2] One to one, with a photo');
  r = JSON.parse(await creditNoteRequest.invoke({ theirWords: 'CN kab milega, 2 piece toot ke aaye' }, cfg('919000066001@cloud', '919000066001', { mediaBase64: 'aGVsbG8=', mediaMime: 'image/jpeg' })));
  check('the photo goes with it, tagged too', r.sent === true && posts.length === 2 && posts[1].photo > 0 && posts[1].kind === 'image' && /direct chat/.test(posts[1].text) && JSON.stringify(posts[1].mentions) === '["919958896978"]', posts[1]);

  console.log('\n[3] Our agent\'s request');
  await cn.post({ chatId: '919000066002@cloud', phone: '919000066002', customer: { name: 'Kalra Motors', accountId: 77 }, by: 'Ronak', words: 'CNR-0100 — Kalra Motors, bill 3400, damaged, ₹500' });
  check('says who filed it', posts.length === 3 && /By: Ronak/.test(posts[2].text) && /Kalra Motors \(account 77\)/.test(posts[2].text), posts[2]);

  console.log('\n[4] Not sent');
  check('said in that group itself: not posted to itself', (await cn.post({ chatId: 'wag-120363431318298831@whapi', phone: '919000066003', words: 'cn?' })) === true && posts.length === 3);
  whapi.postToGroup = async () => null;
  r = JSON.parse(await creditNoteRequest.invoke({ theirWords: 'cn chahiye abhi' }, cfg('919000066004@cloud', '919000066004', {})));
  check('the group would not take it: the model is told so, no false "sent"', r.sent === false, r);

  console.log('\n[5] An agent\'s request goes only to the group (founder, 11 Nov)');
  whapi.postToGroup = async (text, { group, mentions }) => (posts.push({ text, group, mentions }), 'wag-1');
  const creditNotes = require('../src/core/creditNotes');
  const CustomerBot = require('../src/bots/customerBot');
  const direct = [];
  const fake = {
    key: 'customer',
    transport: { sendText: async (to, x) => (direct.push({ to, x }), 'wamid.D'), sendToChat: async (to, x) => (direct.push({ to, x }), 'wamid.D') },
    creditNoteBranch: async () => {},
    sendCreditNoteMsg: CustomerBot.prototype.sendCreditNoteMsg,
    trackCreditNoteCopy() {},
  };
  const said = [];
  const before = posts.length;
  await CustomerBot.prototype.submitCreditNote.call(fake, { chatId: '919000066005@cloud', from: '919000066005' }, { customer: { name: 'Kalra Motors', accountId: 77, found: true }, bill: '3400', reason: { code: 'damaged', label: 'Damaged' }, amount: '₹500' }, async (x) => (said.push(x), true), (en, hi) => hi || en);
  const req = creditNotes.all().sort((a, b) => (b.at || 0) - (a.at || 0))[0];
  check('in the group, tagged', posts.length === before + 1 && posts[before].group === '120363431318298831' && posts[before].text.includes(req.id) && JSON.stringify(posts[before].mentions) === '["919958896978"]', posts[before]);
  check('...and to nobody one by one', direct.length === 0, direct);
  check('the agent hears it went to the group', /credit note group mein bhej diya/.test(said[0]), said);

  console.log('\n[6] "done" in the group');
  const beforeNote = posts.length;
  const replies = [];
  await CustomerBot.prototype.decideCreditNote.call({ ...fake, sendCreditNoteMsg: async (r, to, x) => (direct.push({ to, x }), true) }, req, { kind: 'done', cnNumber: 'RINV/123' }, '919000066009', async (x) => (replies.push(x), true), (en, hi) => hi || en, { inGroup: true });
  check('any member of the group can mark it done', req.status === 'issued' || creditNotes.get(req.id).status === 'issued', creditNotes.get(req.id));
  check('the agent who asked is told; no one else one by one', direct.length === 1 && direct[0].to === '919000066005' && /RINV\/123/.test(direct[0].x) && posts.length === beforeNote, direct);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
