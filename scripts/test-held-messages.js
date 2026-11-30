'use strict';
// No templates: a message to a closed chat waits up to 30 days and goes when they write (founder, 30 Nov: "stop
// sending template and bot store the msg in queue for 30 days and only he send hi then bot send all msg").
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_TEMPLATES', 'HOLD_OUTSIDE_WINDOW', 'SENSIBOT_API_KEY']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-held-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.cloud.phoneNumberId = 'PNID';
config.cloud.token = 'test-only';
const store = require('../src/store');
const held = require('../src/core/heldMessages');
const esc = require('../src/core/escalation');

const posts = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://graph.facebook.com')) throw new Error('no network in this test: ' + u);
  if (/\/media$/.test(u)) return { ok: true, status: 200, json: async () => ({ id: 'MEDIA1' }) };
  const body = JSON.parse(opts.body);
  posts.push(body);
  return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.' + posts.length }] }) };
};

let fails = 0;
const check = (n, ok, extra) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(extra === undefined ? '' : extra).slice(0, 500))); if (!ok) fails++; };

(async () => {
  const Cloud = require('../src/wa/cloudTransport');
  const T = Cloud.CloudTransport || Cloud;
  const botKey = Object.keys(config.bots)[0];
  const t = new T(botKey, 'test');
  const P = '919000000777';

  // Closed chat (never wrote): nothing goes to WhatsApp.
  const id1 = await t.sendText(P, 'ORD-1 ka bill ready hai');
  const id2 = await t.sendApproval(P, 'LOSS-9 — loss billing request', 'LOSS-9');
  const id3 = await t.sendDocument(P + '@cloud', Buffer.from('%PDF-1.4 test'), 'INV-1.pdf', 'application/pdf', 'Bill INV-1');
  const id4 = await t.sendTemplate(P, 'order_update', 'en', [{ type: 'body', parameters: [{ type: 'text', text: 'SO 4790' }, { type: 'text', text: 'Bill ready' }] }]);
  const id5 = await t.sendDocumentTemplate(P, 'invoice_pdf', 'en', Buffer.from('%PDF-1.4 two'), 'INV-2.pdf', ['INV-2', 'Kalra Motors']);
  await esc.ensureWindow(t, P, 'Details follow', 'Helper');
  await t.sendText(P, 'ORD-1 ka bill ready hai'); // the same words again: kept once
  check('closed chat: nothing sent to WhatsApp, no template', posts.length === 0, posts);
  check('each send says it is held', [id1, id2, id3, id4, id5].every((x) => /^held:/.test(String(x))), [id1, id2, id3, id4, id5]);
  check('five kept (same words once, no opener)', held.count(P) === 5, held.count(P));
  check('the file is kept on disk', fs.readdirSync(path.join(config.dataDir, 'held-files')).length === 2);

  // Open chat: goes at once.
  const Q = '919000000888';
  esc.noteInbound(Q);
  await t.sendText(Q, 'hello now');
  check('open chat: sent straight away', posts.length === 1 && posts[0].to === Q && held.count(Q) === 0, posts);
  posts.length = 0;

  // They write: everything goes, oldest first, after one line saying how many.
  esc.noteInbound(P);
  const n = await held.flush(t, P);
  const kinds = posts.map((x) => x.type + (x.interactive ? ':' + x.interactive.type : ''));
  check('all five sent when they write', n === 5 && held.count(P) === 0, { n, left: held.count(P) });
  check('a line first, then in order (the repeated words moved last)', /5 messages kept for you/.test(posts[0].text.body) && kinds.slice(1).join() === 'interactive:button,document,text,document,text' && /ORD-1/.test(posts[5].text.body), kinds);
  check('the approval keeps its buttons', posts[1].interactive.action.buttons[0].reply.id === 'OK LOSS-9', posts[1]);
  check("the template's words as a plain message", /SO 4790\nBill ready/.test(posts[3].text.body), posts[3]);
  check('kept files removed after sending', fs.readdirSync(path.join(config.dataDir, 'held-files')).length === 0);
  check('a second flush sends nothing', (await held.flush(t, P)) === 0);

  // An old one says when it was meant to go; 30 days old is dropped.
  const R = '919000000999';
  held.hold(botKey, R, { kind: 'text', text: 'two days old' });
  held.hold(botKey, R, { kind: 'text', text: 'too old' });
  const raw = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'held-messages.json'), 'utf8'));
  raw[R][0].at = Date.now() - 2 * 24 * 3600e3;
  raw[R][1].at = Date.now() - 31 * 24 * 3600e3;
  fs.writeFileSync(path.join(config.dataDir, 'held-messages.json'), JSON.stringify(raw));
  held._reset();
  check('older than 30 days: dropped', held.count(R) === 1);
  posts.length = 0;
  esc.noteInbound(R);
  await held.flush(t, R);
  check('one kept for days carries its time', posts.length === 1 && /^🕒 .+\ntwo days old/.test(posts[0].text.body), posts);

  // Switched off: as before.
  process.env.HOLD_OUTSIDE_WINDOW = 'off';
  posts.length = 0;
  await t.sendText('919000000666', 'off test');
  check('HOLD_OUTSIDE_WINDOW=off: sent as before', posts.length === 1);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
