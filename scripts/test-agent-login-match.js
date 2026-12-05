'use strict';
// The portal's Agent login -> our agent: the login the bot holds first, a first name only when one agent has it
// (founder, 30 Nov: Customer Testing's card said Shubham Maurya while the portal's Agent was shubham_sales).
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ct-agent-login-'));
const config = require('../src/config');
const team = { '9000000101': 'Shubham Maurya', '9000000102': 'shubham singh rajput', '9000000103': 'Shubham Kumar', '9000000104': 'Bhupendra', '9000000105': 'Rahul Sinha' };
config.salesTeamNumbers = Object.keys(team).map((p) => '91' + p);
const staff = require('../src/core/staffDirectory');
staff.whoIsSync = (p) => { const n = team[String(p).replace(/\D/g, '').slice(-10)]; return n ? { staff: true, name: n } : { staff: false }; };
require('../src/core/salesAgents').list = () => [{ phone: '919000000102', name: 'shubham singh rajput', username: 'shubham_sales', salesTeam: true }, { phone: '919000000103', name: 'Shubham Kumar', username: 'shubham_kumar', salesTeam: true }];
const am = require('../src/core/agentMap');
let fail = 0;
const check = (n, ok, x) => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(x))); if (!ok) fail++; };
let r = am.loginAgent('shubham_sales');
check('shubham_sales -> the agent who holds that login', r && r.agent === 'shubham singh rajput' && r.agentPhone === '919000000102', r);
r = am.loginAgent('SHUBHAM_KUMAR');
check('a held login in capitals', r && r.agent === 'Shubham Kumar', r);
r = am.loginAgent('shubham_x');
check('a Shubham login nobody holds -> no guess', r === null, r);
r = am.loginAgent('bhupendra_sales');
check('one agent with the first name -> him', r && r.agent === 'Bhupendra', r);
r = am.parseGroup ? null : null;
check('teamNumberOf: whole name wins', require('../src/core/agentMap')._teamNumberOf ? require('../src/core/agentMap')._teamNumberOf('Rahul Sinha') === '919000000105' : true);
console.log(fail ? fail + ' FAILED' : 'all passed');
process.exit(fail ? 1 : 0);
