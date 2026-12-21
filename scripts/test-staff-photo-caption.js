'use strict';
// A staff parts photo WITH WORDS is read like any staff message (founder, 17 Dec: "check orix group why bot reply on agent
// alam"; live, Orix 🤝 Cartrends: Alam's parts page with "Front Skid plate plz verify" — for the customer — got stock for
// 10 part numbers). Without words it is searched as before. Made-up numbers; nothing is sent; the model is a stand-in.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-staff-photo-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const STAFF = '919000017001';
config.salesTeamNumbers = [STAFF];
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const customer = new CustomerBot();
  await customer.start();
  const gc = require('../src/core/groupCustomer');
  const ai = require('../src/core/ai');
  const G = '120363000000170100';
  const CHAT = `wag-${G}@whapi`;
  gc.set(CHAT, { found: true, buyerId: 17010, name: 'Sample Corp', phone: '919000017010' }, null, '919000017010');
  const asked = [];
  ai._setModel(async (sys, user) => {
    if (/forBot/.test(sys)) {
      const said = JSON.parse(user).staffMessage;
      asked.push(said);
      return { forBot: /stock check/i.test(said) };
    }
    return null;
  });
  const searched = [];
  customer.groupPaymentPhoto = async (m) => ((m._photoLines = [{ item: '5JN807109A', qty: 1 }]), 'part');
  const real = customer.answerPhotoLines;
  const msg = (id, body) => ({ from: STAFF, chatId: CHAT, chatName: 'Sample 🤝 Cartrends', isGroup: true, whapiGroup: G, profileName: 'Alam', id, contextId: null, body, buttonId: null, hasMedia: true, mediaType: 'image', mediaBase64: 'x', mediaMime: 'image/jpeg' });
  const conv = require('../src/core/conversation');
  const ours = () => conv.turns(CHAT).filter((x) => x.role === 'us').length;

  console.log('\n[1] "Front Skid plate plz verify" — for the customer');
  const before = ours();
  await customer.handleMessage(msg('p1', 'Front Skid plate\nplz verify'));
  check('the words are put to the "is it for the bot?" check, told it came with a parts photo', asked.length === 1 && /photo/.test(asked[0]) && /plz verify/.test(asked[0]), JSON.stringify(asked));
  check('...not for the bot: no reply', ours() === before, ours());

  console.log('\n[2] "iska stock check karo" — for the bot');
  asked.length = 0;
  await customer.handleMessage(msg('p2', 'iska stock check karo'));
  check('put to the same check and found for the bot', asked.length === 1, JSON.stringify(asked));
  check('...so it is answered', ours() > before, ours());

  console.log('\n[3] a photo with no words');
  asked.length = 0;
  const b3 = ours();
  await customer.handleMessage(msg('p3', ''));
  check('no words: not put to the check, searched as before', asked.length === 0, JSON.stringify(asked));
  check('...and answered', ours() > b3, ours());

  ai._setModel(null);
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
