#!/usr/bin/env node
'use strict';
// POST /api/notify/customer — another app sends a customer's number, the bot
// sends them the approved template (founder, 10 Oct). Offline: the WhatsApp
// line is a stand-in that records what it was asked to send.
//
//   npm run test:notify
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-notify-test-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
process.env.DATA_DIR = scratch;
process.env.CONSOLE_PORT = String(39000 + (process.pid % 900));
process.env.PORT = process.env.CONSOLE_PORT;
process.env.DASHBOARD_PORT = String(39900 + (process.pid % 90));
process.env.DASHBOARD_KEY = 'dash-key-for-test';
process.env.NOTIFY_API_KEY = 'notify-key-for-test';
process.env.CUSTOMER_NOTIFY_TEMPLATE = 'customer_hello';
process.env.CUSTOMER_NOTIFY_TEMPLATE_LANG = 'en';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''));
  }
};

const sent = [];
const texts = [];
let refuse = null;
const transport = {
  mode: 'CLOUD',
  status: () => ({}),
  sendTemplate: async (to, name, lang, components) => {
    if (refuse) throw new Error(refuse);
    sent.push({ to, name, lang, components });
    return 'wamid.test' + sent.length;
  },
  sendText: async (to, text) => {
    texts.push({ to, text });
    return 'wamid.text' + texts.length;
  },
};
require('../src/console/server').start({ customer: { transport } });
const url = `http://127.0.0.1:${process.env.CONSOLE_PORT}/api/notify/customer`;
const post = async (body, key) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

(async () => {
  await new Promise((r) => setTimeout(r, 300));
  const ok = await post({ phone: '98100 12345', name: 'Ramesh' }, 'notify-key-for-test');
  check('a number from the other app: the template goes to that customer', ok.status === 200 && ok.body.sent && sent[0] && sent[0].to === '919810012345' && sent[0].name === 'customer_hello', ok);
  check('...with the name as {{1}}', sent[0] && sent[0].components[0].parameters[0].text === 'Ramesh', sent[0]);
  check('...and the message id comes back', ok.body.messageId === 'wamid.test1', ok.body);
  const p = await post({ phone: '+91-9810012346', params: ['Ramesh', 'ORD-12'] }, 'notify-key-for-test');
  check('"params" fill {{1}}, {{2}} in order; +91 and dashes are fine', p.status === 200 && sent[1].to === '919810012346' && sent[1].components[0].parameters.map((x) => x.text).join(',') === 'Ramesh,ORD-12', sent[1]);
  const noKey = await post({ phone: '9810012345' });
  check('no key: 401, nothing sent', noKey.status === 401 && sent.length === 2, noKey);
  const dashKey = await post({ phone: '9810012345' }, 'dash-key-for-test');
  check('the dashboard key does not open it', dashKey.status === 401 && sent.length === 2, dashKey);
  const bad = await post({ phone: '12345' }, 'notify-key-for-test');
  check('not a mobile number: 400, nothing sent', bad.status === 400 && sent.length === 2, bad);
  const landline = await post({ phone: '01123456789' }, 'notify-key-for-test');
  check('a landline: 400', landline.status === 400, landline);
  refuse = 'CloudAPI: (#131042) Business eligibility payment issue';
  const failed = await post({ phone: '9810012345' }, 'notify-key-for-test');
  check('WhatsApp refusing it is reported as not sent, with Meta\'s reason', failed.status === 502 && failed.body.sent === false && /131042/.test(failed.body.error), failed);
  // THE ORDER CONTEXT: kept against the number, and put in front of the
  // customer's next message to the agent — once.
  refuse = null;
  const withCtx = await post({ phone: '9810012399', params: ['ORD-77', 'Dispatched today'], context: { orderNo: 'ORD-77', items: '16510M68K10 x2', eta: '12 Oct' } }, 'notify-key-for-test');
  check('an update with the order context is sent', withCtx.status === 200 && withCtx.body.sent, withCtx);
  const env = require('../src/agent/incoming').envelope({ from: '919810012399', chatId: '919810012399@cloud' }, { text: 'kab tak aayega?' });
  check('their reply reaches the agent with the order in front of it', /ORD-77/.test(env) && /16510M68K10 x2/.test(env) && /eta: 12 Oct/.test(env) && /kab tak aayega\?$/.test(env), env);
  const env2 = require('../src/agent/incoming').envelope({ from: '919810012399', chatId: '919810012399@cloud' }, { text: 'ok' });
  check('...only once — the next message has no note', !/ORD-77/.test(env2), env2);
  const other = require('../src/agent/incoming').envelope({ from: '919810000000', chatId: '919810000000@cloud' }, { text: 'hi' });
  check('another customer gets no note', other === 'hi', other);

  // THE BOT INTRODUCES ITSELF (founder, 12 Oct), in one short line.
  // Their 24-hour window open: as a text right after the template.
  require('../src/core/escalation').noteInbound('919810012355');
  const open = await post({ phone: '9810012355', name: 'Mohan' }, 'notify-key-for-test');
  const introLine = texts.find((x) => x.to === '919810012355');
  check('window open: the intro goes as a text after the template', open.body.introduced === 'sent' && introLine && /Main Prateek, Cartrends se/.test(introLine.text) && /Mohan ji/.test(introLine.text), { open: open.body, introLine });
  check('...and it is short (one line)', introLine && !/\n/.test(introLine.text) && introLine.text.length < 140, introLine);
  const envOpen = require('../src/agent/incoming').envelope({ from: '919810012355', chatId: '919810012355@cloud' }, { text: 'ok' });
  check('...so their reply is not told to introduce again', !/have not heard from you/.test(envOpen), envOpen);
  // Window closed: a text would be dropped, so none is sent; the bot's first
  // reply to them opens with the intro.
  const before = texts.length;
  const closed = await post({ phone: '9810012366', name: 'Sohan' }, 'notify-key-for-test');
  check('window closed: no text sent, the intro waits for their reply', closed.body.introduced === 'on first reply' && texts.length === before, closed.body);
  const envClosed = require('../src/agent/incoming').envelope({ from: '919810012366', chatId: '919810012366@cloud' }, { text: 'haan ji' });
  check('...their first message reaches the agent asking for the one-line intro', /have not heard from you/.test(envClosed) && /Main Prateek, Cartrends se/.test(envClosed), envClosed);
  const skip = await post({ phone: '9810012377', introduce: false }, 'notify-key-for-test');
  const envSkip = require('../src/agent/incoming').envelope({ from: '919810012377', chatId: '919810012377@cloud' }, { text: 'hi' });
  check('"introduce": false skips it', skip.body.introduced === 'skipped' && !/have not heard from you/.test(envSkip), { skip: skip.body, envSkip });

  // The same API on the public dashboard port (the other app's address).
  refuse = null;
  const r2 = await fetch(`http://127.0.0.1:${process.env.DASHBOARD_PORT}/api/notify/customer`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'notify-key-for-test' }, body: JSON.stringify({ phone: '9810012348', name: 'Suresh' }) });
  const b2 = await r2.json().catch(() => ({}));
  check('the public dashboard port answers it too, and sends the template', r2.status === 200 && b2.sent && sent[sent.length - 1].to === '919810012348', b2);
  const r3 = await fetch(`http://127.0.0.1:${process.env.DASHBOARD_PORT}/api/notify/customer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '9810012348' }) });
  check('...and refuses a call without the key there too', r3.status === 401, r3.status);
  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
