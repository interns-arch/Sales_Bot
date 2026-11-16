'use strict';
// The Advance orders tab names the sales agent who punched the order, not the customer (founder, 16 Nov).
const path = require('path');
const os = require('os');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-adv-by-' + process.pid);
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const store = require('../src/store');
const approvalLog = require('../src/core/approvalLog');
const salesOrder = require('../src/core/salesOrder');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

const RONAK = '919217030415';
const ev = [
  // Live, ORD-1905: Ronak's chat, only the customer's "booked" logged.
  { at: '2026-11-16T13:37:10Z', kind: 'advance', id: 'ORD-1905', event: 'booked', by: 'Choudhary Aluminium Hardware', customer: 'Choudhary Aluminium Hardware', detail: 'advance order 3980' },
  // A customer ordering in their own chat.
  { at: '2026-11-16T08:42:50Z', kind: 'advance', id: 'ORD-1889', event: 'booked', by: 'NAGPAL CAR ACCESSORIES', customer: 'NAGPAL CAR ACCESSORIES', detail: 'advance order 3937' },
  // An old one gone from memory: the agent named on its purchase step.
  { at: '2026-10-20T10:00:00Z', kind: 'advance', id: 'INQ-OLD1', event: 'asked purchase', by: 'Roshan Mishra', customer: 'Some Customer', detail: 'x' },
];
approvalLog.between = () => ev;
store.orders = () => [
  { id: 'ORD-1905', chatId: RONAK + '@cloud', status: 'eta-offered' },
  { id: 'ORD-1889', chatId: '919599989429@cloud', punchedBy: '919599989429', status: 'confirmed', soNumber: '3936' },
];
const staffDir = require('../src/core/staffDirectory');
const was = staffDir.whoIsSync;
staffDir.whoIsSync = (p) => (String(p).slice(-10) === RONAK.slice(-10) ? { staff: true, name: 'Ronak', phone: RONAK } : was ? was(p) : null);
const d = require('../src/core/dashboardData');
const r = d.build([]);
const rows = Object.values(r).find((v) => Array.isArray(v) && v[0] && 'offeredBy' in v[0]) || [];
const by = (id) => (rows.find((x) => x.id === id) || {}).offeredBy;
check("ORD-1905 shows Ronak, not the customer", by('ORD-1905') === 'Ronak (agent)', by('ORD-1905'));
check("a customer's own order says customer", by('ORD-1889') === 'customer', by('ORD-1889'));
check('an old one names the agent on its purchase step', by('INQ-OLD1') === 'Roshan Mishra (agent)', by('INQ-OLD1'));
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
