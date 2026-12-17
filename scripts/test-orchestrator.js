'use strict';
// Orchestration (agent/orchestrator): the router's pick, the tools sent, the way back to every tool. Offline: no Gemini.
const os = require('os');
const path = require('path');
const fs = require('fs');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-'));
process.env.DATA_DIR = DIR;
process.env.SHARED_DIR = DIR;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-key-offline';
process.env.ORCHESTRATION = 'on';

let pass = 0, fail = 0;
const check = (name, ok, got) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (got !== undefined ? ' — got ' + JSON.stringify(got).slice(0, 300) : '')); } };

(async () => {
  const ai = require('../src/core/ai');
  const orch = require('../src/agent/orchestrator');
  const agent = require('../src/agent/index');
  const TOOLS = agent._TOOLS;
  const names = new Set(TOOLS.map((t) => t.name));

  console.log('\n[groups name real tools]');
  const all = Object.values(orch.GROUPS).flat();
  const unknown = all.filter((n) => !names.has(n));
  check('every grouped tool exists', unknown.length === 0, unknown);
  const ungrouped = [...names].filter((n) => !all.includes(n) && n !== orch.OPEN_TOOL);
  check('every tool is in a group', ungrouped.length === 0, ungrouped);
  check('open_more_tools registered when on', names.has(orch.OPEN_TOOL));

  console.log('\n[router]');
  ai._setModel(async () => ({ groups: ['payment', 'nonsense'] }));
  let r = await orch.route({ chatId: '919800000010@cloud', said: 'payment kar diya' });
  check('model groups kept, unknown dropped', r.by === 'model' && r.groups.includes('payment') && !r.groups.includes('nonsense'), r);
  ai._setModel(async () => { throw new Error('down'); });
  r = await orch.route({ chatId: '919800000010@cloud', said: 'kuch bhi' });
  check('router down -> every tool', r.groups === null && r.by === 'all', r);
  ai._setModel(async () => ({ groups: [] }));
  r = await orch.route({ chatId: '919800000010@cloud', said: 'a\nb\nc' });
  check('3+ lines -> lists', r.groups.includes('lists'), r);
  r = await orch.route({ chatId: '919800000010@cloud', said: 'x', message: { mediaType: 'image' } });
  check('a photo -> search, lists, payment', ['search', 'lists', 'payment'].every((g) => r.groups.includes(g)), r);
  const orders = require('../src/core/orders');
  const realFind = orders.findDraft;
  orders.findDraft = () => ({ lines: [{ partNo: 'X', qty: 1 }] });
  r = await orch.route({ chatId: '919800000011@cloud', said: 'ok' });
  check('a cart -> order', r.groups.includes('order'), r);
  orders.findDraft = realFind;

  console.log('\n[tools sent]');
  const { createMiddleware } = require('langchain');
  const mw = orch.middleware({ createMiddleware });
  const wrap = mw.wrapModelCall;
  const req = (route, messages = [], chatId = 'c1') => ({ tools: TOOLS, messages, runtime: { configurable: { route, chatId } } });
  let sent = null;
  const h = (q) => { sent = q.tools.map((t) => t.name); return 'done'; };
  await wrap(req({ groups: ['payment'], by: 'model' }), h);
  check('core + payment + open tool only', sent.includes('find_part') && sent.includes('payment_done') && sent.includes(orch.OPEN_TOOL) && !sent.includes('account_form') && !sent.includes('order_status'), sent);
  const fewer = sent.length;
  await wrap(req({ groups: ['payment'] }, [{ tool_calls: [{ name: 'order_status' }] }]), h);
  check('a tool called earlier stays sent', sent.includes('order_status') && sent.length === fewer + 1, sent);
  await wrap(req({ groups: null, by: 'all' }), h);
  check('no pick -> every tool', sent.length === TOOLS.length);
  await wrap(req(null), h);
  check('no route (resume) -> every tool', sent.length === TOOLS.length);
  const open = orch.openTool({ tool: require('langchain').tool, z: require('zod').z });
  await open.invoke({ need: 'account_form' }, { configurable: { chatId: 'c1' } });
  await wrap(req({ groups: ['payment'] }, [], 'c1'), h);
  check('open_more_tools -> every tool for the turn', sent.length === TOOLS.length);
  orch.startTurn('c1');
  await wrap(req({ groups: ['payment'] }, [], 'c1'), h);
  check('next turn: the subset again', sent.length === fewer);
  process.env.ORCHESTRATION = 'shadow';
  await wrap(req({ groups: ['payment'] }), h);
  check('shadow sends every tool', sent.length === TOOLS.length);
  process.env.ORCHESTRATION = 'off';
  check('off: no route', (await orch.route({ chatId: 'c2', said: 'hi' })) === null);
  process.env.ORCHESTRATION = 'on';

  console.log('\n[size]');
  const { convertToOpenAITool } = require('@langchain/core/utils/function_calling');
  const size = (list) => list.reduce((a, t) => a + JSON.stringify(convertToOpenAITool(t)).length, 0);
  const core = TOOLS.filter((t) => orch.namesFor([]).has(t.name));
  const full = size(TOOLS);
  console.log(`  all tools ~${Math.round(full / 4)} tokens; core only ~${Math.round(size(core) / 4)}; core+order ~${Math.round(size(TOOLS.filter((t) => orch.namesFor(['order']).has(t.name))) / 4)}`);
  check('core is under half the tool text', size(core) < full / 2);

  console.log('\n[record + summary]');
  orch.record({ chatId: 'c3', route: { groups: ['payment'], by: 'model' }, used: ['find_part', 'account_form'], allCount: TOOLS.length });
  orch.record({ chatId: 'c4', route: { groups: ['payment'], by: 'model' }, used: ['payment_done'], allCount: TOOLS.length });
  await new Promise((res) => setTimeout(res, 200));
  const s = orch.summary(1);
  check('a miss is counted', s.turns === 2 && s.missedTurns === 1 && s.missCounts.account_form === 1, s);

  console.log(fail ? `\n${pass} passed, ${fail} FAILED` : `\nall passed (${pass})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
