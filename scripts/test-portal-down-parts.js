'use strict';
// Parts asked about while the Dealer Portal is down: said plainly, kept, and answered by the bot itself once it is
// back (founder, 17 Nov; live, Samrat group: 55910M76T00 got "note kar liya — confirm karke batata hoon" at 8:37 IST
// with the portal down, went to a person at 8:49, and the customer heard nothing more).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-portal-down-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const availability = require('../src/core/availability');
const pq = require('../src/core/portalQueue');
const commerce = require('../src/agent/tools/commerce');
const promises = require('../src/core/convo/promises');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

(async () => {
  const chatId = 'wag-120363408165863782@whapi';
  const cfg = { configurable: { chatId, message: { from: '919716417517', isGroup: true, whapiGroup: '120363408165863782', body: '' } } };
  availability.resolve = async (items) => items.map((x) => ({ item: x.item, source: 'unidentified' }));
  let up = false;
  pq.checkHealth = async () => { pq._health.checkedAt = 0; return up; };
  const r = JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers: ['55910M76T00'] }, cfg));
  check('portal down: the reply says so plainly, naming the part', r.portalDown && /system jawab nahi de raha/.test(r.show) && /55910M76T00/.test(r.show), r);
  check('...it is no promise the follow-up checker would chase', !promises.isPromise(r.show));
  const job = pq.list().find((x) => x.key === 'partRecheck:' + chatId);
  check('...the part is kept to be checked again, for the sender', job && job.kind === 'partRecheck' && job.data.items[0].partNo === '55910M76T00' && job.data.phone === '919716417517', job);
  await commerce.checkStockAndPrice.invoke({ partNumbers: ['55810M55R01', '55910M76T00'], quantities: [2, 0] }, cfg);
  const job2 = pq.list().find((x) => x.key === 'partRecheck:' + chatId);
  check('...a second part joins the same job, once', job2.data.items.length === 2 && job2.data.items[1].partNo === '55810M55R01' && job2.data.items[1].qty === 2, job2.data.items);

  // Back up: the job looks again in that chat.
  pq.register('partRecheck', commerce.recheckParts);
  const agent = require('../src/agent');
  const notes = [];
  agent.followUp = async (a) => { notes.push(a); return true; };
  up = true;
  for (const it of pq.list()) it.nextAt = 0;
  await pq.runOnce({ transport: {} }, { force: true });
  check('portal back: the bot looks again in the Samrat group', notes.length === 1 && notes[0].chatId === chatId && /55910M76T00/.test(notes[0].note) && /55810M55R01 x2/.test(notes[0].note) && /check_stock_and_price/.test(notes[0].note), notes);
  check('...and the job is cleared', !pq.list().some((x) => x.key === 'partRecheck:' + chatId));

  // Portal up, part unknown: no "system down" line.
  pq._health.checkedAt = Date.now(); pq._health.up = true;
  let r3;
  try {
    require('../src/core/partHunt').hunt = async () => ({ status: 'none', candidates: [] });
    r3 = JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers: ['ZZ999'] }, { configurable: { chatId: 'x@cloud' } }));
  } catch (e) { r3 = { crashed: String(e) }; }
  check('portal up: an unknown part is not called a system problem', !r3.portalDown, r3);

  // STOCK CHECKS PAUSED, the portal answering searches (5 Dec, live, Chawala Motors): kept like down, not left vague.
  const dp = require('../src/integrations/dealerPortal');
  const G = 'wag-120363405102327543@whapi';
  Object.assign(dp._brake, { step: 1, fails: 0, until: Date.now() + 5 * 60 * 1000 });
  availability.resolve = async (items) => items.map((x) => ({ item: x.item, source: 'unknown' }));
  const r4 = JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers: ['71711M76M00'], quantities: [1] }, { configurable: { chatId: G, message: { from: '919810266244', isGroup: true, whapiGroup: '120363405102327543', body: '71711m76m00' } } }));
  check('checks paused, health up: the part is kept to be answered by itself', r4.portalDown && pq.list().some((x) => x.key === 'partRecheck:' + G), r4);
  // The portal comes back (down -> up): the pause is lifted at once.
  pq._health.up = false;
  pq.checkHealth = require('../src/core/portalQueue').checkHealth;
  const real = require('../src/core/portalQueue');
  delete require.cache[require.resolve('../src/core/portalQueue')];
  const pq2 = require('../src/core/portalQueue');
  pq2._health.up = false;
  dp.searchByName = async () => ({ top: [] });
  const healthy = await pq2.checkHealth().catch((e) => 'threw ' + e);
  check('portal back: the stock-check pause is lifted', healthy === true && !dp.brakeOn(), { healthy, brake: dp._brake });
  void real;
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
