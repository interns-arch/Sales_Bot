#!/usr/bin/env node
'use strict';
// A PAYMENT PHOTO THE BOT ASKED ABOUT WAITS FOR THE ANSWER (founder, 5 Nov: "until agent or other member not
// confirm it not send in collection group"; live, Amit's Rs 2,400). Made-up numbers, nothing sent.
// No database, WhatsApp, portal or model.
//
//   npm run test:payment-confirm
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-payment-confirm-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const gp = require('../src/core/groupPayment');
const gc = require('../src/core/groupCustomer');
const config = require('../src/config');
const escalation = require('../src/core/escalation');
const Bot = require('../src/bots/customerBot');
const proto = (Bot.CustomerBot || Bot).prototype;

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}

const CHAT = 'wag-120363000000000888@whapi';
const SENDER = '919000093001';
const OTHER = '919000093002';
const CUSTOMER = '919000093009';
const MIN = 60000;
const OPTIONS = [{ name: 'Chaudhary Motors', accountId: 11, phone: null, found: true }, { name: 'Raj Auto', accountId: 12, phone: null, found: true }];
const ONE = [OPTIONS[0]];
const staffNos = new Set([SENDER, OTHER]);
gc.isStaffNumber = (n) => staffNos.has(String(n));
gc.isInternal = () => true;
gc.get = () => null;
escalation.ensureWindow = async () => true;
config.adminNumbers = ['919000093005'];

function fakeBot() {
  const b = Object.create(proto);
  b.key = 'test';
  b.sent = [];
  b.filed = [];
  b.admins = [];
  let id = 0;
  b.transport = {
    sendToChat: async (c, t) => {
      b.sent.push(t);
      return 'our-' + ++id;
    },
    sendText: async (n, t) => {
      b.admins.push(t);
      return 'a-' + ++id;
    },
  };
  b.isOperator = (m) => staffNos.has(String(m.from));
  b.chequeWho = () => 'Amit Kumar';
  b.fileGroupPayment = async (m, rec, who) => b.filed.push({ rec, who });
  b.findPayerForAgent = async (words) => (/chaudhary/i.test(words) ? { options: b.nextOptions || OPTIONS } : /clear/i.test(words) ? { c: { name: 'Clear Motors', accountId: 99, found: true } } : {});
  return b;
}
const fileOf = path.join(SCRATCH, 'group-payments-held.json');
const reset = () => {
  for (const { key } of gp.allAsked()) gp.drop(key);
  gp.drop(gp.keyOf(CHAT, SENDER));
  gp.drop(gp.keyOf(CHAT, OTHER));
};
const msg = (from, body, o = {}) => ({ chatId: CHAT, whapiGroup: '120363000000000888', isGroup: true, from, body, id: 'm' + Math.random(), ...o });
const photo = (o = {}) => ({ photoId: 'P1', from: SENDER, photo: { base64: 'abc' + Math.random() }, caption: '', ocr: { kind: 'upi', amount: 2400 }, ...o });
const say = (b) => async (t) => {
  b.sent.push(t);
  return true;
};
async function askedPhoto(b, options = OPTIONS) {
  reset();
  b.nextOptions = options;
  const key = gp.keyOf(CHAT, SENDER);
  gp.hold(key, photo());
  await b.flushGroupPayment(msg(SENDER, ''), say(b), 'Chaudhary motor');
  return key;
}
const NOON = Date.parse('2026-11-05T06:30:00Z');

async function main() {
  console.log('[1] Asked: it waits');
  {
    const b = fakeBot();
    const key = await askedPhoto(b);
    check('the question goes', b.sent.length === 1 && /kis customer ka hai/.test(b.sent[0]), b.sent);
    check('the photo does not', b.filed.length === 0, b.filed);
    check('it is on disk before anything else', fs.existsSync(fileOf) && JSON.parse(fs.readFileSync(fileOf, 'utf8'))[0][1].options.length === 2);
    const h = gp.get(key);
    h.at = Date.now() - 5 * 60 * MIN;
    check('two hours on, it has not been dropped', Boolean(gp.get(key)));
    check('no timer sends it: only a words wait is armed', b._groupPayTimers === undefined || !b._groupPayTimers.size, b._groupPayTimers && b._groupPayTimers.size);
    const c = fakeBot();
    gp.drop(key);
    gp.hold(key, photo());
    await c.flushGroupPayment(msg(SENDER, ''), say(c), 'clear motors');
    check('a clear name is still asked: is it this one?', c.filed.length === 0 && /kya ye \*Clear Motors\*/.test(c.sent[0]) && gp.get(key).options.length === 1, c.sent);
    await c.groupPaymentPhoto(msg(SENDER, 'haan'));
    check('...their yes sends it, for that customer', c.filed.length === 1 && c.filed[0].who.name === 'Clear Motors', c.filed);
    const d = fakeBot();
    gp.hold(key, photo());
    await d.flushGroupPayment(msg(SENDER, ''), say(d), '');
    check('no words at all is asked: whose?', d.filed.length === 0 && /kis customer ka hai/i.test(d.sent[0]) && gp.get(key).options.length === 0, d.sent);
    await d.groupPaymentPhoto(msg(SENDER, 'clear motors'));
    check('...the name they give sends it', d.filed.length === 1 && d.filed[0].who.name === 'Clear Motors', d.filed);
    const e = fakeBot();
    gp.hold(key, photo());
    await e.flushGroupPayment(msg(SENDER, ''), say(e), 'nobody knows this name');
    check('words that fit nobody are asked: whose?', e.filed.length === 0 && /kis customer ka hai/i.test(e.sent[0]), e.sent);
    await e.groupPaymentPhoto(msg(SENDER, 'nobody knows this name either'));
    check('...a person saying so again: it goes as they wrote it', e.filed.length === 1 && e.filed[0].who === 'nobody knows this name either', e.filed);
    const f = fakeBot();
    gp.hold(key, photo());
    f.nextOptions = ONE;
    await f.flushGroupPayment(msg(SENDER, ''), say(f), 'Chaudhary motor');
    await f.groupPaymentPhoto(msg(SENDER, 'nahi'));
    check('"nahi": not sent, and asked whose', f.filed.length === 0 && Boolean(gp.get(key)) && gp.get(key).options.length === 0 && /kis customer ka hai/i.test(f.sent[1]), f.sent);
    await f.groupPaymentPhoto(msg(SENDER, 'clear motors'));
    check('...then their name sends it', f.filed.length === 1 && f.filed[0].who.name === 'Clear Motors', f.filed);
    const g = fakeBot();
    gp.hold(key, { from: SENDER, photo: null, caption: 'cash 500', ocr: { kind: 'cash', amount: 500 }, cash: true, once: 'x' });
    await g.flushGroupPayment(msg(SENDER, ''), say(g), 'clear motors');
    check("an agent's cash note with a clear name goes as before", g.filed.length === 1 && g.filed[0].who.name === 'Clear Motors', g.filed);
  }

  console.log('\n[1b] By where the photo came from');
  {
    const ai = require('../src/core/ai');
    ai.parseOrderImage = async () => Object.assign([], { docType: 'payment' });
    ai.readPaymentPhoto = async () => ({ kind: 'upi', amount: 2400 });
    const image = (from, body = '') => msg(from, body, { hasMedia: true, mediaBase64: 'img' + Math.random(), mediaMime: 'image/jpeg', mediaType: 'image' });
    const chatLog = require('../src/core/chatLog');
    chatLog.keepMedia = () => {};
    const customers = require('../src/core/customers');
    const resolve = customers.resolve;
    const get = gc.get;
    const internal = gc.isInternal;
    gc.isInternal = () => false;
    let b = fakeBot();
    gc.get = () => ({ name: 'Linked Motors', buyerId: 7, phone: CUSTOMER });
    await b.groupPaymentPhoto(image(CUSTOMER));
    check("a customer's group: straight, for that customer", b.filed.length === 1 && b.filed[0].who.name === 'Linked Motors' && !b.sent.some((t) => /kis customer|kya ye/.test(t)), b.filed);
    b = fakeBot();
    await b.groupPaymentPhoto(image(SENDER));
    check("our agent's photo in a customer's group: straight too", b.filed.length === 1 && b.filed[0].who.name === 'Linked Motors', b.filed);
    gc.get = () => null;
    customers.resolve = async () => ({ found: true, buyerId: 8, name: 'Known Number Motors' });
    b = fakeBot();
    await b.groupPaymentPhoto(image(CUSTOMER));
    check('a customer by their own number, in a group with no account: straight', b.filed.length === 1 && b.filed[0].who.name === 'Known Number Motors', b.filed);
    customers.resolve = resolve;
    gc.isInternal = () => true;
    b = fakeBot();
    reset();
    b.nextOptions = OPTIONS;
    await b.groupPaymentPhoto(image(SENDER, 'Chaudhary motor'));
    check('an agent in our own group, with a name: asked, not sent', b.filed.length === 0 && /kis customer ka hai/.test(b.sent[0]), b.sent);
    b = fakeBot();
    reset();
    const m = image(SENDER, 'clear motors');
    await b.groupPaymentPhoto(m);
    check('...with a clear name: still asked, not sent', b.filed.length === 0 && /kya ye/.test(b.sent[0]), b.sent);
    gc.get = get;
    gc.isInternal = internal;
    reset();
  }

  console.log('\n[1c] A list out, and words that fit none of it (6 Nov, live, PAY-K5KU)');
  {
    const b = fakeBot();
    reset();
    const key = gp.keyOf(CHAT, SENDER);
    gp.hold(key, { from: SENDER, photo: null, caption: 'Choudhary Motors ( Dlf ) Cash 2000 Rs Received', ocr: { kind: 'cash', amount: 2000 }, cash: true, once: 'k5ku' });
    await b.flushGroupPayment(msg(SENDER, ''), say(b), 'Chaudhary Motors ( Dlf )');
    check('two accounts by that name: asked which', b.filed.length === 0 && gp.get(key).options.length === 2 && /kis customer ka hai/.test(b.sent[0]), b.sent);
    const m1 = msg(SENDER, 'Plz send also tshirt/ Pan/ Pad/ Key Ring with this Order');
    const r1 = await b.groupPaymentPhoto(m1);
    check('their next line, about the order: nothing goes to the collection group', b.filed.length === 0 && Boolean(gp.get(key)), b.filed);
    check('...the line is left to be read as any other', r1 === false && !m1._paymentHandled, { r1, handled: m1._paymentHandled });
    check('...and the question still waits', gp.get(key).options.length === 2);
    await b.groupPaymentPhoto(msg(SENDER, '1'));
    check('their "1" sends it, for that customer', b.filed.length === 1 && b.filed[0].who.name === 'Chaudhary Motors', b.filed);
    reset();
  }

  console.log('[1st one] A choice in words: the model reads which (23 Nov, Yash Jain, Vivaan payment)');
  {
    const ai = require('../src/core/ai');
    let asked = null;
    ai._setModel(async (system, user) => {
      asked = JSON.parse(user);
      const r = String(asked.reply).toLowerCase();
      return /1st|pehla/.test(r) ? { kind: 'customer', pick: 1 } : /2nd|doosra/.test(r) ? { kind: 'customer', pick: 2 } : { kind: 'other', pick: null };
    });
    const b = fakeBot();
    const key = await askedPhoto(b);
    await b.groupPaymentPhoto(msg(SENDER, '1st one'));
    check('"1st one" sends it, for the first of the list', b.filed.length === 1 && b.filed[0].who.name === 'Chaudhary Motors', b.filed);
    check('...the model saw the list it was asked with', asked && /Raj Auto/.test(asked.botAsked), asked);
    const b2 = fakeBot();
    const key2 = await askedPhoto(b2);
    await b2.groupPaymentPhoto(msg(SENDER, 'doosra wala'));
    check('"doosra wala" sends it, for the second', b2.filed.length === 1 && b2.filed[0].who.name === 'Raj Auto', b2.filed);
    const b3 = fakeBot();
    const key3 = await askedPhoto(b3);
    await b3.groupPaymentPhoto(msg(SENDER, 'kal maal bhejna'));
    check('words about something else: nothing goes, the question waits', b3.filed.length === 0 && Boolean(gp.get(key3)), b3.filed);
    ai._setModel(null);
    void key;
    void key2;
    reset();
  }

  console.log('\n[2] Who may answer');
  const answer = async (from, body, o = {}, options = OPTIONS) => {
    const b = fakeBot();
    const key = await askedPhoto(b, options);
    gp.get(key).ourIds = ['Q1'];
    const out = await b.groupPaymentPhoto(msg(from, body, o));
    return { b, out, still: Boolean(gp.get(key)) };
  };
  {
    let r = await answer(SENDER, '1');
    check('the sender: a number', r.b.filed.length === 1 && r.b.filed[0].who.name === 'Chaudhary Motors' && !r.still, r.b.filed);
    r = await answer(OTHER, '2');
    check('another of ours: a number', r.b.filed.length === 1 && r.b.filed[0].who.name === 'Raj Auto' && !r.still, r.b.filed);
    check('...the photo is still filed as the sender\'s', r.b.filed[0] && r.b.filed[0].rec.from === SENDER, r.b.filed[0] && r.b.filed[0].rec.from);
    r = await answer(OTHER, 'Raj Auto');
    check('another of ours: the name', r.b.filed.length === 1 && r.b.filed[0].who.name === 'Raj Auto', r.b.filed);
    r = await answer(OTHER, 'yes', {}, ONE);
    check('another of ours: a plain "yes" with no swipe does nothing', r.b.filed.length === 0 && r.still, r.b.filed);
    r = await answer(OTHER, 'ok sir', {}, ONE);
    check('...nor "ok sir"', r.b.filed.length === 0 && r.still);
    r = await answer(OTHER, 'yes', { contextId: 'Q1' }, ONE);
    check('another of ours: "yes" swiped on the question counts', r.b.filed.length === 1 && r.b.filed[0].who.name === 'Chaudhary Motors' && !r.still, r.b.filed);
    // In our own group everyone counts as ours (customerBot, groupPaymentPhoto). Elsewhere, not.
    gc.isInternal = () => false;
    r = await answer(CUSTOMER, '1');
    check('someone not ours, in a group not ours: no', r.b.filed.length === 0 && r.still, r.b.filed);
    gc.isInternal = () => true;
    r = await answer(OTHER, 'Motul 5 box kal bhej dena');
    check('other talk: no', r.b.filed.length === 0 && r.still, r.b.filed);
    r = await answer(OTHER, '9');
    check('a number not on the list: no', r.b.filed.length === 0 && r.still, r.b.filed);
  }
  {
    const b = fakeBot();
    const key = await askedPhoto(b);
    gp.get(key).askedAt = Date.now() - 90 * MIN;
    await b.groupPaymentPhoto(msg(SENDER, 'Motul 5 box bhejo'));
    check('the sender much later, other talk: not taken for a name', b.filed.length === 0 && Boolean(gp.get(key)), b.filed);
    await b.groupPaymentPhoto(msg(SENDER, '1'));
    check('the sender much later, the number: it goes', b.filed.length === 1 && !gp.get(key), b.filed);
  }
  {
    const b = fakeBot();
    const k1 = await askedPhoto(b);
    const k2 = gp.keyOf(CHAT, OTHER);
    gp.hold(k2, photo({ from: OTHER, photoId: 'P2', options: OPTIONS, ourIds: ['Q2'] }));
    gp.get(k1).ourIds = ['Q1'];
    await b.groupPaymentPhoto(msg('919000093003', '1'));
    check('two waiting, someone else, no swipe: nobody guesses', b.filed.length === 0, b.filed);
    staffNos.add('919000093003');
    await b.groupPaymentPhoto(msg('919000093003', '1'));
    check('...even one of ours', b.filed.length === 0, b.filed);
    await b.groupPaymentPhoto(msg('919000093003', '2', { contextId: 'Q2' }));
    check('...a swipe says which', b.filed.length === 1 && b.filed[0].rec.from === OTHER && Boolean(gp.get(k1)) && !gp.get(k2), b.filed);
    staffNos.delete('919000093003');
  }
  {
    const r = fakeBot();
    const key = await askedPhoto(r, ONE);
    gp.get(key).ourIds = ['Q1'];
    await r.groupPaymentPhoto(msg(OTHER, '', { reaction: { emoji: '👍', messageId: 'Q1' } }));
    check("another of ours: a 👍 on the question", r.filed.length === 1 && r.filed[0].who.name === 'Chaudhary Motors', r.filed);
  }

  console.log('\n[3] Nobody answers');
  {
    const b = fakeBot();
    const key = await askedPhoto(b);
    const h = gp.get(key);
    h.askedAt = NOON;
    h.firstAskedAt = NOON;
    b.sent.length = 0;
    check('before 30 minutes: nothing', (await b.tickGroupPayments(NOON + 20 * MIN)) === 0 && !b.sent.length);
    check('after 30: asked again', (await b.tickGroupPayments(NOON + 31 * MIN)) === 1 && b.sent.length === 1 && /nahi gayi/.test(b.sent[0]) && /kis customer ka hai/.test(b.sent[0]), b.sent);
    check('...and a swipe on that counts', (gp.get(key).ourIds || []).length === 1);
    check('...once', (await b.tickGroupPayments(NOON + 100 * MIN)) === 0 && b.sent.length === 1);
    require('../src/integrations/whapi').groupName = async () => 'CARTRENDS TEST GROUP';
    check('after 3 hours: the admins are told', (await b.tickGroupPayments(NOON + 181 * MIN)) === 1 && b.admins.length === 1, b.admins);
    check("...with the group's own name, never a number", /CARTRENDS TEST GROUP/.test(b.admins[0]) && !/group \d/.test(b.admins[0]), b.admins[0]);
    check('...in plain words, with the sender and the amount', /Amit Kumar/.test(b.admins[0]) && /2,400/.test(b.admins[0]) && !/HTTP|JSON|error/i.test(b.admins[0]), b.admins[0]);
    check('...once', (await b.tickGroupPayments(NOON + 400 * MIN)) === 0 && b.admins.length === 1);
    check('never sent by itself', b.filed.length === 0 && Boolean(gp.get(key)));
    await b.groupPaymentPhoto(msg(SENDER, '1'));
    check('hours later, an answer still sends it', b.filed.length === 1, b.filed);
  }
  {
    const b = fakeBot();
    const key = await askedPhoto(b);
    gp.get(key).askedAt = Date.parse('2026-11-05T17:00:00Z');
    b.sent.length = 0;
    check('at night: no asking', (await b.tickGroupPayments(Date.parse('2026-11-05T18:00:00Z'))) === 0 && !b.sent.length);
  }

  console.log('\n[4] A restart');
  {
    const b = fakeBot();
    const key = await askedPhoto(b);
    const saved = fs.readFileSync(fileOf, 'utf8');
    const before = JSON.parse(saved)[0][1];
    gp.drop(key);
    fs.writeFileSync(fileOf, saved);
    const rows = gp.loadSaved();
    check('asked: back in memory at once', rows.length === 1 && Boolean(gp.get(key)) && gp.get(key).options.length === before.options.length);
    await b.sendSavedGroupPayments(rows);
    check('asked: not sent', b.filed.length === 0 && Boolean(gp.get(key)), b.filed);
    check('asked: still on disk', fs.existsSync(fileOf));
    await b.groupPaymentPhoto(msg(OTHER, '2'));
    check('asked: answered after the restart, it goes', b.filed.length === 1 && b.filed[0].who.name === 'Raj Auto', b.filed);
  }
  {
    const b = fakeBot();
    reset();
    const key = gp.keyOf(CHAT, SENDER);
    gp.hold(key, photo());
    const saved = fs.readFileSync(fileOf, 'utf8');
    gp.drop(key);
    fs.writeFileSync(fileOf, saved);
    const rows = gp.loadSaved();
    await b.sendSavedGroupPayments(rows);
    check('not asked yet: asked now, nothing lost, nothing sent', b.filed.length === 0 && Boolean(gp.get(key)) && gp.get(key).options !== undefined && /kis customer ka hai/i.test(b.sent[0]), b.sent);
  }
  {
    // Amit: a photo in the 30 seconds after a restart, with its question out, when the job runs.
    const b = fakeBot();
    reset();
    if (fs.existsSync(fileOf)) fs.rmSync(fileOf);
    const rows = gp.loadSaved();
    check('nothing was saved', rows.length === 0);
    const key = await askedPhoto(b);
    await b.sendSavedGroupPayments(rows);
    check('a photo that came after the restart is not taken for an old one', b.filed.length === 0 && Boolean(gp.get(key)), b.filed);
  }
  {
    const b = fakeBot();
    reset();
    const key = gp.keyOf(CHAT, SENDER);
    gp.hold(key, photo());
    const saved = fs.readFileSync(fileOf, 'utf8');
    gp.drop(key);
    fs.writeFileSync(fileOf, saved);
    const rows = gp.loadSaved();
    await b.flushGroupPayment(msg(SENDER, ''), say(b), 'Chaudhary motor');
    await b.sendSavedGroupPayments(rows);
    check('saved, then asked about before the job runs: not sent', b.filed.length === 0 && Boolean(gp.get(key)), b.filed);
  }

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
