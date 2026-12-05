// "re try kro" with the parts question open: the assistant is told it is open, and search_open_parts_again searches
// the open lines by what they mean, then shows the question with what it found (5 Dec, live, Ronak, Gautam Moters).
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'rto-'));
const agentPick = require('../src/core/agentPick');
const listJob = require('../src/core/listJob');
const parts = require('../src/agent/tools/parts');
const so = require('../src/agent/tools/staffOrders');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const chatId = '919289015770@cloud';
const bot = { transport: { sendToChat: async () => 'id' } };
let searched = null;
parts.findParts.invoke = async (input) => { searched = input.items.map((x) => x.description); return JSON.stringify({ items: input.items.map((x) => (/steering/i.test(x.description) ? { result: 'options', parts: [{ partNo: '48080M69R00', name: 'Steering Assy WagonR' }, { partNo: '48080M69R10', name: 'Steering Assy WagonR K' }] } : { result: 'none', parts: [] })) }); };
listJob.withStock = async (opts) => opts.map((o) => ({ ...o, available: 2, mrp: 5000 }));
const tool = so.TOOLS.find((t) => t.name === 'search_open_parts_again');
(async () => {
  check('the tool is in the staff tools', Boolean(tool));
  let r = JSON.parse(await tool.invoke({ items: [{ n: 1, searchAs: 'x' }] }, { configurable: { chatId } }));
  check('nothing open: says so', r.searched === false && /no parts are waiting/.test(r.why), r);
  check('nothing open: no note', agentPick.openNote(chatId) === '');
  await agentPick.ask(bot, { chatId, phone: '919289015770', customer: { buyerId: 'B1', name: 'Gautam Moters' }, items: [{ item: '74L Staring Ass', qty: 3 }, { item: 'Wagnor 69R staring Asb', qty: 1 }, { item: 'Wagnor K siriz chimta', qty: 1 }] });
  const note = agentPick.openNote(chatId);
  check('open question named in the context, with the retry tool', /OPEN IN THIS CHAT/.test(note) && /Wagnor 69R staring Asb/.test(note) && /search_open_parts_again/.test(note), note);
  agentPick.answer(chatId, '1 no'); // line 1 answered: kept
  r = JSON.parse(await tool.invoke({ items: [{ n: 1, searchAs: 'Brezza steering assembly' }, { n: 2, searchAs: 'WagonR 69R steering assembly' }, { n: 3, searchAs: 'WagonR K series clutch fork' }] }, { configurable: { chatId } }));
  check('searched by what each line means', searched && searched.includes('WagonR 69R steering assembly') && searched.includes('WagonR K series clutch fork'), searched);
  check('answered line not searched again; one line now has options', searched.length === 2 && r.searched && r.linesWithOptionsNow === 1, r);
  check('question shown again with the found options', /48080M69R00/.test(r.show) && /48080M69R10/.test(r.show) && /✅ 2 available/.test(r.show), r.show);
  const rec = agentPick.get(chatId);
  check('answered line untouched', rec.answers['74L Staring Ass'] === 'no' && !(rec.items[0].options || []).length, rec.items[0]);
  const a = agentPick.answer(chatId, '2a 3 no');
  check('their pick reads off the new options', a && a.done && a.picked[0] && a.picked[0].partNo === '48080M69R00', a);
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
