#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M23 — staff WhatsApp tools. Made-up TEST parts, a fake
// database and fake sends: no WhatsApp, portal, Gemini or real database.
//
//   npm run test:inv-tools
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) delete process.env[k];
delete process.env.INVENTORY_INTELLIGENCE_ENABLED;
delete process.env.INVENTORY_WHATSAPP_ENABLED;
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const T = require('../src/core/inventoryIntelligence/tools');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};

const ADMIN = '919000000001';
const run = { id: 9, started_at: '2026-12-07T06:00:00Z' };
const row = (k, action, over = {}) => ({
  id: Number(k.slice(-2)),
  run_id: 9,
  part_key: k,
  part_no: k,
  name: 'Test part ' + k.slice(-2),
  brand: 'TESTBRAND',
  action,
  rec_qty: over.qty == null ? null : String(over.qty),
  confidence: 'medium',
  numbers: { on_hand: 3, incoming: 0, rop: 10.82, target: 18.82, stockout_day: '2026-12-12', order_by: '2026-11-28', urgent: Boolean(over.urgent) },
  reasons: ['runs out 2026-12-12; a new order now lands after that'],
  warnings: ['no MOQ entered'],
  inputs: { supplier: over.supplier || null, supplier_on_time: over.onTime == null ? null : over.onTime },
  decision: over.decision || null,
  d_qty: over.dQty == null ? null : String(over.dQty),
});
const ROWS = [row('TEST1003', 'order', { qty: 15, urgent: true, supplier: 'TEST SUPPLIER A', onTime: 0.67 }), row('TEST1001', 'order', { qty: 20, decision: 'modified', dQty: 25 }), row('TEST1002', 'reduce')];

let state;
const fakeQuery = async (sql, p) => {
  state.sql.push(sql);
  if (state.broken) throw new Error(state.broken);
  if (/FROM inv_runs/.test(sql)) return { rows: state.noRun ? [] : [run] };
  if (/FROM inv_part_aliases/.test(sql)) return { rows: p[0] === 'TEST1001OLD' ? [{ part_key: 'TEST1001' }] : [] };
  if (/AND r\.part_key = \$2/.test(sql)) return { rows: ROWS.filter((r) => r.part_key === p[1]) };
  if (/WHERE r\.run_id = \$1/.test(sql)) return { rows: ROWS };
  return { rows: [] };
};
const deps = () => ({
  query: () => (state.dbUp ? fakeQuery : null),
  isAdmin: (from) => from === ADMIN,
  sendText: async (chatId, t) => state.sent.push({ chatId, t }),
  sendDoc: async (chatId, buf, name, caption) => state.sent.push({ chatId, doc: buf, name, caption }),
  log: (s) => state.logs.push(s),
});
const say = async (body, over = {}) => {
  state = { sent: [], logs: [], sql: [], dbUp: true, ...over.state };
  const taken = await T.handle({ from: over.from || ADMIN, chatId: (over.from || ADMIN) + '@cloud', body, isGroup: Boolean(over.group) }, deps());
  return { taken, sent: state.sent, logs: state.logs, sql: state.sql };
};
const BACKEND = /SELECT|inv_|relation|error|\b500\b|https?:|api\//i;

(async () => {
  console.log('switch and who');
  {
    const r = await say('STOCK PLAN');
    check('switch off → not taken, nothing sent', r.taken === false && r.sent.length === 0);
  }
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
  {
    const r = await say('STOCK PLAN');
    check('master on, WhatsApp switch off → not taken', r.taken === false);
  }
  process.env.INVENTORY_WHATSAPP_ENABLED = 'on';
  check('not an admin → not taken (goes to the bot as before)', (await say('STOCK PLAN', { from: '919811111111' })).taken === false);
  check('in a group → not taken', (await say('STOCK PLAN', { group: true })).taken === false);

  console.log('reading the command');
  check('exact shapes', T.read('stock plan').cmd === 'plan' && T.read('  Stock   Guide ').cmd === 'guide' && T.read('STOCK HELP').cmd === 'help' && T.read('reorder 26300-02752').raw === '26300-02752');
  check('ordinary messages not taken', ['stock plan bhejo', 'stock', 'reorder', 'need 5 pcs reorder 123?x'.slice(0, 7), 'hi', 'plan'].every((x) => T.read(x) === null), ['stock plan bhejo', 'stock', 'reorder'].map(T.read));
  {
    const r = await say('ok 20 pcs');
    check('an admin\'s ordinary message → not taken, no database read', r.taken === false && r.sql.length === 0);
  }

  console.log('commands');
  {
    const r = await say('STOCK HELP');
    check('help', r.taken && r.sent.length === 1 && /STOCK PLAN/.test(r.sent[0].t) && /REORDER/.test(r.sent[0].t));
  }
  {
    const r = await say('stock guide');
    check('guide → one PDF, no database', r.taken && r.sent.length === 1 && r.sent[0].doc.slice(0, 5).toString() === '%PDF-' && r.sent[0].name === 'Stock plan - staff guide.pdf' && r.sql.length === 0, r.sent.map((s) => s.name || s.t));
  }
  {
    const r = await say('Stock Plan');
    const s = r.sent[0] || {};
    check('plan → one PDF of the latest run, to the same chat', r.taken && r.sent.length === 1 && s.chatId === ADMIN + '@cloud' && s.doc.slice(0, 5).toString() === '%PDF-' && s.name === 'Stock plan 2026-12-07.pdf', { name: s.name, t: s.t });
    check('plan caption: counts, advice only', /2 to order/.test(s.caption) && /1 urgent/.test(s.caption) && /Advice only/.test(s.caption), s.caption);
  }
  {
    const r = await say('STOCK PLAN', { state: { noRun: true } });
    check('no plan yet → says so', r.taken && /No stock plan has been made yet/.test(r.sent[0].t));
  }
  {
    const r = await say('reorder test-1003');
    const t = (r.sent[0] || {}).t || '';
    check('REORDER: part, urgent order qty, numbers, dates', /\*TEST1003\* Test part 03/.test(t) && /Order 15 - URGENT/.test(t) && /reorder at 10\.82/.test(t) && /order by 28\/11\/2026/.test(t), t);
    check('REORDER: supplier with on-time share (admins only)', /Supplier: TEST SUPPLIER A \(67% on time\)/.test(t), t);
    check('REORDER: why, check, advice only', /Why: runs out/.test(t) && /Check: no MOQ entered/.test(t) && /Advice only/.test(t), t);
    check('REORDER: no money, no backend words', !/Rs\.|₹|\b(price|cost|margin)s?\b/i.test(t) && !BACKEND.test(t), t);
  }
  {
    const t = ((await say('REORDER TEST1001')).sent[0] || {}).t || '';
    check('REORDER: a decision already taken is shown', /Decided: quantity changed 25/.test(t) && !/Supplier:/.test(t), t);
  }
  {
    const t = ((await say('reorder TEST1001OLD')).sent[0] || {}).t || '';
    check('REORDER by an alias → the part it belongs to', /\*TEST1001\*/.test(t), t);
  }
  {
    const r = await say('REORDER TEST9999');
    check('part not in the plan → says so', /TEST9999 is not in the latest stock plan/.test(r.sent[0].t));
  }
  {
    const r = await say('REORDER -');
    check('no usable part number → asks for one, no database read', /Please send a part number/.test(r.sent[0].t) && r.sql.length === 0);
  }

  console.log('when something is wrong');
  {
    const r = await say('STOCK PLAN', { state: { dbUp: false } });
    check('no database → plain words', r.taken && /not available right now/.test(r.sent[0].t) && !BACKEND.test(r.sent[0].t));
  }
  {
    const r = await say('STOCK PLAN', { state: { broken: 'relation "inv_runs" does not exist' } });
    check('tables missing → "not set up yet", logged, no SQL to the chat', /not set up yet/.test(r.sent[0].t) && !BACKEND.test(r.sent[0].t) && /does not exist/.test(r.logs[0] || ''), r.sent);
  }
  {
    const r = await say('REORDER TEST1003', { state: { broken: 'syntax error at or near SELECT' } });
    check('other error → plain words', /Could not read the stock plan/.test(r.sent[0].t) && !BACKEND.test(r.sent[0].t), r.sent);
  }
  {
    const r = await say('STOCK PLAN');
    check('read only: no INSERT / UPDATE / DELETE', r.sql.every((s) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(s)));
  }

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
