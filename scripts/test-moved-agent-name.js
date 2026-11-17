'use strict';
// An agent whose number moved (portal sync) or who was removed still names his old orders (founder, 17 Nov:
// Himanshu …9429 -> …2002 and ORD-1909, punched from …9429, showed "placed by customer").
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-moved-name-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
// As live has it: the old entry written before this fix carries no name.
fs.writeFileSync(path.join(process.env.DATA_DIR, 'sales-agents.json'), JSON.stringify({ agents: {
  9599989429: { removed: true, at: 'x', by: 'portal sync', movedTo: '919650592002' },
  9650592002: { name: 'Himanshu', username: 'himanshu_sales', password: '', userId: 2111, removed: false, at: 'x', by: 'portal sync', movedFrom: '919599989429' },
} }));
const config = require('../src/config');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
config.salesTeamNumbers.length = 0;
config.salesTeamNumbers.push('919599989429', '919217030415');
for (const k of Object.keys(config.creation.team)) delete config.creation.team[k];
Object.assign(config.creation.team, { '919599989429': 'Himanshu', '919217030415': 'Ronak' });
const sa = require('../src/core/salesAgents');
sa._reset();
sa.load();
check('old number is no longer on the sales team', !config.salesTeamNumbers.includes('919599989429'));
check('nameOf old number -> Himanshu', sa.nameOf('919599989429') === 'Himanshu', sa.nameOf('919599989429'));
check('nameOf new number -> Himanshu', sa.nameOf('919650592002') === 'Himanshu');
check('nameOf a customer -> null', sa.nameOf('919811100000') === null);
const { _placedByOf } = require('../src/core/dashboardData');
const o = { id: 'ORD-1909', chatId: '919599989429@cloud', punchedBy: '919599989429' };
check('ORD-1909 placed by Himanshu (agent), not customer', _placedByOf(o, []) === 'Himanshu (agent)', _placedByOf(o, []));
check('a customer order still says customer', _placedByOf({ id: 'X', chatId: '919811100000@cloud' }, []) === 'customer');
const r = sa.remove('919217030415', { by: 'test' });
check('a removed agent keeps his name for old orders', !r.error && sa.nameOf('919217030415') === 'Ronak', [r, sa.nameOf('919217030415')]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
