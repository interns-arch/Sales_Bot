'use strict';
// An open advance-order question leaves a "haan" to a newer question the bot asked after it (founder, 1 Dec: "check
// ronak msg log why bot punch advance order when he setup discount"; live, Ronak 12:30–12:43 IST: "Advance order book
// kar dun?" for BALAJI EXTRUSION MACHINES, then "Isi customer ka discount setup karein? (haan / nahi)" — his "haan"
// booked advance order 4764). Made-up numbers; nothing is sent. No database, WhatsApp, portal or model.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-adv-newer-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const bot = new CustomerBot();
  const ei = require('../src/core/etaInquiry');
  const ec = require('../src/core/etaConsent');
  const last = require('../src/core/lastAsked');
  const CHAT = '919000020100@cloud';
  const was = { get: ei.get, accept: ei.accept, close: ei.close, booked: bot.advanceBookedReply, ecGet: ec.get };
  const booked = [];
  const MIN = 60000;
  const t = (en, hi) => hi;
  const msg = (id, body, extra = {}) => ({ from: '919000020100', chatId: CHAT, isGroup: false, id, body, contextId: null, hasMedia: false, mediaType: 'text', ...extra });
  try {
    const askedAt = Date.now() - 13 * MIN;
    ei.get = (c) => (c === CHAT ? { id: 'INQ-TEST', at: askedAt, lines: [{ partNo: 'A1', qty: 1 }] } : null);
    ei.accept = async () => (booked.push('INQ-TEST'), { booked: true, orderNo: '9999' });
    ei.close = () => {};
    bot.advanceBookedReply = async () => true;
    const reply = async () => true;

    console.log('\n[1] the advance question is the latest one');
    last.note(CHAT, 'Advance order book kar dun?\n👉 *haan* / *nahi*', askedAt);
    check('"haan" books it, as before', (await bot.answerEtaInquiry(msg('a1', 'haan'), reply, t)) === true && booked.length === 1, JSON.stringify(booked));

    console.log('\n[2] a newer question was asked after it (the Ronak case)');
    booked.length = 0;
    last.note(CHAT, '*BALAJI EXTRUSION MACHINES*\nDiscount: none\n\nIsi customer ka discount setup karein? (haan / nahi)', Date.now() - MIN);
    check('"haan" is left for the discount question — nothing booked', (await bot.answerEtaInquiry(msg('a2', 'haan'), reply, t)) === false && booked.length === 0, JSON.stringify(booked));
    check('...nor after a cart question ("Order place kar dun?")', (last.note(CHAT, '🛒 cart\n\nOrder place kar dun?', Date.now() - MIN), (await bot.answerEtaInquiry(msg('a3', 'haan'), reply, t)) === false && booked.length === 0));

    console.log('\n[3] a newer message that asks nothing does not count');
    last.note(CHAT, 'Advance order book kar dun?\n👉 *haan* / *nahi*', askedAt);
    last.note(CHAT, '✅ Cart mein add ho gaya.', Date.now() - MIN);
    check('"haan" still books it', (await bot.answerEtaInquiry(msg('a4', 'haan'), reply, t)) === true && booked.length === 1, JSON.stringify(booked));

    console.log('\n[4] the post-order advance question (etaConsent) too');
    booked.length = 0;
    ec.get = (c) => (c === CHAT ? { orderId: 'ORD-77', at: askedAt, lines: [] } : null);
    last.note(CHAT, 'Isi customer ka discount setup karein? (haan / nahi)', Date.now() - MIN);
    check('"haan" is not taken by it after a newer question', (await bot.answerEtaConsent(msg('a5', 'haan'), reply, t)) === false);
  } finally {
    Object.assign(ei, { get: was.get, accept: was.accept, close: was.close });
    ec.get = was.ecGet;
    bot.advanceBookedReply = was.booked;
  }
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
