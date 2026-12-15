#!/usr/bin/env node
'use strict';
// GROUP DIRECT PUNCH — TRY TO BREAK IT (founder, 14 Dec: "test all the case and try to break and also voice note work").
// The real confirm_order tool, offline: the AI model and the portal punch are stubbed, nothing leaves this machine.
//   node scripts/test-group-punch-break.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grouppunch-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', ODOO_URL: '' });
delete process.env.DIRECT_PUNCH_CUSTOMER_GROUPS;
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got === undefined ? '' : got).slice(0, 260))); if (!ok) fails++; };

(async () => {
  const store = require('../src/store');
  const orders = require('../src/core/orders');
  const ai = require('../src/core/ai');
  const gc = require('../src/core/groupCustomer');
  const config = require('../src/config');
  const { confirmOrder } = require('../src/agent/tools/orders');
  const punchCheck = require('../src/core/punchCheck');

  // The punch check's model: a careful reader stand-in. It sees exactly what punchCheck would send.
  const shown = [];
  ai._setModel(async (system, user) => {
    shown.push(user);
    const said = (user.split('Their reply to the draft:\n')[1] || '').toLowerCase();
    if (/rate|kam|discount|disc /.test(said)) return { decision: 'problem', why: 'rate' };
    if (/\b\d+\s*(hi|only)\b|sirf|hata/.test(said)) return { decision: 'change', why: 'qty' };
    if (/\?|kab|kitne/.test(said)) return { decision: 'question', why: 'asks' };
    if (/nahi|nhi|mat|no\b|cancel/.test(said)) return { decision: 'no', why: 'no' };
    if (/haan|han|ha ji|kar\s*do|kardo|kar dijiye|bill|ok|yes|👍|punch/.test(said)) return { decision: 'yes', why: 'go-ahead' };
    return { decision: 'other', why: 'unclear' };
  });
  const punched = [];
  let punchResult = () => ({ soNumber: 'SO-T', unallocatedOrderId: null, placed: [{ soNumber: 'SO-T' }], backordered: [], skipped: [], short: [], punchedLines: [] });
  const realConfirm = orders.confirm;
  orders.confirm = async (o) => { punched.push(o.id); const r = punchResult(o); if (r.soNumber) { o.status = 'confirmed'; o.soNumber = r.soNumber; store.save(); } return r; };
  const sent = [];
  const bot = { key: 'customer', transport: { sendToChat: async (c, x) => (sent.push({ c, x: String(x) }), 'id' + sent.length), sendDocument: async (c, d) => (sent.push({ c, x: '[doc] ' + ((d && d.caption) || '') }), 'd' + sent.length), sendFile: async (c, d) => (sent.push({ c, x: '[file]' }), 'f' + sent.length) }, recordOutgoing() {} };

  const CUST = { buyerId: 7741, name: 'Vinod Automobile Reg', phone: '919205806808', found: true };
  const GROUP = 'wag-120363412070802334@whapi';
  gc.set(GROUP, CUST, 'test');
  const INTERNAL = 'wag-' + config.internalGroups[0] + '@whapi';
  let n = 0;
  const cart = (chatId, lines) => {
    for (const o of store.orders()) if (o.chatId === chatId && o.status === 'draft') o.status = 'cancelled';
    const o = orders.getOrCreateDraft(chatId, CUST);
    o.portalCustomer = CUST;
    o.lines = lines.map((l) => ({ source: 'portal', item: l[0], partNo: l[0], qty: l[1], available: l[2], rate: 500, mrp: 600, discountPercent: 15 }));
    o.quotedAt = new Date().toISOString();
    store.save();
    return o;
  };
  const msg = (chatId, body, extra = {}) => ({ id: 'm' + ++n, chatId, from: '919205806808', body, receivedAt: Date.now(), whapiGroup: chatId.startsWith('wag-') ? chatId.replace(/\D/g, '') : undefined, ...extra });
  const run = async (chatId, m, answer = 'yes') => {
    punched.length = 0; sent.length = 0; shown.length = 0;
    const out = await confirmOrder.invoke({ answer }, { configurable: { chatId, thread_id: chatId, phone: m.from, customer: CUST, bot, message: m } });
    let j; try { j = JSON.parse(out); } catch (_) { j = { raw: out }; }
    return j;
  };
  let pn = 0;
  // A new part every case: the same part twice is (rightly) caught as "ordered just now" (core/repeatOrder).
  Object.defineProperty(global, 'one', { get: () => [['TP' + String(++pn).padStart(4, '0'), 1, 2]] });

  console.log('\n[text go-aheads in a customer group: punched at once, no draft SO]');
  for (const words of ['haan', 'Han ji', 'kardo', 'Kar dijiye', 'bill kar dijiye', 'Bill kardo', 'BILL', 'ok', '👍', 'haan ji punch kar do']) {
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, words));
    check(`"${words}" → punched once, no draft`, punched.length === 1 && !sent.some((s) => /Draft SO/.test(s.x)), { r, punched, sent });
  }

  console.log('\n[not a go-ahead: nothing punched]');
  for (const words of ['rate kam karo', '2 hi karo', 'kab tak aayega?', 'nahi abhi nahi', 'cancel', 'disc setup nhi hai', 'hmm']) {
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, words));
    check(`"${words}" → not punched`, punched.length === 0 && r.placed !== true, { r, punched });
  }

  console.log('\n[voice notes]');
  {
    cart(GROUP, one);
    const v = msg(GROUP, '', { hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', _transcript: 'haan bhai bill kar do' });
    const r = await run(GROUP, v);
    check('voice "haan bhai bill kar do" (no typed words) → punched', punched.length === 1, { r, shown });
    check('...the punch check read the voice note\'s words', shown.some((s) => /haan bhai bill kar do/.test(s)), shown);
  }
  {
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, '', { hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', _transcript: 'abhi rehne do rate kam karo' }));
    check('voice "rate kam karo" → not punched', punched.length === 0, { r });
  }
  {
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, '', { hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', _transcript: null }));
    check('voice that could not be read → not punched', punched.length === 0, { r });
  }
  {
    // media pipeline: the transcript it reads must stay on the message for the punch check
    const media = require('../src/pipeline/media');
    const speech = require('../src/integrations/speech');
    const realT = speech.transcribe;
    speech.transcribe = async () => 'haan kar do';
    const v = msg(GROUP, '', { hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg' });
    await media.readForAgent(bot, v);
    speech.transcribe = realT;
    check('media pipeline keeps the voice note\'s words on the message', v._transcript === 'haan kar do', v._transcript);
  }

  console.log('\n[stock]');
  {
    const o = cart(GROUP, [['A1x', 2, 2], ['B2x', 3, 0], ['C3x', 5, 2]]);
    let seenLines = null;
    punchResult = (ord) => { seenLines = ord.lines.length; return { soNumber: 'SO-T2', placed: [{ soNumber: 'SO-T2' }], backordered: [], skipped: [{ partNo: 'B2' }], short: [{ partNo: 'C3', asked: 5, punched: 2 }], punchedLines: [] }; };
    const r = await run(GROUP, msg(GROUP, 'bill kar do'));
    check('part in stock, part not → punched once (the portal punch takes only the in-stock pieces)', punched.length === 1 && seenLines === 3, { r, o: o.id });
  }
  {
    cart(GROUP, [['B2', 3, 0]]);
    punchResult = () => ({ nothingInStock: true, skipped: [{ partNo: 'B2' }] });
    const r = await run(GROUP, msg(GROUP, 'haan'));
    check('nothing in stock → no order placed, told so', r.placed !== true && !/placed: true/.test(JSON.stringify(r)), r);
    punchResult = () => ({ soNumber: 'SO-T', placed: [{ soNumber: 'SO-T' }], backordered: [], skipped: [], short: [], punchedLines: [] });
  }

  console.log('\n[where it must NOT punch at once]');
  {
    const DM = '919205806808@cloud';
    cart(DM, one);
    const r = await run(DM, msg(DM, 'haan'));
    check('customer\'s own chat: draft SO first, not punched', punched.length === 0 && (r.draftSent !== undefined || /draft/i.test(JSON.stringify(r))), r);
  }
  {
    cart(INTERNAL, one);
    const r = await run(INTERNAL, msg(INTERNAL, 'haan'));
    check('our own group: draft SO first, not punched', punched.length === 0, r);
  }
  {
    const UNLINKED = 'wag-120363999999999999@whapi';
    cart(UNLINKED, one);
    const r = await run(UNLINKED, msg(UNLINKED, 'haan'));
    check('a group linked to no customer: draft SO first, not punched', punched.length === 0, r);
  }
  {
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, 'haan', { _resumed: true }));
    check('a message that waited for our person → not punched', punched.length === 0 && r.waitedMessage, r);
  }

  console.log('\n[twice]');
  {
    cart(GROUP, one);
    await run(GROUP, msg(GROUP, 'haan'));
    const first = punched.length;
    const r2 = await run(GROUP, msg(GROUP, 'haan'));
    check('a second "haan" after the punch → not punched again', first === 1 && punched.length === 0, r2);
  }
  {
    // The portal punch's own lock (core/orders.confirm, the real one): a second confirm of the same order while the
    // first is running is turned away, and a placed order is never sent again.
    const o = cart(GROUP, one);
    const [a, b] = await Promise.all([realConfirm(o), realConfirm(o)]);
    check('the same order confirmed twice at once → the second is turned away', Boolean(a.busy) !== Boolean(b.busy), { a, b });
    o.status = 'confirmed'; o.soNumber = 'SO-X';
    const c = await realConfirm(o);
    check('...and a placed order is never punched again', c.alreadyPlaced === true, c);
  }

  console.log('\n[the check cannot be made]');
  {
    ai._setModel(async () => { throw new Error('timeout'); });
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, 'haan kar do'));
    check('model down → not punched, asked again', punched.length === 0, r);
  }

  console.log('\n[off switch]');
  {
    ai._setModel(async () => ({ decision: 'yes', why: 'ok' }));
    process.env.DIRECT_PUNCH_CUSTOMER_GROUPS = 'off';
    cart(GROUP, one);
    const r = await run(GROUP, msg(GROUP, 'haan'));
    check('DIRECT_PUNCH_CUSTOMER_GROUPS=off → draft SO first again', punched.length === 0, r);
    delete process.env.DIRECT_PUNCH_CUSTOMER_GROUPS;
  }

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
