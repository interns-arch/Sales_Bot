#!/usr/bin/env node
'use strict';
// MODULE 9, SO AND INVOICE LINKING. No database, WhatsApp, real portal or model: an in-memory store,
// and file names as the bot really writes them (read live on 4 Nov).
//
//   npm run test:doc-links
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-doc-links-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_DOC_LINKS = 'shadow';

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const dl = require('../src/core/convo/docLinks');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const portal = require('../src/integrations/dealerPortal');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const CUST = '919000092001@cloud';
const OTHER = '919000092002@cloud';
const GROUP = 'wag-120363000000000957@whapi';
const so = (no, order, shop = 'Sample Motors') => `SO ${no} - Order ${order} - ${shop}`;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
};
// As core/chatLog hands a file to the engine.
const send = async (to, file, caption, extra = {}) => {
  engine.outgoing({ to, text: `${extra.template ? `[template ${extra.template}] ` : ''}[file] ${file}.pdf - ${caption}`, kind: 'document', wamid: extra.noId ? null : 'wamid.' + ++seq, ...extra });
  await engine.settled();
  now += 60000;
};
const sendSo = (to, no, order, extra) => send(to, so(no, order), so(no, order), extra);
const sendBill = (to, inv, order, extra) => send(to, `Bill ${inv} - Order ${order}`, `🧾 Aapka bill ${inv} — Order ${order}`, extra);
const bills = () => repo._docLinks.filter((d) => d.doc_type === 'bill');
const last = () => bills()[bills().length - 1];

async function main() {
  gc.isStaffNumber = () => false;
  gc.isAgentNumber = () => false;
  gc.get = () => null;
  gc.isInternal = () => false;
  salesOrder.activeCustomer = () => null;
  customers.known = () => null;
  portal.enabled = () => true;
  let parents = {};
  portal.order = async (id) => ({ order_id: Number(id), parent_order_id: parents[id] || null });

  console.log('\n[1] Reading the bot\'s own file names');
  {
    const p = (t) => dl.parseDoc(t);
    let d = p('[file] SO 237903 - Order 3419 - Sample Motors.pdf - SO 237903 - Order 3419 - Sample Motors');
    check('a confirmed SO', d.type === 'so' && d.soName === '237903' && d.orderId === '3419', d);
    d = p('[file] Draft SO 237903 - Order 3419 - Sample.pdf - x');
    check('a draft with its number', d.type === 'draft_so' && d.orderId === '3419', d);
    check('a draft with no number yet: no order to match', p('[file] Draft SO - M S MAX AUTOMOBILE.pdf - Draft SO - M S MAX AUTOMOBILE') === null);
    d = p('[file] Advance Order - 3174 - Noida Parts.pdf - Advance Order - 3174');
    check('an advance order', d.type === 'advance_so' && d.orderId === '3174', d);
    check('a draft advance order has no number to match', p('[file] Draft Advance Order - Noida Parts.pdf - x') === null);
    d = p('[file] Bill CT-DL-26-27 4184 - Order 2964.pdf - 🧾 Aapka bill CT-DL-26-27/4184 — Order 2964 · SO 237606');
    check('a bill', d.type === 'bill' && d.orderId === '2964' && d.invoiceNo === 'CTDL26274184', d);
    d = p('[template invoice_pdf] [file] Bill CT-MS-26-27 1030 - Order 3402.pdf - CT-MS-26-27/1030 | 3402');
    check('a bill by template, marked', d.type === 'bill' && d.orderId === '3402' && d.template === true, d);
    d = p('[file] Bill CT-1 - Sample Motors.pdf - Sample Motors · order 3402 · CT-1');
    check("the desk's bill: the order from its caption", d.type === 'bill' && d.orderId === '3402', d);
    check('an invoice list PDF names no order: not linked', p('[file] Invoice CT-DL-26-27-3547 - Shop.pdf - Shop · CT-DL-26-27/3547 · 2026-09-28') === null);
    check('a ledger is not this', p('[file] Ledger-M-S-Car-Place-2026-11-04.pdf - ledger') === null);
    check('words about a bill are not a bill', p('Aapka bill order 3402 ka ban gaya') === null);
    check('a customer called "SO Motors" is not an SO', p('[file] Parts - SO Motors.xlsx - Order list') === null);
  }

  console.log('\n[2] A bill finds its SO');
  {
    fresh();
    await sendSo(CUST, '237903', '3419');
    const s = repo._docLinks[0];
    check('an SO is stored: message id, order, chat, type, delivery', s.message_id && s.order_id === '3419' && s.chat_key === 'c:919000092001' && s.doc_type === 'so' && s.delivery === 'sent', s);
    await sendBill(CUST, 'CT-1', '3419');
    const b = last();
    check('the bill would reply to that SO message', b.verdict === 'would_reply' && b.plan.replyTo === s.message_id && b.plan.soName === '237903', b);
    check('...with the words asked for', b.plan.text === 'This is the invoice for your order.', b.plan);
    check('...through the Cloud API in a 1:1', b.plan.provider === 'cloud context', b.plan);

    fresh();
    await sendSo(GROUP, '237903', '3419');
    await sendBill(GROUP, 'CT-1', '3419');
    check('in a group: through Whapi', last().verdict === 'would_reply' && last().plan.provider === 'whapi quoted', last());
  }

  console.log('\n[3] Never the wrong SO');
  {
    fresh();
    await sendSo(CUST, '1001', '3001');
    await sendSo(CUST, '1002', '3002');
    await sendSo(CUST, '1003', '3003');
    const want = repo._docLinks.find((d) => d.order_id === '3002').message_id;
    await sendBill(CUST, 'CT-2', '3002');
    check('three SOs in one chat: the one with that order, not the newest', last().plan.replyTo === want && last().plan.soName === '1002', last());
    await sendBill(CUST, 'CT-9', '3999');
    check('a bill with no SO of its order here: fallback, never another SO', last().verdict === 'fallback' && !last().plan.replyTo && /order 3999/.test(last().plan.text), last());
    await sendBill(CUST, 'CT-3', '30');
    check('a number that only starts the same is not it', last().verdict === 'fallback', last());

    fresh();
    await sendSo(CUST, '1001', '3001');
    await sendBill(OTHER, 'CT-1', '3001');
    check('its SO went to another chat: fallback here, nothing crosses', last().verdict === 'fallback' && /another chat/.test(last().plan.why) && !last().plan.replyTo, last());

    fresh();
    await send(CUST, 'Draft SO 1001 - Order 3001 - Sample', 'x');
    await sendSo(CUST, '1001', '3001');
    const confirmed = repo._docLinks.find((d) => d.doc_type === 'so').message_id;
    await sendBill(CUST, 'CT-1', '3001');
    check('a draft and a confirmed SO: the confirmed one', last().plan.replyTo === confirmed && last().plan.to === 'so', last());

    fresh();
    await send(CUST, 'Draft SO 1001 - Order 3001 - Sample', 'x');
    await sendBill(CUST, 'CT-1', '3001');
    check('only the draft: that is the message they have', last().verdict === 'would_reply' && last().plan.to === 'draft_so', last());

    fresh();
    await send(CUST, 'Advance Order - 3174 - Sample', 'Advance Order - 3174');
    await sendBill(CUST, 'CT-1', '3174');
    check('an advance order is a target too', last().plan.to === 'advance_so', last());

    fresh();
    await sendSo(CUST, '1001', '3228');
    parents = { 322800002: '3228' };
    await sendBill(CUST, 'CT-1', '322800002');
    check("a split order's bill: its parent, as the portal says", last().verdict === 'would_reply' && last().plan.viaParent === true && last().plan.soOrder === '3228', last());
    parents = {};
    await sendBill(CUST, 'CT-2', '322800009');
    check('the portal not saying so: no guess from the digits', last().verdict === 'fallback', last());
    portal.order = async () => {
      throw new Error('HTTP 503');
    };
    await sendBill(CUST, 'CT-3', '322800010');
    check('the portal down: fallback, not a guess', last().verdict === 'fallback', last());
    portal.order = async (id) => ({ order_id: Number(id), parent_order_id: parents[id] || null });
  }

  console.log('\n[4] Once only');
  {
    fresh();
    await sendSo(CUST, '1001', '3001');
    await sendBill(CUST, 'CT-1', '3001');
    await sendBill(CUST, 'CT-1', '3001');
    check('the same bill again to the same chat: a duplicate', last().verdict === 'duplicate' && last().plan.action === 'none', last());
    await sendBill(CUST, 'CT-2', '3001');
    check('another bill on that order is its own', last().verdict === 'would_reply', last());
    await sendBill(OTHER, 'CT-1', '3001');
    check('the customer and their agent each get theirs (founder, 30 Oct)', last().verdict !== 'duplicate', last());
    const n = repo._docLinks.length;
    engine.outgoing({ to: CUST, text: '[file] Bill CT-1 - Order 3001.pdf - x', kind: 'document', wamid: 'wamid.same' });
    engine.outgoing({ to: CUST, text: '[file] Bill CT-1 - Order 3001.pdf - x', kind: 'document', wamid: 'wamid.same' });
    await engine.settled();
    check('one message handed over twice is one record', repo._docLinks.length === n + 1, repo._docLinks.length);
  }

  console.log('\n[5] What cannot be replied to');
  {
    fresh();
    await sendSo(CUST, '1001', '3001', { notDelivered: '131042' });
    const f = repo._docLinks[0];
    check('an SO that never went is recorded as failed', f.delivery === 'failed', f);
    await sendBill(CUST, 'CT-1', '3001');
    check('...and is no target', last().verdict === 'fallback', last());

    fresh();
    await sendSo(CUST, '1001', '3001', { noId: true });
    await sendBill(CUST, 'CT-1', '3001');
    check('an SO with no message id: fallback', last().verdict === 'fallback', last());

    fresh();
    await sendSo(CUST, '1001', '3001');
    await send(CUST, 'Bill CT-1 - Order 3001', 'CT-1 | 3001', { template: 'invoice_pdf' });
    check('a bill by template cannot be a reply: fallback that names the order', last().verdict === 'fallback' && /template/.test(last().plan.why) && /order 3001/.test(last().plan.text), last());

    fresh();
    await sendSo(CUST, '1001', '3001');
    await sendBill(CUST, 'CT-1', '3001', { notDelivered: '131042' });
    check('a bill that never went: not delivered', last().verdict === 'not_delivered', last());
    await sendBill(CUST, 'CT-1', '3001');
    check('...and sending it again is no duplicate', last().verdict === 'would_reply', last());

    fresh();
    await send(CUST, 'SO 1001 - Order 3001 - Sample', 'x', { admin: 'Shop' });
    check("a person's send from the console is not recorded as the bot's", repo._docLinks.length === 0, repo._docLinks);
    await send(CUST, 'Parts - 2026-11-04', '12 parts');
    check('other files: nothing', repo._docLinks.length === 0);
  }

  console.log('\n[6] Off, failing, and only reading');
  {
    const was = config.conversationEngine.docLinks;
    config.conversationEngine.docLinks = 'off';
    fresh();
    await sendSo(CUST, '1001', '3001');
    check('off: no record', repo._docLinks.length === 0);
    config.conversationEngine.docLinks = was;

    fresh();
    repo.insertDocLink = async () => {
      throw new Error('boom');
    };
    await sendSo(CUST, '1001', '3001');
    check('a failure here costs only this record: the message is kept', (await repo.chatMessages('c:919000092001', 5)).length === 1);

    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/docLinks.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    check('no way to send, or call a model', !/transport\.|\.send[A-Z(]|sendToChat|invoicePdf|soPdf|ai\._model|replyTo\(/.test(src));
    const mig = fs.readFileSync(path.join(__dirname, '../migrations/019_doc_links.sql'), 'utf8');
    check('migration only adds', !/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE)\b/i.test(mig));
    const down = fs.readFileSync(path.join(__dirname, '../migrations/019_doc_links.down.sql'), 'utf8').split('\n').filter((l) => /^\s*DROP/i.test(l));
    check('down script touches only its own table', down.length === 1 && down[0].includes('bot_doc_links'), down);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
