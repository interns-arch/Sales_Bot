'use strict';
// Per-state people for a new customer's group (founder, 4 Dec).
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-'));
const gm = require('../src/core/groupMembers');
const cg = require('../src/core/customerGroup');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };

ok(gm.stateName('DELHI') === 'Delhi' && gm.stateName('NCT of Delhi') === 'Delhi' && gm.stateName('rajasthan') === 'Rajasthan', 'state names read in any case');
ok(gm.stateName('Narnia') === null, 'no state, no name');
const r = gm.saveDefaults({ members: { '9810238966': 'NK' }, addAgent: false, byState: { rajasthan: { '9876543210': 'Raj Staff' }, Haryana: [] } });
ok(r.ok && r.defaults.byState.Rajasthan && r.defaults.byState.Rajasthan['919876543210'] === 'Raj Staff', 'Rajasthan list saved under its name');
ok(!r.defaults.byState.Haryana, 'an empty state list is not kept');
ok(gm.saveDefaults({ members: {}, byState: { Narnia: { '9876543210': 'x' } } }).error, 'an unknown state is refused');
ok(gm.saveDefaults({ members: {}, byState: { Delhi: { '12345': 'x' } } }).error, 'a bad number in a state list is refused');
ok(gm.defaults().byState.Rajasthan, 'refused saves change nothing');
const raj = cg.membersFor({ phone: '919999911111', state: 'Rajasthan' });
ok(raj.includes('919876543210') && raj.includes('919810238966') && raj.includes('919999911111'), 'Rajasthan customer: customer + everyone + Rajasthan people');
const del = cg.membersFor({ phone: '919999911111', state: 'Delhi' });
ok(!del.includes('919876543210') && del.includes('919810238966'), 'Delhi customer: not the Rajasthan people');
ok(!cg.membersFor({ phone: '919999911111' }).includes('919876543210'), 'no state known: not the Rajasthan people');
(async () => {
  ok((await cg.stateFor(null, { gstNo: '08ABCDE1234F1Z5' })) === 'Rajasthan', 'state from the GSTIN');
  ok((await cg.stateFor(null, { state: 'haryana' })) === 'Haryana', 'state from the account form');
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exit(fail ? 1 : 0);
})();
