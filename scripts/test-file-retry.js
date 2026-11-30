#!/usr/bin/env node
'use strict';
// A FILE GOES AGAIN, ONCE, ON META'S GENERAL ERROR (founder, 5 Nov; live: "(#131000) Something went wrong" on the SO of
// order 3485). Made-up numbers; nothing is sent: every call to Meta is answered here.
//
//   npm run test:file-retry
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-file-retry-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.WA_CLOUD_TOKEN = 'test-token';
process.env.WA_PHONE_NUMBER_ID = '100';
process.env.HOLD_OUTSIDE_WINDOW = 'off'; // this checks the file retry, not the 24-hour hold (test-held-messages)

let uploads = 0;
let posts = [];
let answers = [];
const json = (ok, status, body) => ({ ok, status, json: async () => body });
global.fetch = async (url, init) => {
  if (/\/media$/.test(String(url))) {
    uploads++;
    return json(true, 200, { id: 'MEDIA-1' });
  }
  if (!/\/messages$/.test(String(url))) throw new Error('nothing else leaves this test: ' + url);
  posts.push(JSON.parse(init.body));
  const a = answers.shift();
  if (a) return json(false, 400, { error: { message: a } });
  return json(true, 200, { messages: [{ id: 'wamid.' + posts.length }] });
};

const { CloudTransport } = require('../src/wa/cloudTransport');
const t = new CloudTransport('customer', 'test');
const GENERAL = '(#131000) Something went wrong';
const WINDOW = '(#131047) Re-engagement message';

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const start = (...a) => {
  uploads = 0;
  posts = [];
  answers = a;
};
const pdf = (opts) => t.sendDocument('919000096001@cloud', Buffer.from('x'), 'SO.pdf', 'application/pdf', 'SO', opts);

async function main() {
  console.log('[1] A file');
  start(GENERAL);
  const id = await pdf();
  check('the general error: it goes again and the id comes back', id === 'wamid.2' && posts.length === 2, { id, posts });
  check('...the same file, not uploaded twice', uploads === 1 && posts[0].document.id === posts[1].document.id, { uploads });

  start();
  check('no error: once only', (await pdf()) === 'wamid.1' && posts.length === 1, posts);

  start(GENERAL, GENERAL);
  let err = await pdf().catch((e) => e);
  check('the general error twice: it stops at two, and says it failed', err instanceof Error && /131000/.test(err.message) && posts.length === 2, { err: String(err), n: posts.length });

  start(WINDOW);
  err = await pdf().catch((e) => e);
  check('any other refusal: not tried again', err instanceof Error && /131047/.test(err.message) && posts.length === 1, { err: String(err), n: posts.length });

  console.log('\n[2] As a reply');
  start(GENERAL);
  await pdf({ replyTo: 'wamid.SO' });
  check('the second try still answers the same message', posts.length === 2 && posts[1].context && posts[1].context.message_id === 'wamid.SO', posts);

  start(WINDOW);
  await pdf({ replyTo: 'wamid.SO' });
  check('a reply refused goes plain, as before', posts.length === 2 && !posts[1].context, posts);

  console.log('\n[3] A photo');
  start(GENERAL);
  const photo = await t.sendImage('919000096001@cloud', Buffer.from('x'), 'image/jpeg', 'QR');
  check('it goes again too', photo === 'wamid.2' && posts.length === 2 && uploads === 1, { photo, posts });

  console.log('\n[4] Words are not touched');
  start(GENERAL);
  err = await t.sendText('919000096001', 'hello').catch((e) => e);
  check('a text is not sent twice', err instanceof Error && posts.length === 1, { err: String(err), n: posts.length });

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
