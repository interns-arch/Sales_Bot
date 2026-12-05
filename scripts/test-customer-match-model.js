'use strict';
// A customer name the letters leave open goes to the model to pick (founder, 28 Nov; live, Shubham Singh Rajput:
// "Tirupati motor" — two accounts tie — failed 5 times because customerMatch called ai.model, which ai does not export;
// every such search since 4 Nov ended in "the customer list could not be read").
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-cm-model-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const ai = require('../src/core/ai');
const agentMap = require('../src/core/agentMap');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

const map = { byAccount: { 8032: { id: 8032, name: 'Tirupati Motors', city: 'Ghaziabad' }, 8774: { id: 8774, name: 'Tirupati motors', state: 'Maharashtra' }, 7474: { id: 7474, name: 'TIRUPATI BALAJI MOTORS' } } };
agentMap.load = () => map;
require('../src/core/salesOrder').findCustomers = async () => ({ top: [] });
const cm = require('../src/core/customerMatch');

(async () => {
  check('every model helper customerMatch calls exists on ai', typeof ai._model === 'function');
  const src = fs.readFileSync(path.join(__dirname, '../src/core/customerMatch.js'), 'utf8');
  const called = [...src.matchAll(/\bai\s*\.\s*([A-Za-z_]+)\s*\(/g)].map((x) => x[1]);
  const missing = [...new Set(called)].filter((f) => typeof ai[f] !== 'function');
  check('no call to a function ai does not export', missing.length === 0, missing);

  ai.modelAvailable = () => true;
  let asked = 0;
  ai._model = async () => { asked++; return { ids: [8032, 8774] }; };
  let r = null, err = null;
  try { r = await cm.find('Tirupati motor', { phone: '919122781913' }); } catch (e) { err = e.message; }
  // Since 5 Dec every name as close as the best is shown (founder: "show all customers matching ... similar names").
  check('"Tirupati motor": no error, the model is asked, both accounts offered first', !err && asked === 1 && r.top.slice(0, 2).map((x) => x.id).sort().join() === '8032,8774', err || r);

  ai._model = async () => { throw new Error('model down'); };
  err = null;
  try { r = await cm.find('Tirupati motor', { phone: '919122781913' }); } catch (e) { err = e.message; }
  check('model down: still a list by letters, no error', !err && r.top.length >= 2, err || r);

  ai._model = async () => ({ name: 'Tirupati Motors' });
  err = null;
  try { r = await cm.find('तिरुपति मोटर्स', { phone: '919122781913' }); } catch (e) { err = e.message; }
  check('a name in Hindi letters: written in English first, found', !err && r.top.some((x) => x.id === 8032), err || r);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
