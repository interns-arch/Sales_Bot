'use strict';
// The Sync button: each agent's number as the Dealer Portal has it (founder, 17 Nov; live: himanshu_sales is …2002 on
// the portal and …9429 in the bot).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-agent-sync-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const OLD = '919599989429', NEW = '9811112002';
config.salesTeamNumbers.length = 0;
config.salesTeamNumbers.push(OLD, '919217030415', '919000000011');
for (const k of Object.keys(config.creation.team)) delete config.creation.team[k];
Object.assign(config.creation.team, { [OLD]: 'Himanshu', '919217030415': 'Ronak', '919000000011': 'Ghost', '919000000022': 'Name Only' });
for (const k of Object.keys(config.dealerPortal.staffLogins)) delete config.dealerPortal.staffLogins[k];
Object.assign(config.dealerPortal.staffLogins, {
  9599989429: { username: 'himanshu_sales', password: 'pw-h', userId: 2111 },
  9217030415: { username: 'ronak_sales', password: 'pw-r', userId: 1227 },
  9000000011: { username: 'ghost_sales', password: 'pw-g', userId: 9 },
  9000000022: { username: 'nameonly_sales', password: 'pw-n', userId: 10 },
});
const sa = require('../src/core/salesAgents');
sa._reset();
const users = [
  { id: 2111, username: 'himanshu_sales', phone: NEW, type: 'sales_member' },
  { id: 1227, username: 'Ronak_Sales', phone: '9217030415', type: 'sales_member' },
  { id: 10, username: 'nameonly_sales', phone: '9811110000', type: 'sales_member' },
];
const out = sa.syncFromPortal(users, { by: 'test' });
check('Himanshu moves to the portal number', out.changed.length === 1 && out.changed[0].username === 'himanshu_sales' && out.changed[0].from === OLD && out.changed[0].to === '91' + NEW, out);
const h = sa.list().find((a) => a.username === 'himanshu_sales');
check('...the new number is the agent, with name, login and password kept', h && h.phone === '91' + NEW && h.name === 'Himanshu' && h.hasPassword && h.salesTeam, h);
check('...the new number is on the sales team', config.salesTeamNumbers.some((p) => p.endsWith(NEW)));
check('...the old number is not an agent any more', !sa.list().some((a) => a.phone === OLD) && !config.salesTeamNumbers.includes(OLD));
check('...its portal login is used from the new number', config.dealerPortal.staffLogins[NEW] && config.dealerPortal.staffLogins[NEW].username === 'himanshu_sales' && config.dealerPortal.staffLogins[NEW].password === 'pw-h');
check('Ronak, same number (login case aside), is unchanged', sa.list().some((a) => a.phone === '919217030415' && a.username === 'ronak_sales'));
check('a login not on the portal is left, and said', out.skipped.some((s) => s.username === 'ghost_sales' && /not on the portal/.test(s.why)), out.skipped);
check('a name-only entry is left, and said', out.skipped.some((s) => s.username === 'nameonly_sales' && /name only/.test(s.why)), out.skipped);
check('kept in the agents file', (() => { const f = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'sales-agents.json'), 'utf8')).agents; return f[NEW] && f[NEW].username === 'himanshu_sales' && f['9599989429'] && f['9599989429'].removed; })());
const again = sa.syncFromPortal(users, { by: 'test' });
check('pressed again: nothing more to change', again.changed.length === 0, again);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
