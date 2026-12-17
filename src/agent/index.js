'use strict';
// THE AGENT.
//
// One agent. Every tool. The model decides which to reach for, from the
// docstrings on the tools themselves — there is no router, no supervisor and
// no sub-agent, because a routing layer only moves the same decision
// somewhere harder to test.
//
// What is NOT here, and stays in front of this on purpose:
//   the echo guard          (our own message coming back to us)
//   voice and photo         (transcribed before the agent sees words)
//   route.forBot            (is this message ours to answer at all)
// Those are cheap, deterministic and have been right in production for
// months. Handing them to a model would be paying tokens to get worse.
//
// THE KNOWLEDGE LOOP runs through here:
//
//   ask -> our sources -> the web -> PAUSE, ask the specialist
//       -> he answers -> resume -> the model writes the reply
//       -> what was learned goes to the knowledge base
//       -> the next customer to ask never gets this far
//
// The pause is a real LangGraph interrupt: the graph stops inside
// ask_a_person, the state is checkpointed to Postgres, and resume() puts his
// words back into the same conversation hours later.
const { createAgent, createMiddleware, toolCallLimitMiddleware } = require('langchain');
const { z } = require('zod');
const { Command } = require('@langchain/langgraph');
const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');

const config = require('../config');
const store = require('../store');
const { SYSTEM } = require('./prompt');
const memory = require('./memory');

const parts = require('./tools/parts');
const commerce = require('./tools/commerce');
const cart = require('./tools/orders');
const knowledge = require('./tools/knowledge');
const fulfilment = require('./tools/fulfilment');
const escalation = require('./tools/escalation');
const web = require('./tools/web');
const workflows = require('./tools/workflows');
const advance = require('./tools/advance');

const TOOLS = [
  parts.findPart,
  parts.findParts,
  parts.lookupKnownPart,
  parts.searchCatalogueIndex,
  parts.searchPortalCatalogue,
  web.searchTheWeb,
  web.identifyPartFromPhoto,
  web.shopifyImage,
  commerce.checkStockAndPrice,
  commerce.forgetOfferedParts,
  commerce.myDiscounts,
  cart.showCart,
  cart.addToOrder,
  cart.changeQuantity,
  cart.removeFromOrder,
  cart.confirmOrder,
  cart.paymentDone,
  cart.sendPaymentQr,
  cart.cancelOrder,
  knowledge.answerBusinessQuestion,
  knowledge.answerGeneralChat,
  knowledge.findSimilarPastQuestion,
  fulfilment.lookupCustomer,
  fulfilment.orderStatus,
  fulfilment.invoiceStatus,
  fulfilment.signedBill,
  fulfilment.reportShortShipment,
  fulfilment.partStatus,
  escalation.askAPerson,
  workflows.resolveOrderList,
  workflows.takeList,
  workflows.partsFromPdf,
  workflows.accountForm,
  workflows.lookupVehicle,
  workflows.myAccount,
  advance.etaOffer,
  // Back in stock: their yes / no to punching the available pieces (core/restockWatch).
  require('./tools/restock').restockOffer,
  require('./tools/enquiry').enquiryOrder,
  // "Aap ye part aksar lete hain — bhej dun?": their yes / no (core/repeatSuggest).
  require('./tools/repeatOffer').repeatOffer,
  // Answers a pattern used to read before the agent saw them (core/agentic).
  ...require('./tools/customerChecks').TOOLS,
  ...require('./tools/askAgent').TOOLS,
  // Learning (core/learning): a word it does not understand, a mistake it was told about.
  ...require('./tools/learning').LEARN_TOOLS,
  // Over the credit limit and cannot pay: to Prateek Sir (core/creditException).
  ...require('./tools/creditException').TOOLS,
  // A brand's stock list PDF from the warehouse mail (core/stockLists).
  ...require('./tools/stockList').TOOLS,
  // Orchestration on (agent/orchestrator): the way back to every tool when the router left one out.
  ...(require('./orchestrator').mode() === 'on' ? [require('./orchestrator').openTool({ tool: require('langchain').tool, z })] : []),
];

// EVERY TOOL, ONE LINE EACH, in the prompt (founder, 26 Sep: "agent should be
// aware of all the tools"). Built from TOOLS itself, so the list the model
// reads is always the list it can call: a tool added above is in it, a tool
// taken out is gone. The first sentence of each tool's own description.
function toolIndex(tools) {
  const first = (d) => {
    // "e.g." and "i.e." are not the end of a sentence.
    const s = String(d || '').replace(/\s+/g, ' ').trim().replace(/\b(e\.g|i\.e)\./gi, (x) => x.replace(/\./g, '․'));
    const cut = s.search(/[.!?](\s|$)/);
    return (cut > 0 ? s.slice(0, cut + 1) : s).slice(0, 220).replace(/․/g, '.');
  };
  return (
    'YOUR TOOLS — all of them. Reach for the one that fits; never say you cannot do something one of these does:\n' +
    tools.map((t) => '- ' + t.name + ': ' + first(t.description)).join('\n')
  );
}

let agent = null;
// WHICH checkpointer the cached agent holds.
//
// setupCheckpointer swaps a MemorySaver for the Postgres one at boot, and
// build() caches the agent for the life of the process. A customer message
// landing in the seconds BEFORE that swap — warmUp is fire-and-forget, and the
// relay starts polling immediately — built an agent around the in-memory saver
// and kept it for ever, while the boot log said "checkpointed to Postgres".
// Every question paused for the specialist would then be lost on the next
// deploy, silently, which is the one failure this design exists to rule out.
let builtWith = null;

function enabled() {
  return Boolean(config.agent.enabled && config.gemini && config.gemini.apiKey);
}

// NO ALLOW-LIST. There used to be one (AGENT_ALLOW_FROM) while the agent was
// trialled beside the template path. The template path is gone for customers
// — the agent writes every reply — so a list would only decide who gets no
// answer at all. Every customer reaches the agent; staff keep their commands
// (bots/customerBot, isOperator).

// Called once at boot, so the Postgres checkpointer is ready before the first
// customer message rather than being set up inside someone's turn.
async function warmUp() {
  if (!enabled()) return false;
  await memory.setupCheckpointer();
  build();
  return true;
}

function build() {
  if (agent && builtWith === memory.currentCheckpointer()) return agent;
  builtWith = memory.currentCheckpointer();
  agent = createAgent({
    model: new ChatGoogleGenerativeAI({
      model: config.agent.model,
      apiKey: config.gemini.apiKey,
      // Near-zero. This is a salesman reading a catalogue, not a copywriter;
      // the variation we want is in WHICH tool it picks, not in how creatively
      // it words a part number.
      temperature: 0,
      // LangChain retries a failed call six times by default; with no
      // deadline that held a chat for minutes (QA review, 7 Oct).
      maxRetries: config.agent.modelRetries,
      // Every model call counted and priced (core/llmUsage, LiteLLM).
      callbacks: [require('../core/llmUsage').langchainCallback('customer agent', config.agent.model)],
    }),
    tools: TOOLS,
    systemPrompt: SYSTEM + '\n\n' + require('../core/orderReading').RULES + '\n' + require('./tools/learning').LEARNING_PROMPT + '\n\n' + toolIndex(TOOLS),
    // The conversation, keyed on chat id. Durable, because a paused question
    // has to survive a deploy — see memory.js.
    checkpointer: builtWith,
    middleware: [
      // A loop that will not settle costs money and leaves the customer
      // waiting. Normal is two to four calls.
      toolCallLimitMiddleware({ runLimit: config.agent.maxToolCalls }),
      // WHAT THE MODEL SEES besides the prompt: the live cart (re-read from
      // core/orders every turn), notes on who the customer is, a running
      // summary of everything older, and the last 20 messages word for word.
      // The checkpoint keeps every message; this only shapes what is SENT, so
      // a question paused this morning still resumes with its history.
      memory.contextMiddleware({ createMiddleware, z }),
      // Only the tools this message needs (agent/orchestrator; ORCHESTRATION=on).
      require('./orchestrator').middleware({ createMiddleware }),
      // One silent model call is asked again, never left to eat the turn (agent/modelTimeout).
      require('./modelTimeout').middleware({ createMiddleware }, 'agent'),
    ],
  });
  return agent;
}

// A FRESH CONVERSATION ON "HI" (founder, 28 Sep: "when any customer say hii in
// chat it start new context for agent and start listening all new messages
// fresh"). The thread - and with it the history and its summary - is keyed on
// the chat plus a session number; a greeting on its own moves to the next
// session. Session 0 is the bare chat id, so every conversation that existed
// before this keeps its thread. Not while a question is paused for the
// specialist: his answer resumes THAT thread, and a new one would never hear it.
const chatState = require('../core/chatState');
// Kept a year, not the day every chat slot gets: dropped after a quiet day,
// the session number fell back to 0 and the OLD thread - everything from
// before the "hi" - came back.
const sessions = chatState.slot('agent.session', { maxAgeMs: 365 * 86400000 }); // chatId -> { n, paused, at }
const GREETING_ONLY = /^\s*(h+i+|h+e+y+|h+e+l+o+|hlo+|hii+|helo|namaste|namaskar|namaskaar|pranam|good\s*(morning|afternoon|evening)|gm|salam|salaam|sat\s*sri\s*akal|ram\s*ram|jai\s*shree\s*krishna|radhe\s*radhe)(\s+(ji|sir|bhai|bhaiya|madam|mam|dost|there))?[\s.!🙏👋😊]*$/iu;
function threadOf(chatId) {
  const s = sessions.get(chatId);
  return s && s.n ? chatId + '#' + s.n : chatId;
}
// -> true when this message started a fresh session.
function freshOnGreeting(chatId, text) {
  if (!chatId || !GREETING_ONLY.test(String(text || ''))) return false;
  const s = sessions.get(chatId) || { n: 0 };
  // A pause older than six hours is one a restart lost: it no longer holds.
  if (s.paused && Date.now() - (s.at || 0) < 6 * 60 * 60 * 1000) {
    store.log('agent', `${chatId} said hi, but a question is with the specialist — same conversation kept`);
    return false;
  }
  sessions.set(chatId, { n: (s.n || 0) + 1, paused: false, at: Date.now() });
  require('../core/offeredParts').forget(chatId);
  store.log('agent', `${chatId} said hi — fresh conversation (session ${(s.n || 0) + 1})`);
  return true;
}
function markPaused(chatId, paused) {
  if (!chatId) return;
  const s = sessions.get(chatId) || { n: 0 };
  if (Boolean(s.paused) === Boolean(paused)) return;
  sessions.set(chatId, { ...s, paused: Boolean(paused), at: Date.now() });
}

function configFor({ chatId, phone, customer, bot, message, route }) {
  return {
    configurable: {
      // The message being answered, for the tools that need more than its
      // words — a shop photo or a dropped pin for the account form.
      message: message || null,
      // The memory key AND the identity, in one object. Nothing here is ever
      // shown to the model: the tools read it, the prompt does not. The
      // thread carries the session number (freshOnGreeting); every tool
      // still works on the chat itself.
      thread_id: threadOf(chatId),
      chatId,
      phone,
      customer: customer || null,
      bot,
      // The router's pick for this turn (agent/orchestrator); none = every tool.
      route: route || null,
    },
    // Each tool call costs the model step, the tool step and the middleware's
    // own; ×2 ran the staff assistant out of steps long before its tool budget
    // (7 Oct, live). The tool-call limit is the real cap; this only must not
    // trip before it.
    recursionLimit: Math.max(16, config.agent.maxToolCalls * 4 + 6),
  };
}

// Did this run stop at an interrupt rather than finish?
function pausedAt(out) {
  const int = out && out.__interrupt__;
  if (!int || !int.length) return null;
  const value = int[0] && int[0].value;
  return value || {};
}

// ONE CUSTOMER MESSAGE IN, ONE REPLY OUT.
//
// -> { handled, reply, paused }
//
//   handled false  the agent could not run at all (the model was down, the
//                  turn threw), or wrote a price no tool gave it. There is
//                  no template path behind it any more: the caller says one
//                  plain line and hands the message to a person.
//
//   paused true    the agent asked the specialist and is now waiting. The
//                  caller tells the customer someone is reviewing it, and
//                  says nothing further until resume() fires.
//
//   handled true, reply null  the agent ran and deliberately has nothing to
//                  add — almost always because a tool has ALREADY messaged
//                  the customer (escalation does this when it answers from
//                  memory). Sending anything here would be the second half of
//                  a double reply, so the caller must send nothing.
//
// Collapsing those into a bare null is how a customer ends up answered twice,
// so they are kept apart.
// THE ORDER STATUS IN PLAIN WORDS, from the last order_status result of this
// turn — for when the model's own wording was stopped twice. -> text | null
const STAGE_HI = {
  delivered: 'deliver ho gaya',
  dispatched: 'dispatch ho gaya',
  'given to a rider (out for delivery)': 'rider ke paas hai, delivery ke raaste mein',
  'packed and billed, dispatch pending': 'pack aur bill ho gaya, dispatch baaki',
  'confirmed, being picked and packed': 'confirm hai, packing chal rahi hai',
  cancelled: 'cancel ho gaya',
  'returned by the customer': 'wapas aaya',
  'waiting to be confirmed': 'confirm hona baaki',
};
// A group chat (Whapi, SensiBot, WhatsApp): answers there may take minutes.
const GROUP_CHAT = (id) => /@whapi|@sensibot|@g\.us/.test(String(id || ''));

// What this turn's tools themselves said to send: the parts or cart text
// (agent/staff shownByTools), else a formSays / say line. -> text | null.
function factsReply(messages) {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if ((messages[i].getType ? messages[i].getType() : '') === 'human' && !isRepairNote(messages[i])) {
      start = i;
      break;
    }
  }
  const turn = messages.slice(start);
  const shown = require('./staff').shownByTools(turn);
  if (shown) return shown;
  for (let i = turn.length - 1; i >= 0; i--) {
    const x = turn[i];
    if ((x.getType ? x.getType() : '') !== 'tool') continue;
    try {
      const o = JSON.parse(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || ''));
      if (o && typeof o.say === 'string' && o.say.trim()) return o.say;
      if (o && typeof o.formSays === 'string' && o.formSays.trim()) return o.formSays;
    } catch (_) {
      /* not JSON: not a line to send */
    }
  }
  return null;
}

function statusFromFacts(messages, chatId) {
  let facts = null;
  for (let i = messages.length - 1; i >= 0 && !facts; i--) {
    const x = messages[i];
    if ((x.getType ? x.getType() : '') !== 'tool' || x.name !== 'order_status') continue;
    try {
      facts = JSON.parse(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || ''));
    } catch (_) {
      facts = null;
    }
  }
  const list = facts && Array.isArray(facts.orders) ? facts.orders : facts && facts.stage ? [facts] : [];
  if (!list.length) return null;
  const t = require('../core/lang').for(chatId);
  const one = (o) => {
    const id = [o.orderId ? 'Order ' + o.orderId : null, o.salesOrder ? 'SO ' + o.salesOrder : null].filter(Boolean).join(' · ');
    const stage = t(o.stage, STAGE_HI[o.stage] || o.stage);
    const bits = [stage + (o.on ? ' ' + o.on : ''), o.invoiceNo ? 'bill ' + o.invoiceNo : null, o.dispatchedInDays != null ? t(`dispatched ${o.dispatchedInDays} day(s) after the order`, `order ke ${o.dispatchedInDays} din baad dispatch hua`) : null].filter(Boolean);
    const when = o.whenItReaches ? '\n   ' + t(o.whenItReaches, o.whenItReaches.replace(/not dispatched yet/, 'abhi dispatch nahi hua').replace(/once dispatched it takes about (\d+) day\(s\) to reach \(portal transit days\)/, 'dispatch ke baad lagbhag $1 din mein pahunchega').replace(/the customer gets a message the moment it is dispatched/, 'dispatch hote hi aapko message aayega').replace(/on its way — the portal gives (\d+) day\(s\) to reach/, 'raaste mein hai — lagbhag $1 din mein pahunchega').replace(/on its way/, 'raaste mein hai')) : '';
    return `• ${id}${o.date ? ' (' + o.date + ')' : ''} — ${bits.join(', ')}${when}`;
  };
  return t('Your orders:\n', 'Aapke orders ka status:\n') + list.slice(0, 5).map(one).join('\n');
}

// Which session of a chat has had its long memory (core/memory) put in front of it.
const memoryShown = new Map();
async function handle({ bot, chatId, phone, customer, text, message }) {
  const said = String(text || '').trim();
  if (!said) return { handled: false, reply: null };
  // ORCHESTRATION (agent/orchestrator): which specialists' tools this message needs, asked while the rest is gathered.
  const orch = require('./orchestrator');
  orch.startTurn(chatId);
  const routeP = orch.route({ chatId, said: message && typeof message.body === 'string' && message.body.trim() ? message.body : said, message }).catch(() => null);
  // Their own words, not the notes in front of them.
  const fresh = freshOnGreeting(chatId, message && typeof message.body === 'string' ? message.body : said);
  // A "hi": the conversation before it is written down as an episode first, so this fresh one remembers it (core/memory).
  if (fresh) await require('../core/memory').episodes.onGreeting(require('../core/memory').keyFor(chatId, phone));
  // EARLIER CONVERSATIONS AND THIS CUSTOMER'S PROFILE (core/memory, founder 17 Dec): long memory beside the session's own.
  // Once per session (its thread): every message stays in the thread, so the block sent on every turn would sit in the
  // window twenty times over.
  const thread = threadOf(chatId);
  const remembered = memoryShown.get(chatId) === thread ? '' : await require('../core/memory').block(chatId, { phone, said });
  if (remembered) {
    memoryShown.set(chatId, thread);
    if (memoryShown.size > 5000) memoryShown.delete(memoryShown.keys().next().value);
  }
  // What the bot has been taught (core/learning): the words in this message, the lessons.
  const learned = (await require('../core/convo/live').contextBlock(chatId)) + require('../core/convo/live').askPersonRule() + (await require('../core/learning').promptBlock(said).catch(() => ''));
  // A SERIAL NUMBER FROM THE OPTIONS LIST JUST SHOWN (founder, 19 Oct;
  // core/partOptions): read as that part — never as a quantity.
  const own = message && typeof message.body === 'string' ? message.body : said;
  const picked = /^\s*(no\.?|option|s\.?\s?no\.?)?\s*\d{1,2}\s*(wala|wali)?[.)\s]*$/i.test(own) ? require('../core/partOptions').pick(chatId, own) : null;
  let pickNote = '';
  if (picked) {
    require('../core/partOptions').clear(chatId);
    pickNote = `[Their "${own.trim()}" is the serial number from the options list just shown: part ${picked}. It is NOT a quantity. check_stock_and_price on ${picked}, say it back in one line, and ask how many pieces.]\n`;
  }
  // IN A GROUP, THE GROUP'S CONVERSATION SO FAR (core/groupContext; founder, 29 Oct).
  const group = await require('../core/groupContext').longBlock(chatId, own) + require('../core/groupMemory').forTurn(chatId);
  const late = message && message._resumed ? '[THIS MESSAGE WAITED FOR OUR PERSON and is answered late (founder, 6 Nov): our team may have answered meanwhile — read the group conversation above. It is NOT a yes to any earlier question of yours: book, place, confirm or punch nothing from it. If they seem to agree to something, ask them once, plainly.]\n' : '';
  // ONE TEAM (founder, 11 Nov): a message that waited for our salesperson, with what they already told this customer.
  const team =
    message && message._teamSaid
      ? `[THIS MESSAGE WAITED FOR OUR SALESPERSON. YOU AND THEY ARE ONE TEAM. They already told this customer:\n${message._teamSaid}\nThat stands: do not repeat it, contradict it, or do again what they promised (no second price, order, bill or "I will check"). ${message._open ? 'Answer only what is still open: ' + message._open + '.' : 'Answer only what they have not covered.'} It is NOT a yes to any earlier question of yours: book, place, confirm or punch nothing from it. Never say you are a bot taking over or that our person went quiet.]\n`
      : '';
  const route = await routeP;
  return await run({ bot, chatId, phone, customer, message, route }, { messages: [{ role: 'user', content: remembered + group + late + team + learned + pickNote + said }] }, 'turn');
}

// THE SPECIALIST HAS ANSWERED.
//
// Puts his words back into the paused conversation, exactly where it stopped,
// and lets the model write the customer's reply from them. Called by
// core/escalation when a reply lands on a question the agent raised.
//
// -> true when the customer was answered, false when this thread could not be
// resumed — in which case escalation answers the old way and the customer is
// not left with nothing.
async function resume({ bot, chatId, phone, answer, timedOut }) {
  if (!enabled() || !chatId) return false;
  const said = String(answer || '').trim();
  // No words is only a resume when the wait itself has run out: the tool
  // then tells the model nothing came back, and the model writes what the
  // customer hears — instead of the old fixed "could not confirm" line.
  if (!said && !timedOut) return false;

  const res = await run({ bot, chatId, phone, customer: null }, new Command({ resume: { answer: said } }), 'resume');
  if (!res.handled) return false;

  // NO REPLY IS A FAILURE HERE, not a deliberate silence.
  //
  // On an ordinary turn "nothing to add" is often right, because a tool has
  // already messaged the customer. Not on a resume: this customer was told a
  // specialist was looking, and they are owed an answer. Returning true with
  // nothing to send would make core/escalation skip its own reply too, and
  // the customer would wait for ever. So this hands the answer back and lets
  // escalation deliver it the old way.
  if (!res.reply) {
    store.log('agent', chatId + ' resumed but produced no reply — escalation will answer instead');
    return false;
  }

  try {
    const id = await bot.transport.sendToChat(chatId, res.reply);
    // In the chat's own history like any other reply: the template path can
    // see it, a swipe-reply onto it can be read, and the next catch-up does
    // not repeat it back to the agent as news.
    if (typeof bot.recordOutgoing === 'function') bot.recordOutgoing(chatId, id, res.reply);
    require('./incoming').markSeen(chatId);
  } catch (e) {
    store.log('agent', 'could not deliver the resumed reply: ' + String((e && e.message) || e).slice(0, 80));
    return false;
  }
  // WHAT WAS JUST LEARNED, KEPT.
  //
  // core/escalation already files the specialist's answer with the knowledge
  // base, which decides for itself whether it is general or belongs to this
  // customer alone. Nothing is duplicated here; this only notes that the loop
  // closed, so the log reads as one story.
  store.log('agent', `${chatId} answered from the specialist's reply`);
  return true;
}

// A TURN THE CUSTOMER DID NOT START — the specialist answering after the
// conversation had already stopped waiting for him (the wait ran out, or a
// restart lost the pause). The news goes in as a note, the model writes the
// customer's reply, and it is delivered and recorded like any other.
//
// -> true when the customer was answered.
async function followUp({ bot, chatId, phone, note }) {
  if (!enabled() || !chatId || !note) return false;
  const res = await run({ bot, chatId, phone, customer: null }, { messages: [{ role: 'user', content: String(note) }] }, 'follow-up');
  if (!res.handled || !res.reply) return false;
  try {
    const id = await bot.transport.sendToChat(chatId, res.reply);
    if (typeof bot.recordOutgoing === 'function') bot.recordOutgoing(chatId, id, res.reply);
    require('./incoming').markSeen(chatId);
    return true;
  } catch (e) {
    store.log('agent', 'could not deliver the follow-up: ' + String((e && e.message) || e).slice(0, 80));
    return false;
  }
}

// The last time the model could not run, and why (null once it runs again).
let lastFailure = null;
// The model could not run AT ALL — out of credit, quota, key — as opposed to
// one turn that failed. Kept for the customers' agent and the staff agent alike.
const DOWN = /\b(402|429|401|403)\b|credits? (are )?depleted|RESOURCE_EXHAUSTED|quota|billing|API key/i;
function noteFailure(msg) {
  lastFailure = { at: Date.now(), message: String(msg || '').slice(0, 300), down: DOWN.test(String(msg || '')) };
}
// Down in the last 10 minutes, and nothing has run since.
function modelDown() {
  return Boolean(lastFailure && lastFailure.down && Date.now() - lastFailure.at < 10 * 60 * 1000);
}

async function run(who, input, what, opts = {}) {
  const started = Date.now();
  let out = null;
  try {
    // ONE DEADLINE PER TURN, and only so many turns at once on this box
    // (QA review, 7 Oct): no deadline existed, and every chat ran in parallel.
    out = await require('../core/limiter').run('agent', config.agent.maxConcurrent, () =>
      require('../core/turnDeadline').run(config.agent.turnTimeoutMs, () => build().invoke(input, { ...configFor({ ...who }), signal: AbortSignal.timeout(config.agent.turnTimeoutMs) }), {
        say: who && who.bot && who.chatId ? async (text) => { const id = await who.bot.transport.sendToChat(who.chatId, text); if (typeof who.bot.recordOutgoing === 'function') who.bot.recordOutgoing(who.chatId, id, text); } : null,
        lang: require('../core/lang').of(who && who.chatId),
      }),
      { maxWaitMs: config.agent.queueWaitMs, what: 'AI turn' },
    );
  } catch (e) {
    const msg = String((e && e.message) || e);
    store.log('agent', what + ' failed: ' + msg.slice(0, 140));
    require('../core/metrics').record('agent_turn', { chat: who.chatId, what, ms: Date.now() - started, outcome: /abort|timeout/i.test(msg) ? 'timeout' : 'failed' });
    // Why, kept: "the model could not run at all" (credits, quota, key) is a
    // different thing from one bad turn — customerBot tells the admins once
    // and answers greetings itself instead of sending each to a person.
    noteFailure(msg);
    return { handled: false, reply: null, paused: false };
  }
  lastFailure = null;

  const messages = (out && out.messages) || [];
  const calls = messages.filter((m) => (m.getType ? m.getType() : '') === 'tool').map((m) => m.name);
  // The router's pick against the tools this turn really used (agent/orchestrator, shadow or on).
  if (who.route) {
    let lastHuman = -1;
    messages.forEach((m, i) => { if ((m.getType ? m.getType() : '') === 'human') lastHuman = i; });
    const used = [...new Set(messages.slice(lastHuman + 1).filter((m) => (m.getType ? m.getType() : '') === 'tool').map((m) => m.name))];
    require('./orchestrator').record({ chatId: who.chatId, route: who.route, used, allCount: TOOLS.length });
  }

  const stop = pausedAt(out);
  markPaused(who.chatId, Boolean(stop));
  const metric = (outcome) => require('../core/metrics').record('agent_turn', { chat: who.chatId, what, ms: Date.now() - started, tools: calls.length, outcome });
  if (stop) {
    metric('paused');
    store.log(
      'agent',
      `${who.chatId} ${Date.now() - started}ms, PAUSED for the specialist (#${stop.escalationId || '?'}), tools: ${calls.join(' > ') || 'none'}`,
    );
    // The holding line the MODEL wrote when it called ask_a_person. The
    // caller sends it; the model is not running any more to send it itself.
    return {
      handled: true,
      reply: null,
      paused: true,
      escalationId: stop.escalationId || null,
      holding: notedNotMissing(stop.tellCustomer) || null,
    };
  }

  // The LAST message is usually the reply, but not always: when the final
  // tool call is the whole answer the model sometimes adds nothing after it.
  // So walk back to the last AI message that actually carries words, rather
  // than reading messages[length-1] and getting an empty string.
  let reply = '';
  for (let i = messages.length - 1; i >= 0 && !reply; i--) {
    const m = messages[i];
    if ((m.getType ? m.getType() : '') !== 'ai') continue;
    reply = textOf(m);
  }

  store.log('agent', `${who.chatId} ${Date.now() - started}ms, tools: ${calls.length ? calls.join(' > ') : 'none'}`);
  // THE REPLY IS CHECKED BEFORE IT IS SENT (see firstViolation). A reply
  // that fails gets ONE rewrite, told exactly what was wrong (QA review,
  // 7 Oct: every trip used to end in a fixed line or a person); the rewrite
  // is checked the same way, and a second failure falls back as before.
  const bad = await checkReply(reply, messages, who);
  if (bad) {
    metric('guard:' + bad.kind);
    store.log('agent', `${who.chatId} reply NOT sent — ${bad.log}: "${reply.slice(0, 100)}"`);
    require('./lessons').record(bad.kind, who.chatId, reply, bad.lesson);
    // IN A GROUP, CORRECT OVER QUICK (founder, 28 Oct, "Test whapi 2" report:
    // "send all response very fact full even it take 2-3 min"): up to three
    // checked rewrites inside a three-minute budget; one, as before, elsewhere.
    const tries = opts.repairs || 0;
    const firstAt = opts.firstAt || started;
    const maxTries = GROUP_CHAT(who.chatId) ? 3 : 1;
    if (config.agent.repair && tries < maxTries && Date.now() - firstAt < 170000) {
      const note = `${REPAIR_MARK} your last reply was NOT sent to the customer, because ${bad.fix}. Write the reply to them again, correctly — they have not seen the one that was stopped. Do not mention this note.]`;
      const again = await run(who, { messages: [{ role: 'user', content: note }] }, what + ' (rewrite)', { repaired: true, repairs: tries + 1, firstAt });
      store.log('agent', `${who.chatId} rewrite after ${bad.kind}: ${again.handled ? (again.paused ? 'paused for the specialist' : 'sent') : 'failed again — fallback answers'}`);
      // AN ORDER STATUS IS ALWAYS ANSWERED (founder, 23 Oct: "bot must reply of
      // order status" — M/S BHAVNA SPARE PARTS' "kab tak aayega maal?" went to
      // a person after two stopped replies, though the status was in hand).
      // The facts order_status just read, in plain words, with nothing added.
      if (!again.handled && calls.includes('order_status')) {
        const plain = statusFromFacts(messages, who.chatId);
        if (plain) {
          store.log('agent', `${who.chatId} order status answered from the portal facts after two stopped replies`);
          return { handled: true, reply: plain, paused: false };
        }
      }
      // NEVER THE GENERIC LINE WHEN THE TOOLS HAVE THE ANSWER (founder, 28 Oct):
      // the cart or parts exactly as the tool built them, or the line the tool
      // said to send — checked facts, nothing added.
      if (!again.handled && tries === 0) {
        const own = factsReply(messages);
        if (own) {
          store.log('agent', `${who.chatId} answered with the tools' own words after the stopped replies`);
          return { handled: true, reply: own, paused: false };
        }
      }
      return again;
    }
    return { handled: false, reply: null, paused: false };
  }

  // SILENCE, LOOKED AT ONCE MORE (founder, 5 Nov; live, 3 Nov: "we need person to answer, not bot" got
  // nothing from anyone). Only real words, and the model decides again: no new reading of the words here.
  // The bot itself just sent them something this turn (core/optionCard): the silence is right.
  const alreadySent = messages.some((m) => (m.getType ? m.getType() : '') === 'tool' && String(m.content || '').includes('"optionsAlreadySent":true'));
  if (!opts.silenceChecked && !alreadySent && secondLookAtSilence(reply, who)) {
    store.log('agent', `${who.chatId} chose to send nothing: looking once more`);
    metric('silence_checked');
    const again = await run(who, { messages: [{ role: 'user', content: SILENCE_NOTE }] }, what + ' (second look)', { repaired: true, repairs: opts.repairs || 0, firstAt: opts.firstAt || started, silenceChecked: true });
    return again;
  }

  // "(no reply)": the model decided there is nothing to say — a reaction taken
  // back, a sticker after the deal. Handled, and nothing is sent.
  if (/^[\s*_~(]*no reply[\s*_~).]*$/i.test(reply)) {
    metric('silent');
    return { handled: true, reply: null, paused: false };
  }
  metric(reply ? 'replied' : 'silent');
  return { handled: true, reply: reply || null, paused: false };
}

const NO_REPLY = /^[\s*_~(]*no reply[\s*_~).]*$/i;
// Their own words only: not a thanks, not a sticker or a reaction as we describe them, not a follow-up of ours.
function secondLookAtSilence(reply, who) {
  if (reply && !NO_REPLY.test(reply)) return false;
  const m = who && who.message;
  const said = String((m && typeof m === 'object' ? m.body : m) || '').trim();
  if (!said || said.startsWith('[')) return false;
  if (!require('../core/convo/live').isLive('askperson')) return false;
  return !require('../core/takeover')._ackByList(said);
}

// The note a rewrite starts with. It is not the customer speaking: the turn
// it belongs to began with their last real message (see thisTurnStart).
const REPAIR_MARK = '[Check before sending:';
const alreadyPostedTo = (chatId, reply) => require('../core/repeatReply').same(chatId, reply);
const SILENCE_NOTE = `${REPAIR_MARK} you chose to send nothing to this message. If they asked for a person, said nobody is answering, or asked the shop for something you cannot do yourself: call ask_my_agent now, then tell them in one short line that the team has it. If you can answer it yourself with your tools, answer it. A message meant for one of our people by name, talk between their own people, or a plain thanks: reply exactly (no reply).]`;
const isRepairNote = (m) => (m.getType ? m.getType() : '') === 'human' && textOf(m).startsWith(REPAIR_MARK);

// THE REPLY CHECK. For the customers the model decides for (core/agentic),
// a second model call checks the reply against what the tools did this turn
// (agent/verifier — founder, 9 Oct: "AI checks replies"); the patterns below
// run only when that check cannot be made. Everyone else: the patterns.
// The checker's "theyWrote": the chat before as background, then this message's own words last and named as the
// question (lastOf keeps the end). No message object: the turn's text as before.
function askedNow(full, message) {
  const own = message && typeof message === 'object' ? String(message.body || '').trim() : '';
  const lines = message && Array.isArray(message._photoLines) ? message._photoLines.map((l) => String((l && (l.item || l.text)) || '').trim()).filter(Boolean) : [];
  const now = [own, lines.length ? 'Read from their photo: ' + lines.join(', ') : ''].filter(Boolean).join('\n');
  if (!now) return full;
  return `EARLIER IN THE CHAT (background only — NOT what they are asking now):\n${String(full || '').slice(-2200)}\n\nWHAT THEY ASK NOW (this message — the reply must answer this):\n${now}`;
}

// -> the same shape as firstViolation.
async function checkReply(reply, messages, who) {
  // EVERY CUSTOMER REPLY (founder, 13 Oct: "agent only reply 100% confirm
  // reply, never say false thing") — no longer only the numbers on the
  // agentic trial. Passing it, the reply still goes through the patterns
  // below: two nets, not one.
  if (reply) {
    let start = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if ((messages[i].getType ? messages[i].getType() : '') === 'human' && !isRepairNote(messages[i])) {
        start = i;
        break;
      }
    }
    const tools = messages.slice(start).filter((x) => (x.getType ? x.getType() : '') === 'tool').map(textOf);
    // WHAT THEY ASK NOW, APART FROM THE CHAT BEFORE IT (founder, 12 Nov: "check samrat group here customer ask for part
    // but bot give wrong answer"; live, Samrat Motors 11:42: "16100m76m00" was answered right, the check read the group's
    // earlier "Disc pad 55R original" as the question and stopped it, and the rewrite answered 55810M55R01 instead).
    const theyWrote = askedNow(messages[start] ? textOf(messages[start]) : '', who && who.message);
    const v = await require('./verifier').check(reply, { theyWrote, toolResults: [...tools, memory.cartNote(who.chatId) || '', require('./verifier').earlier(who.chatId) || ''] });
    if (v && !v.ok) return { kind: 'ai_check', log: 'the reply check says: ' + v.problem, lesson: v.problem, fix: `${v.problem} — say only what the tools did and gave` };
  }
  return firstViolation(reply, messages, who.chatId);
}

// EVERY REPLY, CHECKED. -> null, or { kind, log, lesson, fix } for the first
// thing wrong: a price, a request or an id no tool gave; something "sent for
// approval", "under approval", "created", "with a person" or "placed" that is
// not. A guard like these can only lose a reply, never produce a wrong one.
// A sentence with an amount and a word for what is owed ("baaki", "due", "balance", "pending", "bakaya", "outstanding",
// "settle") -> true. A part's price, MRP or rate in a sentence of its own is not one.
const DUE_WORD = /\b(baaki|baki|bakaya|due|balance|pending|outstanding|udhaar|udhar|clear\s+hona|settle)\b/i;
const AMOUNT = /(₹|\bRs\.?)\s?\d[\d,]*(\.\d+)?/i;
function dueAmountSaid(reply) {
  return String(reply || '')
    .split(/(?<=[.!?।])\s+|\n/)
    .some((x) => AMOUNT.test(x) && DUE_WORD.test(x) && !/\b(MRP|rate|price|discount|dam|daam)\b/i.test(x));
}

function firstViolation(reply, messages, chatId) {
  // THE SAME MESSAGE AGAIN, WORD FOR WORD (founder, 14 Nov; live, Kalra Motor 16:57: "Send available items" got the list
  // already posted a minute before, which the group's repeat filter then held back: they got nothing at all).
  if (alreadyPostedTo(chatId, reply))
    return { kind: 'repeat', log: 'it is word for word what this chat was sent moments ago', lesson: 'never answer with the message they already have', fix: require('../core/repeatReply').FIX + ' (confirm_order for the parts in stock)' };
  // NO DUE AMOUNT TO A CUSTOMER (founder, 28 Nov: "why it give due balnce as i said not to tell customer" — NOIDA
  // BODY PARTS' group got "Total due ₹72,150.41 … ₹34,370.41 ka balance clear hona baaki hai"). A sentence that names
  // a balance, a due or what is pending AND carries an amount is never sent; a part's price is not one.
  if (!require('../core/dueShare').toCustomers() && dueAmountSaid(reply))
    return { kind: 'due_amount', log: 'it tells the customer an amount due / a balance', lesson: 'a customer never hears what is due', fix: 'it tells the customer an amount that is due, pending or their balance. Never say any due, balance, total or cheque amount to a customer — say only that an earlier payment is pending and the QR is sent, and that our accounts team will share the details' };
  // 25 Sep: "5 x ₹310 = ₹1,550" — a total the prompt forbids, from no tool.
  const invented = inventedMoney(reply, messages, memory.cartNote(chatId));
  if (invented.length)
    return { kind: 'invented_money', log: `it states ${invented.join(', ')}, which no tool gave it`, lesson: 'no tool gave ' + invented.join(', '), fix: `it states ${invented.join(', ')} — a figure no tool gave you. Quote prices exactly as the tools returned them, never a total or a sum you worked out` };
  // 25 Sep: "request Sales Head ke paas approval ke liye chali gayi hai" — nothing was filed.
  if (claimsSentForApproval(reply) && !approvalThisTurn(messages))
    return { kind: 'false_approval', log: 'it says something went for approval, and no tool sent anything', lesson: 'nothing was sent', fix: 'it says something was sent for approval, and nothing was. Say that only after a tool has really sent it' };
  // 1 Oct: "request approval mein hai" while the form still waited for a photo.
  if (claimsAccountPending(reply) && !approvalThisTurn(messages) && !accountFiled(chatId))
    return { kind: 'account_pending', log: 'it says their account is under approval, and none is', lesson: 'no request was filed', fix: 'it says their account is under approval, and no request was filed. Say only what the account form tool reported' };
  // 3 Oct: "Account ban gaya hai sir" — nothing was created.
  if (claimsAccountCreated(reply) && !accountExistsInContext(messages))
    return { kind: 'account_created', log: 'it says an account is created, and no tool created or found one', lesson: 'no tool created or found an account', fix: 'it says an account was created, and no tool created or found one' };
  // 3 Oct: ~40 "senior se confirm karke batata hoon" that nobody was asked.
  if (claimsHandoff(reply) && !handoffThisTurn(messages) && !openQuestionFor(chatId))
    return { kind: 'false_handoff', log: 'it says a person will check, and nobody was asked', lesson: 'nobody was asked', fix: 'it says a person will check, and nobody was asked. Answer from what the tools gave you, or call ask_a_person if a person really must check' };
  // 25 Sep: "Order place ho gaya hai ji" — it sat in the cart.
  if (claimsOrderPlaced(reply) && !orderPlacedInContext(messages))
    return { kind: 'false_order', log: 'it says an order was placed, and no tool placed one', lesson: 'no order was placed', fix: 'it says an order was placed, and no tool placed one. An order is placed only by confirm_order, after their clear yes' };
  // 15 Oct, live, ENDLESS CAR-CREATION: "abhi ke liye portal par MRP hi show
  // ho raha hai" — our systems are never named to a customer (founder: "why
  // you are using word portal").
  // 31 Oct, Orix group: "hamare portal aur catalogue par nahi mila" — a part
  // we could not find is noted and confirmed, never "not found there".
  if (NOT_FOUND_WHERE.test(String(reply || '')))
    return { kind: 'not_found_where', log: 'it tells a customer where a part was not found', lesson: 'a part not found is noted, never "not found"', fix: 'it tells the customer the part was not found in our portal / catalogue / website. Never say where you looked or that it was not there — say it is noted: "<part> note kar liya hai ji — confirm karke batata hoon"' };
  // 3 Nov, Kalra Motor group: "kuch parts ke rates cost se thode kam pad rahe hain".
  if (require('../core/teamNames').COST_TALK.test(String(reply || '')))
    return { kind: 'cost_talk', log: 'it tells a customer about our cost or the loss', lesson: 'our cost and loss billing are never told to a customer', fix: 'it tells the customer about our cost or loss billing. A customer never hears this — say only that the team is doing a final check and the order number comes here: "hamari team final check kar rahi hai, order number yahin aayega"' };
  if (BACKEND_WORDS.test(String(reply || '')))
    return { kind: 'backend_word', log: 'it names our internal systems to a customer', lesson: 'portal / Odoo / server are never named to a customer', fix: 'it names our internal systems (portal, dealer portal, Odoo, server, backend, API, database). A customer never hears these — say what it means for them instead: "aapke account pe", "hamare stock mein", "MRP rate", "hamari team"' };
  // 1 Oct: "(Request ID: ACQ-84920)" — no such request, no such shape.
  const fakeIds = inventedIds(reply, messages, chatId);
  if (fakeIds.length)
    return { kind: 'invented_id', log: `it gives ${fakeIds.join(', ')}, which no tool gave it`, lesson: fakeIds.join(', ') + ' does not exist', fix: `it gives ${fakeIds.join(', ')} — an id no tool gave you. Never make up a request or order number` };
  return null;
}

// "hamare portal aur catalogue par nahi mila", "website pe nahi mila".
const NOT_FOUND_WHERE =
  /(?:hamare\s+|hamari\s+|our\s+)?(?:(?:dealer\s*)?portal|catalog(?:ue)?|website|system|stock\s*list)(?:\s*(?:aur|ya|and|or|,)\s*(?:(?:dealer\s*)?portal|catalog(?:ue)?|website|system|stock\s*list))*\s*(?:par|pe|pr|me|mein|main|mai|on|in)?\s*(?:bhi\s+)?(?:nahi|nahin|nhi|not)\s*(?:mila|mile|mil\s*raha|hai|found|available)/i;
// The holding line goes out unchecked (the model is paused), so the words are
// changed here instead: "X hamare portal pe nahi mila" -> "X note kar liya hai".
function notedNotMissing(text) {
  if (!text) return text;
  return String(text).replace(new RegExp(NOT_FOUND_WHERE.source, 'gi'), 'note kar liya hai');
}
const BACKEND_WORDS = /\b(?:dealer\s*)?portal\b|\bodoo\b|\bbackend\b|\bserver\b|\bdatabase\b|\bAPI\b/i;

// "approval ke liye bhej diya", "request Sales Head ke paas chali gayi",
// "sent for approval", "forwarded to the Sales Head for approval".
const APPROVAL_SENT =
  /(approv\w*|sales\s*head|jain\s*sir|prateek|arun\s*sir).{0,60}(bhej\s*di|bhej\s*diya|bhej\s*dia|chali\s*gayi|chala\s*gaya|chali\s*gai|pahunch|sent|forwarded|submitted)|(bhej\s*di|bhej\s*diya|sent|forwarded|submitted).{0,40}(for\s+approval|approval\s+ke\s+liye|sales\s*head)/i;
function claimsSentForApproval(reply) {
  return APPROVAL_SENT.test(String(reply || ''));
}
// A tool in the CURRENT turn — after the last thing the customer said — that
// actually filed a request.
function approvalThisTurn(messages) {
  const list = messages || [];
  let start = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if ((list[i].getType ? list[i].getType() : '') === 'human' && !isRepairNote(list[i])) {
      start = i + 1;
      break;
    }
  }
  for (let i = start; i < list.length; i++) {
    const m = list[i];
    if ((m.getType ? m.getType() : '') !== 'tool') continue;
    const text = textOf(m);
    if (/"sentForApproval"\s*:\s*true|"sentToAccountant"\s*:\s*true|"paymentDue"\s*:\s*true|"requestId"\s*:\s*"(WA|ORD|DSC|PAY)-|"done"\s*:\s*"sent_for_review"/.test(text)) return true;
  }
  return false;
}

// "senior se confirm karke batata hoon", "kisi se check karwa ke batata hoon",
// "sales team ko bhej di, call kar lenge", "our specialist will confirm".
const HANDOFF =
  /(senior|specialist|team|kisi|sales\s*head)\s*(se|ko)?\s*(confirm|check|pooch|puch)\w*\s*(kar|karwa)\w*|check\s*karwa\w*\s*(ke|kar)|(sales\s*)?team\s*(ko)?\s*(bhej|bata|bol)\s*(di|diya|dia|deta|raha)|(call|contact)\s*kar\s*(lenge|lega|legi|denge|lengi)|(team|specialist|someone|person)\s+will\s+(check|confirm|call|get\s+back|contact)|get\s+(someone|this)\s+(to\s+)?check|passing\s+this\s+to\s+(our\s+)?team|will\s+(get\s+back|confirm\s+shortly)/i;
function claimsHandoff(reply) {
  return HANDOFF.test(String(reply || ''));
}
function handoffThisTurn(messages) {
  return toolsThisTurn(messages).some((t) => /"asked"\s*:\s*true|"alreadyOpen"|"escalationId"|"paused"\s*:\s*true/.test(t));
}
function openQuestionFor(chatId) {
  try {
    const open = store.load().escalationsOpen || {};
    return Object.values(open).some((e) => e && e.chatId === chatId && !e.timedOut);
  } catch (_) {
    return true; // cannot tell: never block on a failed lookup
  }
}
// "order place ho gaya", "punch ho gaya", "order laga diya", "order has been placed".
const ORDER_PLACED =
  /order\s*(place|punch|laga|lag|book)\s*(ho\s*)?(gaya|gayi|diya|di|kar\s*diya)|punch\s*(ho\s*)?(gaya|kar\s*diya)|order\s+(has\s+been\s+|was\s+|is\s+)?(placed|punched|booked)/i;
function claimsOrderPlaced(reply) {
  return ORDER_PLACED.test(String(reply || ''));
}
// Any tool in what the model can see that placed, booked or found a placed
// order (an order status read counts: then the order really is placed).
// An order really exists in what the tools said: placed, sent for approval,
// booked, or read back from the portal (order_status). NOT any "status": — a
// stock check carries one on every line (7 Oct, QA: that made this guard
// pass after any stock check, so "order lag gaya" went out unchecked).
function orderPlacedInContext(messages) {
  return (messages || []).some(
    (m) => (m.getType ? m.getType() : '') === 'tool' && /"placed"\s*:\s*true|"orderNumber"\s*:\s*"?\w|"soNumber"|"sentForApproval"\s*:\s*true|"accepted"\s*:\s*true|"booked"\s*:\s*true|"salesOrder"\s*:|"portalOrderId"\s*:\s*"?\w|"orders"\s*:\s*\[\s*\{/.test(textOf(m)),
  );
}
function toolsThisTurn(messages) {
  const list = messages || [];
  let start = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if ((list[i].getType ? list[i].getType() : '') === 'human' && !isRepairNote(list[i])) {
      start = i + 1;
      break;
    }
  }
  return list.slice(start).filter((m) => (m.getType ? m.getType() : '') === 'tool').map(textOf);
}

// "account approval mein hai", "under approval", "create hone ki process mein
// hai" — said about their ACCOUNT, as a thing already happening. ("Approval ke
// baad khulega" is the future and true while the form is open, so it passes.) (An order waiting on approval is said
// in other words, and is not judged here.)
const ACCOUNT_PENDING =
  /(approval\s*(mein|me|main|pe|par)\s*(hai|h|he)\b|under\s+approval|pending\s+(for\s+)?approval|awaiting\s+approval|approval\s+pending|process\s+(mein|me|main)\s+(hai|h)\b|create\s+hone\s+ki\s+process)/i;
const ABOUT_ACCOUNT = /\b(account|khata|registration|register|request\s*id)\b/i;
function claimsAccountPending(reply) {
  const s = String(reply || '');
  return ACCOUNT_PENDING.test(s) && ABOUT_ACCOUNT.test(s);
}

// "Account ban gaya hai sir" — an account said to EXIST. 3 Oct, live, Arun
// Sir: his form for GUPTA MOTOR PARTS had timed out forty hours earlier, his
// "Retailer" reached no form at all, and this is what came back. Nothing had
// been created; the customer is still not on the portal, and nobody chased it
// because the desk had said it was done. "Approval ke baad ban jayega" is the
// future and still passes.
const ACCOUNT_CREATED =
  /((ban|bana|banaa)\s*(gaya|gayi|diya|di|liya)\b|create\s*(ho\s*gaya|kar\s*diya|ho\s*gayi)|khul\s*(gaya|gayi)\b|register\s*(ho\s*gaya|kar\s*diya)\b|(is|has\s+been)\s+(created|opened|registered)\b|account\s+is\s+(ready|active|live)\b)/i;
function claimsAccountCreated(reply) {
  const s = String(reply || '');
  return ACCOUNT_CREATED.test(s) && ABOUT_ACCOUNT.test(s);
}
// A tool in this turn that actually opened one, or found it already open.
function accountExistsInContext(messages) {
  return toolsThisTurn(messages).some((text) =>
    /"created"\s*:\s*true|"accountId"\s*:\s*"?\d|"account_id"\s*:\s*"?\d|"registered"\s*:\s*true|"alreadyRegistered"\s*:\s*true|"buyerId"\s*:\s*"?\d/.test(text),
  );
}
function accountFiled(chatId) {
  try {
    return Boolean(chatId && require('../core/customerCreate').parkedFor(chatId));
  } catch (_) {
    return true; // cannot tell: never block on a failed lookup
  }
}

// Reference ids in a reply: our own kinds (WA-, ORD-, DSC-, PAY-) and the
// shapes a model invents for them (ACQ-84920, REQ-1234, Ref: AB12345), and
// any code written right after "request id" / "ref" / "ticket".
const ID_KNOWN_KIND = /\b(?:WA|ORD|DSC|PAY|ACQ|REQ|REF|TKT|TCK|APP|APR|CUS|ACC)-[A-Z0-9]*\d[A-Z0-9]*\b/gi;
const ID_AFTER_WORD = /\b(?:request|req|ref|reference|ticket|application|approval)\s*(?:id|no\.?|number|#)?\s*[:#-]?\s*\(?\s*([A-Z]{1,6}[-/]?[A-Z0-9]*\d[A-Z0-9-]*)/gi;
function inventedIds(reply, messages, chatId) {
  const text = String(reply || '');
  const found = new Set();
  for (const m of text.matchAll(ID_KNOWN_KIND)) found.add(m[0].toUpperCase());
  for (const m of text.matchAll(ID_AFTER_WORD)) found.add(m[1].toUpperCase());
  if (!found.size) return [];
  let known = '';
  for (const msg of messages || []) {
    if ((msg.getType ? msg.getType() : '') === 'tool') known += '\n' + textOf(msg);
  }
  try {
    const filed = chatId && require('../core/customerCreate').parkedFor(chatId);
    if (filed) known += '\n' + filed.requestId;
  } catch (_) {
    /* a lookup that fails only means fewer ids are vouched for */
  }
  const flat = known.toUpperCase().replace(/[\s-]/g, '');
  return [...found].filter((id) => !flat.includes(id.replace(/[\s-]/g, '')));
}

// Gemini returns content as parts when it feels like it.
// Money in a reply: "₹450", "Rs 1,050", "Rs.310", "MRP 599", "450 rupees",
// "INR 99". The numbers, with separators removed.
const MONEY = /(?:₹|\brs\.?|\binr\b|\bmrp\b(?:\s*(?:₹|rs\.?))?)\s*:?\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:\/-|rupees?\b|rs\b)/gi;
const norm = (n) => String(Number(String(n).replace(/,/g, '')));

// Every money figure in `reply` that appears in none of the tool results in
// this conversation, nor in the live cart. [] when the reply is clean.
function inventedMoney(reply, messages, cart) {
  const said = [];
  for (const m of String(reply || '').matchAll(MONEY)) said.push(norm(m[1] || m[2]));
  if (!said.length) return [];
  const known = new Set();
  const collect = (text) => {
    for (const n of String(text || '').match(/\d[\d,]*(?:\.\d+)?/g) || []) known.add(norm(n));
  };
  for (const msg of messages || []) {
    if ((msg.getType ? msg.getType() : '') === 'tool') collect(textOf(msg));
  }
  collect(cart);
  return [...new Set(said.filter((n) => !known.has(n)))];
}

function textOf(msg) {
  if (!msg) return '';
  const c = msg.content;
  if (typeof c === 'string') return c.trim();
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p && p.text) || '').join('').trim();
  return '';
}

const isGreetingOnly = (text) => GREETING_ONLY.test(String(text || ''));

module.exports = { _TOOLS: TOOLS, _secondLookAtSilence: secondLookAtSilence, _statusFromFacts: statusFromFacts, handle, resume, followUp, warmUp, enabled, isGreetingOnly, lastFailure: () => lastFailure, noteFailure, noteSuccess: () => { lastFailure = null; }, modelDown, TOOLS, _toolIndex: toolIndex, _threadOf: threadOf, _freshOnGreeting: freshOnGreeting, _markPaused: markPaused, _sessions: sessions, _build: build, _inventedMoney: inventedMoney, _claimsSentForApproval: claimsSentForApproval, _approvalThisTurn: approvalThisTurn, _inventedIds: inventedIds, _claimsAccountPending: claimsAccountPending, _claimsAccountCreated: claimsAccountCreated, _claimsHandoff: claimsHandoff, _claimsOrderPlaced: claimsOrderPlaced, _orderPlacedInContext: orderPlacedInContext, _firstViolation: firstViolation, _dueAmountSaid: dueAmountSaid, _notedNotMissing: notedNotMissing, _checkReply: checkReply, _askedNow: askedNow, _run: run, REPAIR_MARK, _setAgentForTests: (a) => { agent = a; builtWith = a ? memory.currentCheckpointer() : null; } };
