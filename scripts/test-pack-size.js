#!/usr/bin/env node
'use strict';
// THE PACK SIZE THEY NAMED (founder, 6 Nov; live, Krishna Kumar, Baljeet Motors: "Cartrends 5w30 3.5l - 6 pcs"
// got ten oils from 1 L to a 210 L drum, and the same ten again 16 seconds later). That size only; with none of
// it, the nearest smaller and bigger. Made-up stock; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:pack-size
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-pack-size-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.CONVERSATION_LIVE = 'optioncard';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const { litresOf, bySize } = require('../src/core/packSize');
const card = require('../src/core/optionCard');
const partOptions = require('../src/core/partOptions');
const hunt = require('../src/core/partHunt');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
}

// The ten Krishna got, as the portal names them.
const OILS = [
  ['CT004 5W30 3.5LTR', 'Car Engine Oil | 5w30 3.5 Ltrs Pack | All Cars | All Variants', 158],
  ['CT5W30SS5L', 'Car Engine Oil | 5W30 5L Semi Synthetic | Cartrends | All Cars', 16],
  ['CT5W30SS50L', 'Car Engine Oil|5w30 50L Semi Synthetic | Cartrends |All Cars', 7],
  ['CT5W30SS210L', 'Car Engine Oil|5w30 210L Semi Synthetic | Cartrends |All Cars', 4],
  ['CT5W30SS1L', 'Car Engine Oil | 5W30 1L Semi Synthetic | Cartrends | All Cars', 0],
  ['CTEO5W30SS1L', '5W30 SEMI SYNTHETIC| CARTRENDS', 0],
  ['CTEO5W30SS210L', '5W30 SEMI SYNTHETIC| CARTRENDS | NEW #CTEO5W30SS210L', 0],
  ['CTEO5W30SS3500ML', '5W30 SEMI SYNTHETIC| CARTRENDS | NEW #CTEO5W30SS3500ML', 0],
  ['CTEO5W30SS3L', '5W30 SEMI SYNTHETIC| CARTRENDS | NEW #CTEO5W30SS3L', 0],
  ['CTEO5W30SS50L', '5W30 SEMI SYNTHETIC| CARTRENDS | NEW #CTEO5W30SS50L', 0],
];
const cands = (rows = OILS) => rows.map(([partNo, name]) => ({ partNo, name }));
const ROWS = Object.fromEntries(OILS.map(([partNo, name, n]) => [partNo, { partNo, item: partNo, partName: name, brand: 'CARTRENDS', mrp: 2500, source: n ? 'portal' : 'unavailable', available: n }]));
const COUNT = Object.fromEntries(OILS.map(([p, , n]) => [p, n]));
const deps = () => ({
  t: (en, hi) => hi || en,
  availability: { resolve: async (ls) => ls.map((l) => ({ ...ROWS[l.item] })) },
  portal: { searchByName: async (no) => ({ top: [{ partNo: no, available: COUNT[no], dealers: [] }] }) },
});
const bot = () => {
  const b = { sent: [], transport: { sendToChat: async (c, x) => (b.sent.push(x), 'id1') } };
  return b;
};
const nos = (xs) => xs.map((x) => x.partNo).sort();

async function main() {
  console.log('[1] Reading a size');
  check('"3.5l", "3.5 Ltrs", "3500ML" are all 3.5', litresOf('Cartrends 5w30 3.5l - 6 pcs') === 3.5 && litresOf('5w30 3.5 Ltrs Pack') === 3.5 && litresOf('CTEO5W30SS3500ML') === 3.5);
  check('in a part number: "SS5L" is 5, "SS210L" is 210', litresOf('CT5W30SS5L') === 5 && litresOf('CT5W30SS210L') === 210);
  check('a grade is no size: "5W30", "20W40"', litresOf('Mgo 5W30') === null && litresOf('20W40') === null);
  check('"500ml" is half a litre', litresOf('coolant 500ml') === 0.5);

  console.log('\n[2] Choosing (Krishna, 11:57)');
  let r = bySize('Cartrends 5w30 3.5l', cands());
  check('3.5 asked: only the two 3.5 L packs', r.exact === true && JSON.stringify(nos(r.items)) === JSON.stringify(['CT004 5W30 3.5LTR', 'CTEO5W30SS3500ML']), nos(r.items));
  const no35 = OILS.filter(([p]) => !/3\.5|3500/.test(p));
  r = bySize('Cartrends 5w30 3.5l', cands(no35));
  check('3.5 asked, no 3.5 L pack: the 3 L and the 5 L (founder)', r.exact === false && JSON.stringify(nos(r.items)) === JSON.stringify(['CT5W30SS5L', 'CTEO5W30SS3L']), nos(r.items));
  r = bySize('5w30 4l', cands());
  check('4 asked: the 3.5 L and the 5 L', r.exact === false && JSON.stringify(nos(r.items)) === JSON.stringify(['CT004 5W30 3.5LTR', 'CT5W30SS5L', 'CTEO5W30SS3500ML']), nos(r.items));
  r = bySize('5w30 300l', cands());
  check('bigger than any: the biggest only', r.exact === false && nos(r.items).every((p) => /210L/.test(p)), nos(r.items));
  r = bySize('5w30 oil', cands());
  check('no size asked: every one, as before', r.items.length === 10 && r.exact === null);
  r = bySize('cartrend horn 3l', [{ partNo: 'CTHNKAM889WP', name: 'Horn' }, { partNo: 'CTHORNWINDTONE', name: 'Horn' }]);
  check('nothing with a size: every one, as before', r.items.length === 2 && r.exact === null);

  console.log('\n[3] The option card');
  let b = bot();
  await card.send({ bot: b, chatId: 'sim-ps1', parts: cands(), staff: true, asked: 'Cartrends 5w30 3.5l', deps: deps() });
  let text = b.sent[0] || '';
  check('3.5 asked: the two 3.5 L packs, none other', /CT004 5W30 3\.5LTR/.test(text) && /CTEO5W30SS3500ML/.test(text) && !/210L|SS5L|SS1L|SS50L|SS3L\b/.test(text), text);
  check('...no "nearest" line', !/paas ke size/.test(text), text);
  b = bot();
  await card.send({ bot: b, chatId: 'sim-ps2', parts: cands(OILS.filter(([p]) => !/3\.5|3500/.test(p))), staff: true, asked: 'Cartrends 5w30 3.5l', deps: deps() });
  text = b.sent[0] || '';
  check('no 3.5 L pack: says so, then the 3 L and the 5 L', /3\.5 L ka pack nahi hai\. Sabse paas ke size:/.test(text) && /CT5W30SS5L/.test(text) && /CTEO5W30SS3L/.test(text) && !/210L|SS1L|50L/.test(text), text);
  check('...serial numbers follow what is shown', JSON.stringify(partOptions.get('sim-ps2').parts.sort()) === JSON.stringify(['CT5W30SS5L', 'CTEO5W30SS3L']), partOptions.get('sim-ps2'));

  console.log('\n[4] The search itself');
  const ours = async () => ({ confidence: 'medium', candidates: cands().map((c) => ({ ...c, how: 'our catalogue' })) });
  const h = await hunt.hunt({ chatId: 'sim-ps3', phrase: 'Cartrends 5w30 3.5l', ours, webSearch: async () => [] });
  check('the search keeps only the 3.5 L packs', ['options', 'found'].includes(h.status) && JSON.stringify(nos(h.candidates)) === JSON.stringify(['CT004 5W30 3.5LTR', 'CTEO5W30SS3500ML']), { status: h.status, c: nos(h.candidates || []) });

  console.log('\n[5] Not the same list twice');
  partOptions.markChoice('sim-ps4', 'Cartrends 5w30 3.5l', ['CT004 5W30 3.5LTR', 'CTEO5W30SS3500ML']);
  const since = Date.now() - 1000;
  partOptions.markShown('sim-ps4', ['CT004 5W30 3.5LTR', 'CTEO5W30SS3500ML']);
  const held = partOptions.unchosen('sim-ps4', ['CT004 5W30 3.5LTR'], 'Cartrends 5w30 3.5l - 6 pcs', since);
  check('still theirs to choose', held.length === 1);
  check('...and it is known the card already showed it for this message', held[0].shownAt >= since, held);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
