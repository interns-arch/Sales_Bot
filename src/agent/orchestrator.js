'use strict';
// ORCHESTRATION (founder, 17 Dec: "multi instance agent and its orchestration";
// phase 2 after long memory).
//
// The customer agent sends all 48 tool descriptions on every model call: about
// 11,500 tokens of the 37,000 each call costs. Most messages need a handful.
// So, before each turn, a ROUTER picks the specialists this message needs —
// parts search, the order, payment, after-sale, lists, the account form, our
// offers — and the model is sent only the core tools plus theirs.
//
// One conversation, one thread, one cart: the specialists are tool sets on the
// SAME agent, not separate bots (state.json has one writer). Nothing is lost
// when the router is wrong:
//   - every tool is still registered and still listed by name in the prompt;
//   - open_more_tools (always sent) opens every tool for the rest of the turn;
//   - a tool already called in the conversation stays sent;
//   - the router failing, or a resume, sends every tool, as before.
//
// ORCHESTRATION=off (default) does nothing. =shadow routes and records what it
// would have sent and which tools the agent then used — a "miss" is a tool used
// that the router left out — but still sends every tool. =on sends the subset.

const config = require('../config');
const store = require('../store');

const GROUPS = {
  // Always sent: finding a part, its stock and price, the cart, a person, plain talk, learning.
  core: ['find_part', 'find_parts', 'lookup_known_part', 'check_stock_and_price', 'forget_offered_parts', 'show_cart', 'add_to_order', 'ask_a_person', 'answer_general_chat', 'answer_business_question', 'ask_teacher', 'note_mistake', 'ask_my_agent'],
  search: ['search_catalogue_index', 'search_portal_catalogue', 'search_the_web', 'identify_part_from_photo', 'shopify_image', 'lookup_vehicle', 'find_similar_past_question'],
  order: ['change_quantity', 'remove_from_order', 'confirm_order', 'cancel_order', 'my_discounts', 'ask_credit_exception'],
  payment: ['payment_done', 'send_payment_qr'],
  aftersale: ['lookup_customer', 'order_status', 'invoice_status', 'signed_bill', 'part_status', 'credit_note_request', 'answer_order_check', 'report_wrong_mrp', 'mrp_report_status', 'check_shortages'],
  lists: ['resolve_order_list', 'take_list', 'parts_from_pdf', 'send_stock_list'],
  account: ['account_form', 'my_account'],
  offers: ['eta_offer', 'restock_offer', 'enquiry_order', 'repeat_offer'],
};
const PICKABLE = Object.keys(GROUPS).filter((g) => g !== 'core');
const OPEN_TOOL = 'open_more_tools';

function mode() {
  const v = String(process.env.ORCHESTRATION || (config.agent && config.agent.orchestration) || 'off').toLowerCase();
  return v === 'on' || v === 'shadow' ? v : 'off';
}

const ROUTER_SYSTEM = `You route a WhatsApp message from a car-parts customer to the specialists who will handle it. Pick every group the message may need; when unsure, add the group — a missing group is worse than an extra one.
Groups:
- search: identifying a part from a car/model, a photo, a description, a web search, the catalogue
- order: changing, confirming, punching or cancelling the order, quantities, discounts, credit limit
- payment: they paid, sent a payment screenshot, want the QR or bank details
- aftersale: an order's / bill's / delivery's status, a signed bill, short or wrong parts received, credit notes, wrong MRP
- lists: a list of several parts, a sheet/Excel/PDF, a stock list of a brand
- account: opening a new account, their account details
- offers: a yes/no to our offer (back in stock, advance order, a part they usually buy)
Parts asked for by number or name need NO group (the core tools find parts, check stock and add to the cart).
Return JSON only: {"groups": ["..."]}.`;

function stateGroups(chatId, message) {
  const g = new Set();
  const safe = (f) => {
    try {
      return f();
    } catch (_) {
      return null;
    }
  };
  const draft = safe(() => require('../core/orders').findDraft(chatId));
  if (draft && draft.lines && draft.lines.length) g.add('order');
  if (safe(() => require('../core/customerCreate').pending(chatId))) g.add('account');
  if (safe(() => require('../core/advanceOrders').pending(chatId)) || safe(() => require('../core/restockWatch').offerFor(chatId)) || safe(() => require('../core/repeatSuggest').offerFor(chatId))) g.add('offers');
  const kind = message && (message.mediaType || message.kind || message.type);
  if (kind && !/^(text|chat)$/i.test(String(kind))) {
    g.add('search');
    g.add('lists');
    g.add('payment');
  }
  return g;
}

// -> { groups: [...], by: 'model' | 'state' | 'all' }. groups null = every tool.
async function route({ chatId, said, message }) {
  if (mode() === 'off') return null;
  const g = stateGroups(chatId, message);
  const text = String(said || '').trim();
  if (text.split('\n').filter((l) => l.trim()).length >= 3) g.add('lists');
  let by = 'state';
  if (text) {
    try {
      const out = await require('../core/ai')._model(ROUTER_SYSTEM, text.slice(0, 1500), { feature: 'agent router', timeoutMs: 4000 });
      const picked = out && Array.isArray(out.groups) ? out.groups : null;
      if (!picked) return { groups: null, by: 'all' };
      for (const x of picked) if (PICKABLE.includes(String(x))) g.add(String(x));
      by = 'model';
    } catch (_) {
      return { groups: null, by: 'all' };
    }
  }
  return { groups: [...g], by };
}

// The tool names a route sends (core + its groups + open_more_tools).
function namesFor(groups) {
  if (!groups) return null;
  const s = new Set([...GROUPS.core, OPEN_TOOL]);
  for (const g of groups) for (const n of GROUPS[g] || []) s.add(n);
  return s;
}

// open_more_tools was called in this turn: every tool for the rest of it.
const opened = new Map(); // chatId -> at

function openTool({ tool, z }) {
  return tool(
    async (_args, cfg) => {
      const c = (cfg && cfg.configurable) || {};
      const chatId = c.chatId || c.thread_id;
      if (chatId) opened.set(chatId, Date.now());
      store.log('agent', `${chatId}: open_more_tools — every tool opened for this turn`);
      return 'Every tool is open now. Call the one you need.';
    },
    {
      name: OPEN_TOOL,
      description: 'Opens every tool for this turn. Call it when the tool you need (listed in YOUR TOOLS) was not given to you in this turn.',
      schema: z.object({ need: z.string().describe('The tool you need, by name') }),
    },
  );
}

// Tool names already called in the messages being sent.
function calledIn(messages) {
  const s = new Set();
  for (const m of messages || []) for (const tc of (m && m.tool_calls) || []) if (tc && tc.name) s.add(tc.name);
  return s;
}

function middleware({ createMiddleware }) {
  return createMiddleware({
    name: 'Orchestrator',
    wrapModelCall: (request, handler) => {
      if (mode() !== 'on') return handler(request);
      const configurable = (request.runtime && (request.runtime.configurable || (request.runtime.config && request.runtime.config.configurable))) || {};
      const r = configurable.route;
      const chatId = configurable.chatId;
      if (!r || !r.groups || (chatId && opened.has(chatId))) return handler(request);
      const keep = namesFor(r.groups);
      for (const n of calledIn(request.messages)) keep.add(n);
      const tools = (request.tools || []).filter((t) => keep.has(t.name));
      return handler({ ...request, tools });
    },
  });
}

// Before a turn: forget the last turn's open_more_tools.
function startTurn(chatId) {
  opened.delete(chatId);
}

// After a turn, in shadow or on: what was sent, what was used, what was missed.
function record({ chatId, route: r, used, allCount }) {
  if (!r) return;
  const keep = namesFor(r.groups);
  const sent = keep ? [...keep].length : allCount;
  const missed = keep ? used.filter((n) => !keep.has(n) && n !== OPEN_TOOL) : [];
  require('../core/metrics').record('agent_route', { chat: chatId, mode: mode(), by: r.by, groups: r.groups, sent, all: allCount, used, missed, opened: used.includes(OPEN_TOOL) });
  if (missed.length) store.log('agent', `${chatId}: router (${mode()}) left out ${missed.join(', ')} — groups ${JSON.stringify(r.groups)}`);
}

// Totals for the dashboard / report: turns, misses, tools sent vs all.
function summary(hours = 24 * 7) {
  const rows = require('../core/metrics').read(hours).filter((x) => x.type === 'agent_route');
  const n = rows.length;
  const missed = rows.filter((x) => (x.missed || []).length).length;
  const sent = rows.reduce((a, x) => a + (x.sent || 0), 0);
  const all = rows.reduce((a, x) => a + (x.all || 0), 0);
  const missCounts = {};
  for (const x of rows) for (const t of x.missed || []) missCounts[t] = (missCounts[t] || 0) + 1;
  return { turns: n, missedTurns: missed, missRate: n ? missed / n : 0, toolsSentShare: all ? sent / all : 1, fallbacks: rows.filter((x) => !x.groups).length, opened: rows.filter((x) => x.opened).length, missCounts };
}

module.exports = { GROUPS, OPEN_TOOL, mode, route, namesFor, openTool, middleware, startTurn, record, summary, stateGroups, calledIn };
