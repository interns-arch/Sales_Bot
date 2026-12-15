#!/usr/bin/env node
'use strict';
// THE GROUP CART (founder, 4 Nov): held on a due with the cart shown, a new draft once settled, nudges
// until a yes or a no, and parts listed in stock, then partial, then not. A fake transport, a mock
// portal and made-up numbers. No database, WhatsApp or model.
//
//   npm run test:cart-nudge
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-cart-nudge-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
// The 4 Nov reminder schedule (5 min, 30 min, 3 h, 12 h, 7 days); the 7 Dec default is tested in test-cart-nudge.
process.env.CART_NUDGE_STEPS_MIN = '5,30,180,720';
process.env.CART_NUDGE_MAX_DAYS = '7';
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'DEALER_PORTAL_TOKEN', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'ODOO_URL', 'WHAPI_TOKEN', 'WHAPI_URL']) process.env[k] = '';
process.env.CUSTOMER_TRANSPORT = 'linked';
process.env.ENABLE_EXTRA_BOTS = 'false';

const store = require('../src/store');
const nudge = require('../src/core/cartNudge');
const partCard = require('../src/core/partCard');
const offered = require('../src/core/offeredParts');
const availability = require('../src/core/availability');
const takeover = require('../src/core/takeover');
const cartDraft = require('../src/core/cartDraft');
const CustomerBot = require('../src/bots/customerBot');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const G = 'wag-120363000000000977@whapi';
const MIN = 60000;
const line = (partNo, qty, available, x = {}) => ({ partNo, item: partNo, qty, available, rate: 100, mrp: 120, source: available > 0 ? 'portal' : 'unavailable', name: partNo + ' name', ...x });
// 10 am in India, on a fixed day.
const DAY = Date.parse('2026-11-04T04:30:00Z');
const t = (en, hi) => hi;
let sends;
const bot = { transport: { sendToChat: async (to, text) => (sends.push({ to, text }), 'id') }, recordOutgoing: () => {} };
const cart = (id = 'ORD-N1', lines = [line('A1', 2, 5)]) => {
  const o = { id, chatId: G, status: 'draft', lines, createdAt: new Date().toISOString(), portalCustomer: { name: 'Sample', buyerId: 1 } };
  store.orders().push(o);
  return o;
};

async function main() {
  takeover.active = () => false;
  // The reminder checks MRP and stock again first (test-nudge-fresh); here the portal says nothing, so the timing
  // is what is tested, with the figures saved in the cart.
  availability.resolve = async (lines) => lines.map(() => null);

  console.log('\n[1] Nudges: 5 minutes, 30 minutes, 3 hours, 12 hours');
  {
    sends = [];
    const o = cart();
    nudge.arm(G, o.id, 'cart', DAY);
    await nudge.tick(bot, DAY + 4 * MIN);
    check('not before 5 minutes', sends.length === 0, sends);
    await nudge.tick(bot, DAY + 5 * MIN);
    check('at 5 minutes', sends.length === 1 && sends[0].to === G, sends);
    check('...showing what is held, and asking', /rok rakha hai/.test(sends[0].text) && /A1/.test(sends[0].text) && /Order punch kar dun\? \(haan \/ nahi\)/.test(sends[0].text), sends[0].text);
    await nudge.tick(bot, DAY + 6 * MIN);
    check('once, not every minute', sends.length === 1, sends.length);
    await nudge.tick(bot, DAY + 30 * MIN);
    check('at 30 minutes', sends.length === 2, sends.length);
    await nudge.tick(bot, DAY + 180 * MIN);
    check('at 3 hours', sends.length === 3, sends.length);
    await nudge.tick(bot, DAY + 719 * MIN);
    check('not yet at 11 hours 59', sends.length === 3, sends.length);
    await nudge.tick(bot, DAY + 720 * MIN);
    check('at 12 hours (10 pm is past the hours: waits)', sends.length === 3, sends.length);
    await nudge.tick(bot, DAY + 24 * 60 * MIN);
    // The next day is the 9 am run's: the greeting and "Kal aapne … enquiry kiya tha" (founder, 7 Nov; core/morningFollowup).
    check('...the next day is left to the morning greeting', sends.length === 3 && Boolean(nudge.get(G)), sends.length);
    await nudge.tick(bot, DAY + 25 * 60 * MIN);
    check('...and not nudged on that day either', sends.length === 3, sends.length);
    await nudge.tick(bot, DAY + 8 * 24 * 60 * MIN);
    check('stops after 7 days, and the cart is untouched', nudge.get(G) === null && o.status === 'draft', nudge.get(G));
    nudge.drop(G);
  }

  console.log('\n[2] Someone still talking');
  {
    sends = [];
    const o = cart('ORD-N2');
    nudge.arm(G, o.id, 'cart', DAY);
    await nudge.tick(bot, DAY + 5 * MIN);
    nudge.touch(G, '16510M68K20 chahiye', DAY + 6 * MIN);
    await nudge.tick(bot, DAY + 10 * MIN);
    check('they asked for another part: the count starts again', sends.length === 1, sends.length);
    await nudge.tick(bot, DAY + 11 * MIN);
    check('...5 minutes from their message', sends.length === 2, sends.length);
    nudge.touch(G, 'nahi', DAY + 12 * MIN);
    check('"nahi" ends it', nudge.get(G) === null);
    nudge.arm(G, o.id, 'cart', DAY);
    nudge.touch(G, 'no thanks', DAY + MIN);
    check('"no" ends it too', nudge.get(G) === null);
    nudge.arm(G, o.id, 'cart', DAY);
    o.status = 'confirmed';
    sends = [];
    await nudge.tick(bot, DAY + 5 * MIN);
    check('punched: nothing, and it is over', sends.length === 0 && nudge.get(G) === null, sends);
    for (const s of ['cancelled', 'expired', 'awaitingPayment']) {
      o.status = s;
      nudge.arm(G, o.id, 'cart', DAY);
      await nudge.tick(bot, DAY + 5 * MIN);
      check(`${s}: nothing, and it is over`, sends.length === 0 && nudge.get(G) === null, s);
    }
    const none = cart('ORD-N3', [line('Z1', 2, 0)]);
    nudge.arm(G, none.id, 'cart', DAY);
    await nudge.tick(bot, DAY + 5 * MIN);
    check('nothing in stock in the cart: nothing to punch, no nudge', sends.length === 0 && nudge.get(G) === null);
    nudge.arm(G, 'ORD-GONE', 'cart', DAY);
    await nudge.tick(bot, DAY + 5 * MIN);
    check('a cart that is gone: over', nudge.get(G) === null);
  }

  console.log('\n[3] When not to');
  {
    sends = [];
    const o = cart('ORD-N4');
    nudge.arm(G, o.id, 'cart', DAY);
    takeover.active = () => true;
    await nudge.tick(bot, DAY + 5 * MIN);
    check('a person has taken the group over: silent, and still waiting', sends.length === 0 && nudge.get(G) !== null, nudge.get(G));
    takeover.active = () => false;
    await nudge.tick(bot, DAY + 6 * MIN);
    check('...handed back: it goes on', sends.length === 1, sends.length);
    nudge.drop(G);
    nudge.arm(G, o.id, 'cart', DAY + 12 * 60 * MIN);
    await nudge.tick(bot, DAY + 12 * 60 * MIN + 5 * MIN);
    check('due at 10 pm: not at night', sends.length === 1, sends.length);
    nudge.drop(G);
    nudge.arm('919000095001@cloud', o.id, 'cart', DAY);
    check('a 1:1 chat is not nudged', nudge.get('919000095001@cloud') === null);
    process.env.CART_NUDGES = 'false';
    nudge.arm(G, o.id, 'cart', DAY);
    check('it can be switched off', nudge.get(G) === null);
    delete process.env.CART_NUDGES;
    nudge.arm(G, o.id, 'draft', DAY);
    sends = [];
    await nudge.tick(bot, DAY + 5 * MIN);
    check('after a Draft SO, it asks about the draft', /Draft SO/.test(sends[0].text) && /haan \/ nahi/.test(sends[0].text), sends);
    check('no backend words, no cost', !/portal|error|http|json|null|undefined|cost/i.test(sends[0].text), sends[0].text);
    nudge.drop(G);
    let threw = false;
    nudge.arm(G, o.id, 'cart', DAY);
    await nudge.tick({ transport: { sendToChat: async () => { throw new Error('refused'); } } }, DAY + 5 * MIN).catch(() => { threw = true; });
    check('a refused send throws nothing back', !threw);
    nudge.drop(G);
  }

  console.log('\n[4] Several parts: in stock, then partial, then not');
  {
    const lines = [line('N1', 2, 0), line('P1', 5, 2), line('S1', 1, 3), line('S2', 2, 2), line('N2', 1, 0)];
    let s = partCard.sections(lines, t, { unpriced: '—' });
    const at = (x) => s.indexOf(x);
    check('the three headings, in that order', at('Stock mein hai') >= 0 && at('Stock mein hai') < at('Thoda stock') && at('Thoda stock') < at('Stock mein nahi'), s);
    check('each part under its own', at('S1') < at('Thoda stock') && at('S2') < at('Thoda stock') && at('P1') > at('Thoda stock') && at('P1') < at('Stock mein nahi') && at('N1') > at('Stock mein nahi') && at('N2') > at('Stock mein nahi'), s);
    const many = [...lines, line('S3', 1, 1), line('S4', 1, 1)];
    s = partCard.sections(many, t, { unpriced: '—' });
    check('more than 5: a line each, numbered through', /\*1\. S1\*/.test(s) && /\*7\. N2\*/.test(s) && at('Stock mein hai') >= 0, s);
    s = partCard.sections([line('S1', 1, 3), line('S2', 1, 3)], t);
    check('all one kind: no headings, as before', !/Stock mein hai\*|Thoda stock/.test(s) && /S1/.test(s), s);
    check('one part: as before', partCard.sections([line('S1', 1, 3)], t) === partCard.render([line('S1', 1, 3)], t));
    const g = availability.groupedList([line('S1', 1, 3), line('P1', 5, 2, { partial: true }), line('N1', 2, 0)], 'c1@cloud').text;
    check('the long list too', g.indexOf('S1') < g.indexOf('P1') && g.indexOf('P1') < g.indexOf('N1') && /Partially available|Thoda stock/.test(g), g);
    const held = offered.text([line('S1', 1, 3)], t, { withLater: false });
    check('the cart says "rok rakha hai"', /Aapke order mein ye item rok rakha hai/.test(held) && /Order punch kar dun/.test(held), held);
  }

  console.log('\n[5] A due: the cart shown, a new draft once it is settled');
  {
    store.orders().length = 0;
    const cb = new CustomerBot();
    const out = [];
    cb.transport = { sendToChat: async (to, text) => (out.push({ to, text }), 'id'), sendDocument: async (to, b, file, m, caption) => (out.push({ to, file, caption }), 'id') };
    const own = cart('ORD-H1', [line('A1', 2, 5), line('N1', 1, 0)]);
    own.status = 'awaitingPayment';
    await cb.tellHeldCart(own, G);
    check('held: they see what is held, and what comes next', /rok rakha hai/.test(out[0].text) && /A1/.test(out[0].text) && !/N1/.test(out[0].text) && /settle/.test(out[0].text) && /Draft SO/.test(out[0].text), out);
    check('...and no amount or reason beyond that', !/portal|credit|limit/i.test(out[0].text), out[0].text);
    out.length = 0;
    const agents = cart('ORD-H2');
    agents.requestedBy = 'Agent';
    await cb.tellHeldCart(agents, G);
    check("our agent's order: not shown like this", out.length === 0, out);
    agents.status = 'cancelled';

    availability.resolve = async (lines) => lines.map((l) => ({ ...line(l.item, l.qty, 9), rate: 88 }));
    own.status = 'awaitingPayment';
    const went = await cb.afterSettled(own);
    check('settled: nothing is punched', own.status === 'draft' && !own.soNumber && went.redraft === true, { s: own.status, went });
    check('...a new Draft SO goes to the group, with the question', out.some((x) => x.to === G && /Draft SO/.test(x.file || '') && /haan|Sahi hai/i.test(x.caption || '')), out);
    check("...with today's stock and rate", own.lines[0].available === 9 && own.lines[0].rate === 88 && own.lines[0].qty === 2, own.lines[0]);
    check('...their earlier yes does not count', !cartDraft.agreed(own));
    check('...and it now waits for their reply, with nudges', (nudge.get(G) || {}).orderId === own.id && nudge.get(G).kind === 'draft', nudge.get(G));
    check('...what they are told', /Draft SO upar/.test(went.hi) && !/punch ho gaya|place ho gaya/i.test(went.hi), went);
    nudge.drop(G);

    out.length = 0;
    const old = cart('ORD-H3', [line('B1', 1, 5)]);
    old.status = 'awaitingPayment';
    const newer = cart('ORD-H4', [line('C1', 1, 5)]);
    const realFind = require('../src/core/orders').findDraft;
    require('../src/core/orders').findDraft = () => newer;
    await cb.afterSettled(old);
    require('../src/core/orders').findDraft = realFind;
    check('a newer cart in the chat: one cart with both, one draft', old.status === 'cancelled' && old.mergedInto === newer.id && newer.lines.map((l) => l.partNo).join() === 'C1,B1' && out.filter((x) => x.file).length === 1, { old: old.status, lines: newer.lines.map((l) => l.partNo) });
    nudge.drop(G);

    out.length = 0;
    availability.resolve = async (lines) => lines.map((l) => line(l.item, l.qty, 0));
    const gone = cart('ORD-H5', [line('D1', 1, 5)]);
    gone.status = 'awaitingPayment';
    const realOffer = cartDraft.offerAdvance;
    cartDraft.offerAdvance = async () => true;
    const w2 = await cb.afterSettled(gone);
    cartDraft.offerAdvance = realOffer;
    check('all gone out of stock: no empty draft, and they are told', w2.notPlaced === true && !out.some((x) => x.file) && /stock mein nahi/.test(w2.hi), w2);

    const release = cb.releaseHeldOrder;
    let released = 0;
    cb.releaseHeldOrder = async () => (released++, { en: 'x', hi: 'x' });
    const ag = cart('ORD-H6');
    ag.requestedBy = 'Agent';
    ag.status = 'awaitingPayment';
    await cb.afterSettled(ag);
    check("our agent's order: goes on as before", released === 1, released);
    cb.releaseHeldOrder = release;

    const now = Date.now();
    const age = (d) => ({ id: 'x', chatId: G, heldAt: now - d * 86400000 });
    check('a customer cart under 7 days is not stale', !cb.isStaleHeld(age(3), now));
    check('...over 7 days, its agent is asked', cb.isStaleHeld(age(8), now));
    check("our agent's order: still a day", cb.isStaleHeld({ ...age(2), requestedBy: 'A' }, now));
  }

  console.log('\n[7 Dec] As a salesperson follows up: 2 hours, then 8 hours on; never while the customer waits on us');
  {
    const was = { steps: process.env.CART_NUDGE_STEPS_MIN, days: process.env.CART_NUDGE_MAX_DAYS };
    delete process.env.CART_NUDGE_STEPS_MIN;
    delete process.env.CART_NUDGE_MAX_DAYS;
    takeover.active = () => false;
    availability.resolve = async (lines) => lines.map(() => null);
    sends = [];
    const o = cart('ORD-H7A');
    nudge.arm(G, o.id, 'cart', DAY);
    await nudge.tick(bot, DAY + 5 * MIN);
    await nudge.tick(bot, DAY + 30 * MIN);
    await nudge.tick(bot, DAY + 119 * MIN);
    check('nothing at 5 minutes, 30 minutes, or just before 2 hours', sends.length === 0, sends.length);
    await nudge.tick(bot, DAY + 120 * MIN);
    check('one reminder at 2 hours', sends.length === 1 && /rok rakha hai/.test(sends[0].text), sends);
    await nudge.tick(bot, DAY + 180 * MIN);
    check('...not again at 3 hours', sends.length === 1, sends.length);
    await nudge.tick(bot, DAY + 600 * MIN);
    check('...one more 8 hours on (8 pm)', sends.length === 2, sends.length);
    check('stops after 3 days by default', nudge.MAX_DAYS() === 3);
    nudge.drop(G);

    sends = [];
    const o2 = cart('ORD-H7B');
    nudge.arm(G, o2.id, 'cart', DAY);
    nudge.touch(G, 'Rate galat hai, billing price 56999 hai', DAY + 10 * MIN, { customer: true });
    check('the customer wrote after our cart: we owe them an answer', nudge.owed(nudge.get(G)) === true, nudge.get(G));
    await nudge.tick(bot, DAY + 200 * MIN);
    check('...so no reminder while it waits (Technic, "Rate galat hai")', sends.length === 0, sends.length);
    nudge.spoke(G, DAY + 201 * MIN);
    check('we answered: owed no more', nudge.owed(nudge.get(G)) === false);
    await nudge.tick(bot, DAY + 202 * MIN);
    check('...and the reminder goes again', sends.length === 1, sends.length);
    nudge.drop(G);

    sends = [];
    const o3 = cart('ORD-H7C');
    nudge.arm(G, o3.id, 'cart', DAY);
    nudge.touch(G, 'ok sir', DAY + MIN);
    check('our staff writing does not make it owed (their quiet is teamActive)', nudge.owed(nudge.get(G)) === false);
    await nudge.tick(bot, DAY + 121 * MIN);
    check('...the reminder goes at 2 hours from their message', sends.length === 1, sends.length);
    nudge.drop(G);
    process.env.CART_NUDGE_STEPS_MIN = was.steps;
    process.env.CART_NUDGE_MAX_DAYS = was.days;
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
