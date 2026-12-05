'use strict';
// node scripts/test-customer-match.js — finding a customer however the agent
// spelt it (core/customerMatch). No portal and no model: both are stand-ins.
const fs = require('fs');
const os = require('os');
const path = require('path');
for (const k of ['GEMINI_API_KEY', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = ''; // never the real model or WhatsApp

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custmatch-'));
process.env.DATA_DIR = dir;
process.env.DEALER_PORTAL_BASE_URL = '';

const config = require('../src/config');
config.dataDir = dir;
const agentMap = require('../src/core/agentMap');
const salesOrder = require('../src/core/salesOrder');
const match = require('../src/core/customerMatch');
const ai = require('../src/core/ai');

let failed = 0;
const check = (what, ok, more) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${what}${ok || !more ? '' : ' :: ' + more}`);
};
const MUKESH = '918796556181';
const OTHER = '919000000001';
agentMap.fromRows([
  { id: 8520, name: 'M/S MAX AUTOMOBILE', mobile: '9311211031', group_name: `Agent Other- ${OTHER.slice(2)}` },
  { id: 3440, name: 'Maximus Car Care Haasisni', mobile: '9000000002' },
  { id: 11, name: 'M/S Khalsa Motors', mobile: '9000000003', group_name: `Agent Mukesh Bhagat- ${MUKESH.slice(2)}` },
  { id: 12, name: 'Kalssi Motors', mobile: '9000000004' },
  { id: 13, name: 'Puneet Motors Ct', mobile: '9000000005' },
  { id: 14, name: 'R.S.M. BATTERY & INVERTOR', mobile: '9000000006' },
  { id: 15, name: 'SSG  TRADERS', mobile: '9000000007' },
  { id: 16, name: 'N.G Traders', mobile: '9000000008' },
  { id: 17, name: 'Guru Kirpa Hardware', mobile: '9000000009' },
  { id: 18, name: 'Navi Shokeen (Sai Motors)', mobile: '9000000010' },
  { id: 19, name: 'Khan Auto Mobile', mobile: '9000000011' },
  { id: 20, name: 'Chaudhary Motors', mobile: '9000000012', address: 'Loni Road Ghaziabad' },
  { id: 21, name: 'Chaudhary Motors', mobile: '9000000013', address: 'Karol Bagh Delhi' },
]);
const topId = (q, o) => (match.rank(q, o)[0] || { row: {} }).row.id;

(async () => {
  console.log('spellings');
  for (const [typed, id] of [
    ['Max automobiles', 8520],
    ['M/s Max automobiles', 8520],
    ['MS Max Automobile', 8520],
    ['max auto mobile', 8520],
    ['punnet motors', 13],
    ['rsm battery', 14],
    ['s s g traders', 15],
    ['gurukripa', 17],
    ['navish sauqeen', 18],
  ]) check(`"${typed}" finds account ${id}`, topId(typed) === id, JSON.stringify(match.rank(typed).slice(0, 2).map((x) => [x.row.name, x.score])));
  check('a word that is not a shop finds nothing close', !match.rank('avl').some((x) => x.score >= 0.6));
  check('...nor does a part number', match.rank('16510M65L10').length === 0);

  console.log('whose first');
  const both = match.rank('khlasa motor', { phone: MUKESH });
  check("the agent's own customer comes before a name as close", both[0].row.id === 11);
  check('...and another agent is told apart', match.isOwn({ id: 8520 }, OTHER) && !match.isOwn({ id: 8520 }, MUKESH));

  console.log('the area they added');
  const karol = match.rank('chaudhary motors karol bagh');
  check('the area chooses between two accounts of one name', karol[0].row.id === 21, JSON.stringify(karol.slice(0, 2).map((x) => [x.row.id, x.score])));

  console.log('the short list');
  salesOrder.findCustomers = async () => ({ top: [] });
  ai.modelAvailable = () => false;
  const max = await match.find('Max automobiles', { phone: MUKESH });
  check('a plural with a short name: the one account, offered', max.top.length === 1 && max.top[0].id === 8520, JSON.stringify(max.top.map((r) => r.name)));
  check('...and it is not called exact', max.exact === false);
  const whole = await match.find('M/S MAX AUTOMOBILE');
  check('the name as the portal has it is exact', whole.exact && whole.top[0].id === 8520);
  const two = await match.find('Chaudhary Motors');
  check('two accounts of one name are both offered', two.top.length === 2);

  console.log('an account newer than the list');
  salesOrder.findCustomers = async () => ({ top: [{ id: 9001, name: 'Brand New Traders', mobile: '9000000099' }] });
  const fresh = await match.find('Brand New Traders');
  check("the portal's answer is offered too", fresh.top.some((r) => r.id === 9001));
  salesOrder.findCustomers = async () => { throw new Error('slow portal'); };
  check('a portal that fails is not "no such customer"', (await match.find('Max automobiles')).top[0].id === 8520);

  console.log('the model, only when it is open');
  salesOrder.findCustomers = async () => ({ top: [] });
  let asked = 0;
  ai.modelAvailable = () => true;
  const model = ai.model;
  const model_ = ai._model;
  ai.model = async () => {
    asked++;
    return { ids: [12, 999] };
  };
  ai._model = ai.model;
  const open = await match.find('khlasa motor');
  check('close names side by side go to the model', asked === 1);
  // Since 5 Dec every name as close as the best is shown too (founder: "show all customers matching ... similar names").
  check('...its pick is offered, an id we did not give it is dropped, and the twin name stays', open.top.map((r) => r.id).sort().join() === '11,12', JSON.stringify(open.top.map((r) => r.id)));
  asked = 0;
  await match.find('M/S MAX AUTOMOBILE');
  check('an exact name needs no model', asked === 0);
  ai.model = async () => { throw new Error('quota'); };
  ai._model = ai.model;
  const noModel = await match.find('khlasa motor');
  check('no answer from the model: the closest names are still offered', noModel.top.length >= 2 && noModel.top.some((r) => r.id === 11));
  ai.model = model;
  ai._model = model_;
  ai.modelAvailable = () => false;

  console.log('the spelling is remembered');
  match.remember('kalsi mtrs', 12, MUKESH);
  match._reset();
  check('what the agent picked comes first next time', topId('kalsi mtrs') === 12);
  check('...and is clear without asking', (await match.find('kalsi mtrs')).top[0].id === 12);
  check('the phone number is found in the list when the portal is silent', match.byKey({ phone: '919311211031' })[0].id === 8520);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n❌ ${failed} CHECK(S) FAILED` : '\n✅ all passed');
  process.exit(failed ? 1 : 0);
})();
