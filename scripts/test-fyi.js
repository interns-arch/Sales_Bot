#!/usr/bin/env node
'use strict';
// COPIES FOR ANIK SIR, FOR INFORMATION ONLY, OFFLINE (founder, 5 Nov).
//   node scripts/test-fyi.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-fyi-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '', FYI_NUMBERS: '919873261929', ESCALATION_NUMBER: '919999492550', LOSS_APPROVER_NUMBERS: '919999492550:Prateek Sir', ACCOUNTANT_NUMBERS: '919971194578:Anurag' });
require('dotenv').config = () => ({});

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 500) : ''));
  }
};

(async () => {
  const fyi = require('../src/core/fyi');
  const escalation = require('../src/core/escalation');
  const ANIK = '919873261929';
  const sends = [];
  const sender = {
    sendText: async (to, text) => (sends.push({ how: 'text', to, text }), 'id'),
    sendImage: async (to, buf, mime, caption) => (sends.push({ how: 'image', to, text: caption }), 'id'),
    sendAudio: async (to) => (sends.push({ how: 'audio', to }), 'id'),
    sendTemplate: async (to, name, lang, parts) => (sends.push({ how: 'template', to, name, params: parts[0].parameters.map((p) => p.text) }), 'id'),
  };
  const PHOTO = { base64: Buffer.from('x').toString('base64'), mime: 'image/jpeg' };

  // ---- the window closed: the only way a message reaches them
  await fyi.copy(sender, 'Loss billing', '🔻 *ORD-1*\n\nKlik Autotech\n   line one', { photo: PHOTO });
  check('outside 24 hours the words go inside the template, once', sends.length === 1 && sends[0].how === 'template' && sends[0].to === ANIK, sends);
  check('...on one line, as WhatsApp requires', !/\n|\s{2,}/.test(sends[0].params[1]) && /ORD-1/.test(sends[0].params[1]) && /Klik/.test(sends[0].params[1]), sends[0].params);
  sends.length = 0;
  await fyi.copy(sender, 'Enquiry', 'x'.repeat(5000));
  check('...and a long one is cut to fit', sends[0].params[1].length <= 900, sends[0].params[1].length);

  // ---- the window open
  escalation.noteInbound(ANIK);
  sends.length = 0;
  await fyi.copy(sender, 'Enquiry', 'Question about a part');
  check('inside 24 hours it goes as a message, marked as needing no reply', sends.length === 1 && sends[0].how === 'text' && /For your information — Enquiry/.test(sends[0].text) && /No reply needed/.test(sends[0].text), sends);
  sends.length = 0;
  await fyi.copy(sender, 'Payment', 'PAY-1 Rs.500', { photo: PHOTO });
  check('...with its photo', sends.length === 1 && sends[0].how === 'image' && /PAY-1/.test(sends[0].text), sends);
  sends.length = 0;
  await fyi.copy(sender, 'Enquiry', 'voice', { audio: PHOTO });
  check('...and its voice note', sends.map((x) => x.how).join() === 'text,audio', sends);
  sends.length = 0;
  check('someone already sent the real message gets no copy', (await fyi.copy(sender, 'Enquiry', 'hi', { except: [ANIK] })) === 0 && !sends.length);

  // ---- it can never get in the way
  const broken = { sendText: async () => { throw new Error('down'); }, sendTemplate: async () => { throw new Error('down'); } };
  check('a copy that fails does not stop what it copies', (await fyi.copy(broken, 'Enquiry', 'hi')) === 0);
  check('...nor does having no sender', (await fyi.copy(null, 'Enquiry', 'hi')) === 0);

  // ---- only notification
  const replied = await escalation.handleReply({ from: ANIK, chatId: ANIK + '@cloud', body: '16510M65L10', isGroup: false }).catch(() => 'threw');
  check("Anik Sir's reply answers no enquiry", replied === false, replied);
  check('...approves no loss billing', !require('../src/core/lossBilling').isApprover(ANIK));
  check('...and no payment', !require('../src/core/payments').isAccountant(ANIK));
  check('...and no credit note', !require('../src/core/creditNotes').isApprover(ANIK));

  // ---- credit-control blocks
  const portal = require('../src/integrations/dealerPortal');
  portal.creditControl = async () => ({ allowed: false, block_reasons: ['CREDIT_LIMIT'], credit_limit: 100000, available_credit_after_pdc: 500 });
  sends.length = 0;
  await fyi.creditBlocked(sender, { orderId: 'ORD-9', customerName: 'Test Motors', buyerId: 1, orderValue: 9000 });
  check('a blocked order says the order, the customer and why, in plain words', /ORD-9/.test(sends[0].text) && /Test Motors/.test(sends[0].text) && /credit limit/i.test(sends[0].text) && !/CREDIT_LIMIT/.test(sends[0].text), sends);
  await fyi.creditBlocked(sender, { orderId: 'ORD-9', customerName: 'Test Motors', buyerId: 1 });
  check('...once, however many times it is tried', sends.length === 1, sends.length);
  portal.creditControl = async () => { throw new Error('portal down'); };
  sends.length = 0;
  await fyi.creditBlocked(sender, { orderId: 'ORD-10', customerName: 'Test Motors', buyerId: 1 });
  check('...and a portal that cannot be asked still tells them, with no error text', sends.length === 1 && !/portal down/.test(sends[0].text), sends);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
