#!/usr/bin/env node
'use strict';
// STAFF TYPES A CUSTOMER NAME: EVERY SAME OR SIMILAR NAME, WITH PHONE AND FULL ADDRESS (founder, 5 Dec). Offline: the
// customer list, the portal and the model are stand-ins.   node scripts/test-customer-similar-list.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-similar-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
process.env.DATA_DIR = scratch;
process.env.SHARED_DIR = scratch;

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 500))); if (!ok) fails++; };

(async () => {
  const map = {
    byAccount: {
      352: { id: 352, name: 'M/S Prince Motors', phone: '919811000352', addr: 'B-12, Okhla Phase 2', city: 'South Delhi', state: 'Delhi', pin: '110020' },
      4192: { id: 4192, name: 'Prince Motors', phone: '9811004192', addr: 'Shop 4, Main Road, Uttam Nagar, West Delhi 110059', pin: '110059' },
      7004: { id: 7004, name: 'PRINCE MOTOR COMPANY', phone: '9811007004', addr: 'Ghaziabad' },
      462: { id: 462, name: 'Priyanka Motors', phone: '9811000462', addr: 'Rohini', pin: '110085' },
      9: { id: 9, name: 'Sharma Traders', phone: '9811000009', addr: 'Karol Bagh' },
    },
  };
  require('../src/core/agentMap').load = () => map;
  require('../src/core/salesOrder').findCustomers = async () => ({ top: [] });
  const ai = require('../src/core/ai');
  ai.modelAvailable = () => true;
  ai._model = async () => ({ ids: [4192] }); // the model narrows to one: the other same names must stay
  const cm = require('../src/core/customerMatch');

  const r = await cm.find('Prince Motor', { phone: '919000000001' });
  const ids = r.top.map((x) => x.id);
  check('"Prince Motor": all three Prince Motor accounts listed, though the model picked one', [352, 4192, 7004].every((i) => ids.includes(i)), ids);
  check('...a different shop with a similar sound (Priyanka) is not pushed in', !ids.includes(462), ids);

  // RONAK, 7 Dec: #4192 picked 11 times for "prince motors" — the pick was taken as certain and opened alone.
  for (let i = 0; i < 11; i++) cm.remember('prince motors', 4192, '919000000002');
  for (const typed of ['Prince Motor', 'prince motors', 'm/s prince motor']) {
    const rr = await cm.find(typed, { phone: '919000000002' });
    const got = rr.top.map((x) => x.id);
    check(`remembered pick, "${typed}": all three still listed`, [352, 4192, 7004].every((i) => got.includes(i)) && !got.includes(462), got);
    check('...the remembered one first', got[0] === 4192, got);
  }
  cm.remember('sharma traders', 9, '919000000002');
  const one = await cm.find('Sharma Traders', { phone: '919000000002' });
  check('a remembered name with no look-alike still opens alone', one.top.length === 1 && one.top[0].id === 9, one.top.map((x) => x.id));

  // The list the staff member reads.
  const { tools } = require('../src/agent/tools/staffOrders');
  const find = (tools || []).find((x) => x.name === 'find_customer') || require('../src/agent/tools/staffOrders').findCustomer;
  if (!find) throw new Error('find_customer tool not exported');
  const cfg = (chatId) => ({ configurable: { chatId, phone: '919000000001', staff: true } });
  const out = JSON.parse(await find.invoke({ name: 'Prince Motor' }, cfg('919000000001@cloud')));
  const show = out.show || '';
  console.log(show.split('\n').map((l) => '      | ' + l).join('\n'));
  check('private chat: numbered list of all three', /1\. \*/.test(show) && /2\. \*/.test(show) && /3\. \*/.test(show), show);
  check('...each with the full registered phone (not masked)', /9811000352/.test(show) && /9811004192/.test(show) && /9811007004/.test(show) && !/xxxxxx/.test(show), show);
  check('...and the complete address, PIN once', /B-12, Okhla Phase 2, South Delhi, Delhi – 110020/.test(show) && (show.match(/110059/g) || []).length === 1, show);
  check('...asks for the number to pick', /Number bhejiye|Send the number/.test(show), show);

  const g = JSON.parse(await find.invoke({ name: 'Prince Motor' }, cfg('wag-120363000000000001@whapi')));
  check('in a group: no phone in full, no address (customers read there)', !/9811000352/.test(g.show || '') && !/Okhla/.test(g.show || ''), g.show);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
