'use strict';
// THE SHOP PHOTO IS NEVER A PART (1 Oct, live: Gupta Motor Parts, 919039686814).
// Offline: mock portal, no Gemini, no WhatsApp; the shop-photo reader is stubbed.
// Run with: npm run test:formphoto
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'formphoto-'));
Object.assign(process.env, {
  DATA_DIR: tmp, SHARED_DIR: tmp, CUSTOMER_BOT_NUMBER: '', CUSTOMER_TRANSPORT: 'linked', WA_CLOUD_TOKEN: '', WA_PHONE_NUMBER_ID: '',
  WEBHOOK_RELAY_URL: '', DEALER_PORTAL_BASE_URL: '', DEALER_PORTAL_TOKEN: '', DEALER_PORTAL_USERNAME: '', DEALER_PORTAL_PASSWORD: '',
  DEALER_PORTAL_ACCOUNT_ID: '', GEMINI_API_KEY: '', GST_API_KEY: '', ODOO_URL: '', VAHAN_API_KEY: '', DATABASE_URL: '', KB_DATABASE_URL: '',
});
const R = path.join(__dirname, '..', 'src') + '/';
const config = require(R + 'config');
config.creation.accountApprovers = { '919000000001': 'Test Head' };
const ai = require(R + 'core/ai');
ai.readShopPhoto = async (b64) =>
  b64.startsWith('SHOP') ? { isShop: true, hasBanner: true, bannerText: 'Gupta Motor Parts', gps: { lat: 25.891039, lng: 78.336457, address: 'Dabra' } } : { isShop: false, hasBanner: false };
const cc = require(R + 'core/customerCreate');
const CustomerBot = require(R + 'bots/customerBot');
const agent = require(R + 'agent');
const { TOOLS } = agent;

let fails = 0;
const ok = (c, name, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + name + (c ? '' : '  ' + JSON.stringify(extra || '').slice(0, 300))); if (!c) fails++; };
const t = (en, hi) => hi;
const sent = [];
const transport = { sendImage: async (to, b, mime, cap) => { sent.push({ to, image: true, cap }); return 'wamid.IMG' + sent.length; }, sendText: async (to, x) => { sent.push({ to, x }); return 'wamid.T' + sent.length; }, sendToChat: async (to, x) => { sent.push({ to, x }); return 'wamid.C' + sent.length; } };
const bot = Object.create(CustomerBot.prototype);
Object.assign(bot, { key: 'customer', transport, isOperator: () => false });
const said = [];
const reply = async (x) => { said.push(x); return true; };

const chatId = '919039686814@cloud';
const phone = '919039686814';
function openAt(key, id = chatId) {
  cc.start(id, id.replace(/@.*/, ''), t);
  const f = cc.pending(id);
  Object.assign(f.answers, { gstNo: '23BMAPM9644M1ZO', gstVerified: true, name: 'GUPTA MOTOR PARTS', address: 'DABRA', city: 'DABRA', state: 'Madhya Pradesh', pin: '475110', panNo: 'BMAPM9644M', businessType: 'wholesaler', contactPerson: 'SHIVA MODI', contactPhone: phone, email: 'a@b.com' });
  if (key !== 'email') {} else delete f.answers.email;
  f.idx = cc.FIELDS.findIndex((x) => x.key === key);
  return f;
}
const msg = (o) => ({ chatId, from: phone, body: '', ...o });

(async () => {
  // 1. The live case: the form waits for the shop photo, a shop front arrives.
  openAt('shopPhoto');
  let r = await bot.answerFormMedia(msg({ mediaType: 'image', hasMedia: true, mediaBase64: 'SHOP1', mediaMime: 'image/jpeg' }), reply, t);
  ok(r === true, 'shop photo at the photo step is answered by the form, not the agent', r);
  ok(/location hai/.test(said.at(-1)) && /date of birth/i.test(said.at(-1)), 'form read the GPS stamp and moved on to the next question', said.at(-1));
  ok(cc.pending(chatId).answers.shopPhoto && cc.pending(chatId).answers.lat === 25.891039, 'photo and location are on the form');

  // 2. The second shop front of the same burst.
  r = await bot.answerFormMedia(msg({ mediaType: 'image', mediaBase64: 'SHOP2', mediaMime: 'image/jpeg' }), reply, t);
  ok(r === true && /mil chuki/.test(said.at(-1)) && /date of birth/i.test(said.at(-1)), 'second shop photo: acknowledged, question asked again', said.at(-1));

  // 3. A part photo while the form is on an optional question goes to the agent.
  r = await bot.answerFormMedia(msg({ mediaType: 'image', mediaBase64: 'PART', mediaMime: 'image/jpeg' }), reply, t);
  ok(r === null, 'a part photo during the form still goes to the agent', r);

  // 4. Something WhatsApp could not show us.
  r = await bot.answerFormMedia(msg({ mediaType: 'unsupported', unsupported: true }), reply, t);
  ok(r === true && /nahi pahuncha/.test(said.at(-1)), 'an unsupported message re-asks the question, no escalation', said.at(-1));

  // 5. Typed text is not taken here.
  r = await bot.answerFormMedia(msg({ body: 'skip' }), reply, t);
  ok(r === null, 'typed text still goes the normal way');

  // 6. Finish the form: it is filed and the approver gets the photo.
  for (const k of ['dob', 'bankDetails', 'remarks']) await cc.answer(chatId, msg({ body: 'skip', mediaType: 'text' }), 'skip', t);
  const form = cc.pending(chatId);
  ok(form && form.answers.requestId, 'form complete with a request id', form && form.answers);
  await bot.finishNewCustomer(msg({}), form, reply, t);
  const rid = form.answers.requestId;
  ok(sent.some((s) => s.image && s.to === '919000000001' && s.cap.includes(rid)), 'approver received the shop photo with the summary', sent);
  ok(cc.parkedFor(chatId) && cc.parkedFor(chatId).requestId === rid && !cc.pending(chatId), 'request parked, form closed');
  ok(fs.readFileSync(path.join(tmp, 'approvals.jsonl'), 'utf8').includes(rid), 'dashboard log has the request');
  // KEPT FOR GOOD (founder, 13 Oct): the form's own photo, under the request's
  // id, byte for byte — what the dashboard downloads.
  const keptPhoto = require('../src/core/shopPhotos').find({ id: rid });
  ok(keptPhoto && fs.readFileSync(keptPhoto.file).equals(Buffer.from(form._photo || '', 'base64')) && form._photo, 'the shop photo is kept under the request id, exactly as taken', keptPhoto);

  // 7. A shop photo after it was filed is not a part.
  r = await bot.answerFormMedia(msg({ mediaType: 'image', mediaBase64: 'SHOP3', mediaMime: 'image/jpeg' }), reply, t);
  ok(r === true && said.at(-1).includes(rid), 'shop photo after filing: told the real request id', said.at(-1));
  r = await bot.answerFormMedia(msg({ mediaType: 'image', mediaBase64: 'PART2', mediaMime: 'image/jpeg' }), reply, t);
  ok(r === null, 'part photo after filing still goes to the agent');

  // 8. Shop photo sent EARLY (form on the email question).
  const id2 = '919111111111@cloud';
  openAt('email', id2);
  r = await bot.answerFormMedia({ chatId: id2, from: '919111111111', body: '', mediaType: 'image', mediaBase64: 'SHOP9', mediaMime: 'image/jpeg' }, reply, t);
  ok(r === true && /photo mil gayi/.test(said.at(-1)) && /email/i.test(said.at(-1)), 'early shop photo kept, email asked again', said.at(-1));
  const s8 = await cc.answer(id2, { chatId: id2, from: '919111111111', body: 'x@y.com', mediaType: 'text' }, 'x@y.com', t);
  ok(s8 && !/photo bhejiye/i.test(s8.reply || '') && !/location bhej/i.test(s8.reply || ''), 'form does not ask for the photo or location again', s8 && s8.reply);

  // 9. The account_form tool never says "no form" while one waits.
  const id3 = '919222222222@cloud';
  openAt('shopPhoto', id3);
  const accountForm = TOOLS.find((x) => x.name === 'account_form');
  const out = JSON.parse(await accountForm.invoke({ action: 'answer', answer: 'photo sent' }, { configurable: { chatId: id3, phone: '919222222222', bot, message: { chatId: id3, from: '919222222222', body: '', mediaType: 'unsupported', unsupported: true } } }));
  ok(out.inProgress === true && out.stillWaitingFor === 'shopPhoto', 'tool: not-an-answer keeps inProgress true', out);
  const st = JSON.parse(await accountForm.invoke({ action: 'status' }, { configurable: { chatId, phone, bot } }));
  ok(st.withSalesHead && st.requestId === rid, 'tool status: filed request with its real id', st);
  const again = JSON.parse(await accountForm.invoke({ action: 'start' }, { configurable: { chatId, phone, bot } }));
  ok(again.started === false && again.requestId === rid, 'tool start: no second form when one is filed', again);

  // 10. The part-photo tool refuses the shop photo.
  require(R + 'agent/incoming').holdPhoto(id3, { base64: 'SHOPX', mime: 'image/jpeg' });
  const ident = TOOLS.find((x) => x.name === 'identify_part_from_photo');
  const io = JSON.parse(await ident.invoke({}, { configurable: { chatId: id3, phone: '919222222222' } }));
  ok(io.notAPart === true, 'identify_part_from_photo refuses while the form waits for the shop photo', io);

  // 11. Invented request ids.
  const inv = agent._inventedIds;
  const toolMsg = (s) => ({ getType: () => 'tool', content: s });
  ok(inv('request approval mein hai (Request ID: ACQ-84920).', [], chatId).includes('ACQ-84920'), 'ACQ-84920 is flagged');
  ok(inv(`Aapki request ${rid} Sales Head ke paas hai.`, [], chatId).length === 0, 'the real parked id passes');
  ok(inv('Order ORD-1630 ban gaya', [toolMsg('{"orderId":"ORD-1630"}')]).length === 0, 'an id a tool returned passes');
  ok(inv('Ref no: XY12345 hai', []).includes('XY12345'), 'an id after "ref no" is flagged');
  ok(inv('11941M69P00 — MRP Rs.595, CR2032 battery bhi hai. 0401BAA10420N bhi.', []).length === 0, 'part numbers are not taken for ids');
  ok(inv('Approval ke liye bhej diya, 2 piece', []).length === 0, 'plain words are not ids');

  const cap = agent._claimsAccountPending;
  ok(cap('Aapka account pehle se hi open ho chuka hai ji, request approval mein hai.'), '"account ... approval mein hai" is a claim');
  ok(cap('Aapka account abhi create hone ki process mein hai, Sales Head ki approval ke baad add kar dunga.'), '"create hone ki process mein hai" is a claim');
  ok(!cap('Shop ki photo bhejiye — Sales Head ki approval ke baad account khul jayega.'), 'future "approval ke baad khulega" is not');
  ok(!cap('Aapka account active hai, order kar sakte hain.'), 'an open account is not a pending claim');

  // 11b. Fake handoffs and fake orders (from the 3 Oct review of the live log).
  const ho = agent._claimsHandoff;
  for (const s of [
    'Swift engine mount bracket ke liye model clear nahi hai, senior se confirm karke aapko batata hoon.',
    'Ek minute — main kisi se check karwa ke batata hoon',
    'details sales team ko bhej di hain. Wo call karke confirm kar denge',
    'Let me get this checked by our specialist — I will confirm shortly.',
    'Passing this to our team',
  ]) ok(ho(s), 'handoff claim caught: ' + s.slice(0, 40));
  for (const s of ['11941M69P00 — MRP Rs.595, abhi stock mein nahi, 7 din mein aa jayega. Kitne piece chahiye?', 'Hello Ji, boliye! Bataiye kya chahiye?', 'Shop ki photo bhejiye — board dikhna chahiye.'])
    ok(!ho(s), 'not a handoff: ' + s.slice(0, 40));
  const op = agent._claimsOrderPlaced;
  ok(op('Order place ho gaya hai ji. Yeh headlight 7 din mein aa jayegi'), 'order-placed claim caught');
  ok(op('Your order has been placed.'), 'order-placed claim caught (English)');
  ok(!op('Order place kar doon? Haan bolein to punch kar dunga.'), 'an offer to place is not a claim');

  // 11c. A staff member's own number is never a customer's phone (24 Sep:
  // MIYA JI MOTORS was opened with Shubham Maurya's number).
  config.salesTeamNumbers.push('917355374975');
  const id4 = '919333333333@cloud';
  cc.start(id4, '919333333333', t, { forSomeoneElse: true });
  const f4 = cc.pending(id4);
  f4.idx = cc.FIELDS.findIndex((x) => x.key === 'phoneFor');
  const s4 = await cc.answer(id4, { chatId: id4, from: '919333333333', body: '7355374975', mediaType: 'text' }, '7355374975', t);
  ok(s4 && /team ka number|our own team/i.test(s4.reply || '') && !cc.pending(id4).answers.phone, 'a staff number is refused as the customer phone', s4 && s4.reply);
  cc.cancel(id4);

  // 12. A stopped reply becomes a lesson in the instructions.
  const lessons = require(R + 'agent/lessons');
  ok(lessons.note() === '', 'no lessons before any mistake');
  lessons.record('invented_id', chatId, 'Request ID: ACQ-84920, call 9039686814', 'ACQ-84920 does not exist');
  const n = lessons.note();
  ok(/MISTAKES YOU MADE RECENTLY/.test(n) && /ACQ-84920/.test(n) && /Never make one up/.test(n), 'the lesson says what was wrong and the rule', n);
  ok(!/9039686814/.test(n), 'phone numbers are not kept in a lesson', n);
  lessons.record('not_a_kind', chatId, 'x');
  ok(!/not_a_kind/.test(lessons.note()), 'unknown kinds are ignored');

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
