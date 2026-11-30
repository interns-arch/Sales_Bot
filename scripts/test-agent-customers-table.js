'use strict';
// Every customer and their agent, with the filters of the Sales agents tab (founder, 30 Nov).
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ct-agent-table-'));
const ac = require('../src/core/agentCustomers');
const am = require('../src/core/agentMap');
require('../src/core/salesAgents').list = () => [
  { phone: '919000000102', name: 'shubham singh rajput', username: 'shubham_sales', salesTeam: true },
  { phone: '919000000104', name: 'Ronak', username: 'ronak_sales', salesTeam: true },
];
am.listed = (id) => (id === 6 ? false : true);
am.load = () => ({ byAccount: {
  1: { name: 'Kalra Motors', phone: '9811111111', gst: '07ABCDE1234F1Z5', city: 'Delhi' },
  2: { name: 'Arjun Motors', phone: null, gst: null, city: 'Noida' },
  3: { name: 'Tirupati Motors', phone: '9822222222', gst: 'NA', city: 'Jaipur' },
  4: { name: 'Farman Motors', phone: '98333', gst: '09XYZAB1234C1Z9', city: 'Ghaziabad' },
  5: { name: 'Group Auto', phone: '9844444444', gst: null, city: 'Delhi' },
  6: { name: 'Archived Co', phone: '9855555555', gst: null },
} });
ac._set({ at: Date.now(), total: 6, rows: [
  [1, 'shubham_sales', 'shubham kumar', '', '', 'assigned_user_id', 'Kalra Motors'],
  [2, '', '', '', '', '', 'Arjun Motors'],
  [3, 'instagram_agent', 'instagram agent', '', '', 'assigned_user_id', 'Tirupati Motors'],
  [4, '', '', 'ronak', '', 'legacy', 'Farman Motors'],
  [5, '', '', '', '9000000104', 'group', 'Group Auto'],
  [6, 'ronak_sales', '', '', '', '', 'Archived Co'],
  [7, 'nk_jain', 'nk jain', '', '', 'assigned_user_id', 'Jain Auto'],
] });
let fail = 0;
const check = (n, ok, x) => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(x).slice(0, 300))); if (!ok) fail++; };
let t = ac.table({});
check('archived left out', t.counts.total === 6 && !t.rows.some((r) => r.id === 6), t.counts);
check('counts', t.counts.agent === 3 && t.counts.none === 2 && t.counts.other === 1 && t.counts.gst === 2 && t.counts.noGst === 4 && t.counts.noPhone === 3, t.counts);
const by = Object.fromEntries(t.rows.map((r) => [r.id, r]));
check('login -> our agent', by[1].mapping === 'agent' && by[1].agent === 'shubham singh rajput', by[1]);
check('legacy name -> our agent', by[4].agent === 'Ronak', by[4]);
check('group mobile -> our agent', by[5].agent === 'Ronak', by[5]);
check('Instagram Agent -> not mapped, placeholder shown', by[3].mapping === 'none' && by[3].placeholder === true && by[3].portalAgentName === 'instagram agent', by[3]);
check('"NA" is no GST, a short mobile is no phone', by[3].gst === null && by[4].phone === null, [by[3].gst, by[4].phone]);
check('not mapped filter', ac.table({ mapping: 'none' }).rows.map((r) => r.id).sort().join() === '2,3');
check('not mapped to a sales agent = none + other', ac.table({ mapping: 'unmapped' }).matched === 3);
check('a real agent not on our team -> other', ac.table({ mapping: 'other' }).rows.map((r) => r.id).join() === '7');
check('no GST', ac.table({ gst: 'no' }).rows.map((r) => r.id).sort().join() === '2,3,5,7');
check('with GST + mapped', ac.table({ gst: 'yes', mapping: 'agent' }).matched === 2);
check('no phone', ac.table({ phone: 'no' }).rows.map((r) => r.id).sort().join() === '2,4,7');
check("one agent's customers", ac.table({ agent: '919000000104' }).matched === 2);
check('search by GST', ac.table({ q: '07abcde' }).rows[0].id === 1);
check('search by mobile', ac.table({ q: '98222' }).rows[0].id === 3);
check('paging', ac.table({ limit: 2, offset: 2 }).rows.length === 2 && ac.table({ limit: 2 }).matched === 6);
console.log(fail ? fail + ' FAILED' : 'all passed');
process.exit(fail ? 1 : 0);
