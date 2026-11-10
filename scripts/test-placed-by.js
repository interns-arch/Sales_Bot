#!/usr/bin/env node
'use strict';
// WHO PLACED AN ORDER, ON THE DASHBOARD (founder, 5 Nov: orders punched by Seema and the sales team showed
// "customer"; every one was a loss order). Made-up numbers. No database, WhatsApp, portal or model.
//
//   npm run test:placed-by
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-placed-by-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'WHAPI_TOKEN', 'WHAPI_URL']) process.env[k] = '';

const config = require('../src/config');
const AGENT = '919000094001';
const OTHER = '919000094002';
const CUST = '919000094009';
config.creation = { ...(config.creation || {}), team: { [AGENT]: 'Seema Pandey' }, approvers: {} };
config.salesTeamNumbers = [AGENT, OTHER];
const { _placedByOf: placed } = require('../src/core/dashboardData');

let failures = 0;
let passes = 0;
function check(name, got, want) {
  const ok = got === want;
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got "${got}", want "${want}"`}`);
}
const asked = (by) => [{ event: 'requested', by }];
const staffChat = `${AGENT}@cloud`;
const custChat = `${CUST}@cloud`;
const group = 'wag-120363000000000222@whapi';

console.log('[1] A loss order, as it was written');
check('name only, as Klik Autotech', placed({ chatId: staffChat, requestedBy: 'Seema Pandey', punchedBy: AGENT }, asked('Seema Pandey')), 'Seema Pandey (agent)');
check('"bot", from a staff chat', placed({ chatId: staffChat, punchedBy: AGENT }, asked('bot')), 'Seema Pandey (agent)');
check('"bot", punched by an agent in a group', placed({ chatId: group, punchedBy: AGENT }, asked('bot')), 'Seema Pandey (agent)');
check('"bot", staff with no name on the list', placed({ chatId: `${OTHER}@cloud` }, asked('bot')), `Sales team ${OTHER} (agent)`);
check("\"bot\", a customer's own loss order", placed({ chatId: custChat, punchedBy: CUST }, asked('bot')), 'customer');
check("\"bot\", a customer's loss order in a group", placed({ chatId: group, punchedBy: CUST }, asked('bot')), 'customer');

console.log('\n[2] As the other orders are written');
check('the sales team mark', placed({ chatId: staffChat }, asked('Seema Pandey (sales team)')), 'Seema Pandey (agent)');
check('the new loss mark', placed({ chatId: staffChat, requestedBy: 'Seema Pandey' }, asked('Seema Pandey (sales team)')), 'Seema Pandey (agent)');
check('recorded as the customer stands', placed({ chatId: custChat }, asked(`customer (${CUST})`)), 'customer');
check('...even if that number is an agent now', placed({ chatId: staffChat }, asked(`customer (${AGENT})`)), 'customer');

console.log('\n[3] Nothing recorded');
check('a staff chat', placed({ chatId: staffChat }, []), 'Seema Pandey (agent)');
check('a customer chat', placed({ chatId: custChat }, []), 'customer');
check('a group', placed({ chatId: group }, []), 'customer');
check('no log at all', placed({ chatId: custChat }, undefined), 'customer');

console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
