'use strict';
// A SALES AGENT'S SHOP VISIT FROM THE DEALER PORTAL (21 Dec): check-in kept, check-out read, one message to the
// customer's group. The model is a stand-in; nothing real is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-visit-'));
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const vn = require('../src/core/visitNotice');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

// What the stand-in model says for each note.
const answers = {
  'Pament Monday ko': { kinds: ['payment_later'], when: 'Monday' },
  'No order\nStocks available': { kinds: ['no_order'] },
  'Owner not available': { kinds: ['owner_absent'] },
  'Order give on group': { kinds: ['order_coming'] },
  'Cash\nYes order': { kinds: ['payment_given', 'order_given'] },
  'This coustomer cancel order,Due to delay supply.': { kinds: ['problem'] },
  'Payment': { kinds: ['unclear'] },
};
let calls = 0;
const ai = { modelAvailable: () => true, _stubbed: () => true, _model: async (sys, user) => { calls++; return answers[JSON.parse(user).visitNotes] || { kinds: ['unclear'] }; } };
const GROUP = 'wag-120363400000000001@whapi';
const groupCustomer = { groupFor: (id) => (Number(id) === 8812 ? GROUP : null) };
const customers = { resolve: async (p) => (String(p).endsWith('7611091413') ? { found: true, buyerId: 8812 } : { found: false }) };
const sent = [];
const bot = { transport: { sendToChat: async (chat, text) => { sent.push({ chat, text }); return 'msg-' + sent.length; } }, recordOutgoing: () => {} };
const NOW = Date.parse('2026-12-16T12:45:00+05:30');
const whapi = { groupOf: (c) => (String(c).startsWith('wag-') ? String(c).slice(4).split('@')[0] : null), postToGroup: async (text, { group }) => { sent.push({ chat: 'wag-' + group + '@whapi', text, direct: true }); return 'w-' + sent.length; } };
const deps = { ai, groupCustomer, customers, whapi, now: NOW };
const ev = (o) => { const c = vn.check({ event: 'check_out', check_in_at: '2026-12-16T12:17:00', check_out_at: '2026-12-16T12:40:00', customer_mobile: '7611091413', customer_name: 'Dev Enterprises', agent_name: 'Jaibir Sales', ...o }); if (c.error) throw new Error(c.error); return c.ev; };

(async () => {
  // ---- the body ----
  check('event must be check_in or check_out', /event/.test(vn.check({ event: 'visit', buyer_id: 1 }).error || ''));
  check('a customer is needed', /buyer_id|customer_mobile/.test(vn.check({ event: 'check_out', check_out_at: '2026-12-16T12:40:00' }).error || ''));
  check('a check-out needs its time', /check_out_at/.test(vn.check({ event: 'check_out', buyer_id: 8812 }).error || ''));
  check('"1. Payment" lists are read as words', vn.wordsOf(['1. Pament Monday ko', '2) No order']) === 'Pament Monday ko\nNo order');
  check('the time is India time', vn.check({ event: 'check_in', buyer_id: 1, check_in_at: '2026-12-16T12:17:00' }).ev.checkInAt === Date.parse('2026-12-16T06:47:00Z'));

  // ---- check-in: kept, nothing sent ----
  let r = await vn.onEvent(bot, vn.check({ event: 'check_in', visit_id: 'V1', customer_mobile: '7611091413', check_in_at: '2026-12-16T12:17:00' }).ev, deps);
  check('check-in: nothing sent', !r.sent && sent.length === 0);

  // ---- check-out: the right message ----
  r = await vn.onEvent(bot, ev({ visit_id: 'V1', communication: ['1. Pament Monday ko'] }), deps);
  check('payment later: sent to the customer group found by mobile', r.sent && sent[0].chat === GROUP, r);
  check('...says the day and asks for the photo here', /\*Monday\*/.test(sent[0].text) && /photo yahin group mein/.test(sent[0].text), sent[0].text);
  check('...no staff name, no amount', !/Jaibir/i.test(sent[0].text) && !/₹|Rs\.?\s*\d/.test(sent[0].text));
  r = await vn.onEvent(bot, ev({ visit_id: 'V1', communication: ['1. Pament Monday ko'] }), deps);
  check('the same visit again: not sent twice', !r.sent && sent.length === 1, r);

  r = await vn.onEvent(bot, ev({ visit_id: 'V2', buyer_id: 8812, communication: 'No order\nStocks available' }), deps);
  check('no order: the founder\'s first wording, agent and check-in time', r.sent && sent[1].text === 'Jaibir Ji Visited you today at 12:17 PM, we did not receive any Order. Please share us your Order, we shall be happy to Service you.', sent[1] && sent[1].text);
  check('...posted straight to the group, so the name is not turned into a department', sent[1].direct === true);
  r = await vn.onEvent(bot, ev({ visit_id: 'V3', communication: 'Owner not available' }), deps);
  check('owner not there: "mulaqat nahi ho payi"', r.sent && /mulaqat nahi ho payi/.test(sent[2].text), sent[2] && sent[2].text);
  r = await vn.onEvent(bot, ev({ visit_id: 'V4', communication: 'Order give on group' }), deps);
  check('order coming: asks for the list here', r.sent && /Order ki list/.test(sent[3].text));
  r = await vn.onEvent(bot, ev({ visit_id: 'V5', communication: ['Cash', 'Yes order'] }), deps);
  check('paid and ordered: both said', r.sent && /payment mil gaya/.test(sent[4].text) && /order note ho gaya/.test(sent[4].text), sent[4] && sent[4].text);

  // The next no-order visit to the same group: the other wording.
  r = await vn.onEvent(bot, ev({ visit_id: 'V2b', check_in_at: '2026-12-16T11:05:00', communication: 'No ordar' }), { ...deps, ai: { ...ai, _model: async () => ({ kinds: ['no_order'] }) } });
  check('next no-order visit: the second wording', r.sent && /^Jaibir Ji Visited you today at 11:05 AM, we understand you did not have any Order at that time\. Bataiyega, kuch order ho toh, aapko Material dekar khushi milegi humein\.$/.test(sent[sent.length - 1].text), sent[sent.length - 1].text);
  r = await vn.onEvent(bot, ev({ visit_id: 'V2c', agent_name: '', communication: 'No ordar' }), { ...deps, ai: { ...ai, _model: async () => ({ kinds: ['no_order'] }) } });
  check('no agent name: the general no-order message', r.sent && /part number ya photo yahin/.test(sent[sent.length - 1].text) && !sent[sent.length - 1].direct, sent[sent.length - 1]);

  // ---- nothing to the customer ----
  const n = sent.length;
  r = await vn.onEvent(bot, ev({ visit_id: 'V6', communication: 'This coustomer cancel order,Due to delay supply.' }), deps);
  check('a complaint: nothing to the customer', !r.sent && sent.length === n, r);
  r = await vn.onEvent(bot, ev({ visit_id: 'V7', communication: '1. Payment' }), deps);
  check('a bare "Payment": unclear, nothing sent', !r.sent && sent.length === n, r);
  r = await vn.onEvent(bot, ev({ visit_id: 'V8', communication: 'No order', auto_closed: true }), deps);
  check('closed by itself at 11 pm: nothing sent', !r.sent && sent.length === n);
  r = await vn.onEvent(bot, ev({ visit_id: 'V9', customer_mobile: '9000000000', communication: 'No order' }), deps);
  check('no account / no group: nothing sent', !r.sent && /no account|no WhatsApp group/.test(r.why), r);
  r = await vn.onEvent(bot, ev({ visit_id: 'V10', check_out_at: '2026-12-16T21:50:00', communication: 'No order\nStocks available' }), { ...deps, now: Date.parse('2026-12-16T22:10:00+05:30') });
  check('after 9 pm: nothing sent', !r.sent && /outside/.test(r.why), r);
  r = await vn.onEvent(bot, ev({ visit_id: 'V11', communication: 'No order\nStocks available' }), { ...deps, now: Date.parse('2026-12-16T20:00:00+05:30') });
  check('a check-out 7 hours old: nothing sent', !r.sent && /too old/.test(r.why), r);
  process.env.VISIT_MESSAGES = 'dry';
  r = await vn.onEvent(bot, ev({ visit_id: 'V12', communication: 'Owner not available' }), deps);
  check('VISIT_MESSAGES=dry: worked out, not sent', !r.sent && /DRY/.test(r.why) && sent.length === n, r);
  process.env.VISIT_MESSAGES = 'off';
  r = await vn.onEvent(bot, ev({ visit_id: 'V13', communication: 'Owner not available' }), deps);
  check('VISIT_MESSAGES=off: not sent, the model not asked', !r.sent && /off/.test(r.why));
  delete process.env.VISIT_MESSAGES;

  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
