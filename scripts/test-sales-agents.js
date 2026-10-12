#!/usr/bin/env node
'use strict';
// Sales agents kept from the dashboard (core/salesAgents) — offline.
//   node scripts/test-sales-agents.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-agents-test-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
process.env.DATA_DIR = scratch;
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
process.env.SALES_TEAM_NUMBERS = '919217030415,919217030418';
process.env.CREATION_TEAM_NUMBERS = '919217030415:Ronak, 919217030418:Amit Kumar';
process.env.DEALER_PORTAL_STAFF_LOGINS = '919217030415|ronak_sales|pw-ronak|1227';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''));
  }
};

const config = require('../src/config');
const agents = require('../src/core/salesAgents');
const login = (p) => config.dealerPortal.staffLogins[p];

agents.load();
let all = agents.list();
check('the .env agents are listed', all.length === 2 && all.some((a) => a.name === 'Ronak' && a.username === 'ronak_sales' && a.hasPassword && a.source === 'env'), all);
check('no password ever comes out', !JSON.stringify(all).includes('pw-ronak'), all);

// Add Rajeev.
let r = agents.save({ phone: '92170 30413', name: 'Rajeev Kumar', username: 'rajeev_sales', password: 'pw-rajeev' });
check('a new agent is saved', r.ok && r.agent && r.agent.name === 'Rajeev Kumar' && r.agent.source === 'dashboard', r);
check('...he is sales team now (staff, orders for customers)', config.salesTeamNumbers.includes('919217030413') && require('../src/core/salesOrder').isSalesPerson('919217030413'), config.salesTeamNumbers);
check('...his name is on accounts', config.creation.team['919217030413'] === 'Rajeev Kumar', config.creation.team);
check('...his portal login is used for punches and accounts', login('9217030413') && login('9217030413').username === 'rajeev_sales' && login('9217030413').password === 'pw-rajeev', login('9217030413'));

// Change his name, keep the password by leaving it blank.
r = agents.save({ phone: '9217030413', name: 'Rajeev', username: 'rajeev_sales', password: '' });
check('a blank password keeps the one he has', r.ok && login('9217030413').password === 'pw-rajeev' && config.creation.team['919217030413'] === 'Rajeev', { r, l: login('9217030413') });

// Bad input.
check('a bad mobile is refused', agents.save({ phone: '12345', name: 'X' }).error);
check('a name is required', agents.save({ phone: '9810012345', name: '' }).error);
check('a new login needs its password', agents.save({ phone: '9810012345', name: 'New', username: 'new_sales' }).error);
check('an agent without a portal login is fine', agents.save({ phone: '9810012345', name: 'No Login' }).ok && !login('9810012345') && config.creation.team['919810012345'] === 'No Login');

// Remove an .env agent: stays removed, even across a restart.
r = agents.remove('919217030415');
check('removing an .env agent takes him out of all three lists', r.ok && !config.salesTeamNumbers.some((p) => p.endsWith('9217030415')) && !config.creation.team['919217030415'] && !login('9217030415'), { sales: config.salesTeamNumbers, team: config.creation.team });
check('removing someone who is not an agent is refused', agents.remove('9000000000').error);

// "Restart": the .env lists come back from process.env, the file lays over them.
config.salesTeamNumbers.length = 0;
config.salesTeamNumbers.push('919217030415', '919217030418');
Object.assign(config.creation.team, { 919217030415: 'Ronak', 919217030418: 'Amit Kumar' });
config.dealerPortal.staffLogins['9217030415'] = { username: 'ronak_sales', password: 'pw-ronak', userId: 1227 };
delete config.dealerPortal.staffLogins['9217030413'];
agents._reset();
agents.load();
all = agents.list();
check('after a restart: Ronak still removed, Rajeev still there with his login', !all.some((a) => a.phone === '919217030415') && login('9217030413') && login('9217030413').username === 'rajeev_sales' && all.some((a) => a.name === 'Amit Kumar'), all);

// Add Ronak back.
r = agents.save({ phone: '9217030415', name: 'Ronak', username: 'ronak_sales', password: 'pw-new' });
check('a removed agent can be added back', r.ok && login('9217030415').password === 'pw-new' && config.salesTeamNumbers.includes('919217030415'), r);
check('the file never holds a password for a removed agent', !fs.readFileSync(path.join(scratch, 'sales-agents.json'), 'utf8').includes('pw-ronak'));

console.log(`\n${pass} passed, ${fail} failed`);
try {
  fs.rmSync(scratch, { recursive: true, force: true });
} catch (_) {
  /* best effort */
}
process.exit(fail ? 1 : 0);
