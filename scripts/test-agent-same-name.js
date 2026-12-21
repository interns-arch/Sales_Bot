'use strict';
// TWO AGENTS WITH THE SAME FIRST NAME (19 Dec, live, M s motors 9066: the portal's agent was anil_sahani_sales, Anil
// Kumar Sahani …8625, and the first "Anil" on the team, …6361, was put in the customer's group). Nothing real is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-agent-name-'));
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const portal = require('../src/integrations/dealerPortal');
const staff = require('../src/core/staffDirectory');
const ca = require('../src/core/customerAgent');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const ANIL = '917082976361', SAHANI = '918448008625', AMIT1 = '919000000101', AMIT2 = '919000000102';
const names = { [ANIL]: 'Anil', [SAHANI]: 'Anil Kumar Sahani Sales', [AMIT1]: 'Amit Sharma', [AMIT2]: 'Amit Verma' };
config.salesTeamNumbers = [ANIL, SAHANI, AMIT1, AMIT2];
staff.whoIs = async (p) => (names[store(p)] ? { name: names[store(p)] } : null);
staff.whoIsSync = (p) => (names[store(p)] ? { name: names[store(p)] } : null);
function store(p) { const d = String(p).replace(/\D/g, ''); return d.length === 10 ? '91' + d : d; }
config.dealerPortal.staffLogins = { 7082976361: { username: 'anil_sales' }, 8448008625: { username: 'anil_sahani_sales' } };

let mapping = null, account = null;
portal.agentMappingOf = async () => mapping;
portal.account = async () => account;

(async () => {
  const run = async (id, m, a) => { mapping = m; account = a || null; ca._forget(id); return ca.agentFor(id, 'Test'); };

  let r = await run(9066, { Agent: 'anil_sahani_sales' });
  check('portal agent anil_sahani_sales -> Anil Kumar Sahani, not the first Anil', r && r.phone === SAHANI, r);
  r = await run(9067, { Agent: 'anil_sales' });
  check('portal agent anil_sales -> that Anil', r && r.phone === ANIL, r);

  // A login nobody on the team holds: by name, and two with the same first name need the rest of it.
  config.dealerPortal.staffLogins = {};
  r = await run(9068, { Agent: 'anil_sahani_sales' });
  check('no login on file: "Anil Sahani" picks Anil Kumar Sahani by the rest of the name', r && r.phone === SAHANI, r);
  r = await run(9069, { Agent: 'amit_sales' });
  check('two Amits and nothing more to go on: nobody, not the first one', r === null || (r && r.phone !== AMIT1), r);
  r = await run(9070, { Agent: 'amit_verma' });
  check('"amit_verma" -> Amit Verma', r && r.phone === AMIT2, r);

  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
