'use strict';
// THE MODULES GOING LIVE, ONE SWITCH AT A TIME (founder, 4 Nov: "make all module live"). Nothing here acts
// unless its name is in CONVERSATION_LIVE. Rollback: scripts/conv-live.sh off, and the bot is as it was.
//
//   quiet   a customer's message in a group is held while our person is answering that customer, and
//           the bot takes it up after CONVERSATION_HANDOVER_HOLD_MIN quiet minutes (Module 6)
//
//   context the model reads the group's open tasks, who is waiting, what this customer asked before, and
//           what the portal last said of their orders (Modules 3, 4 and 7). More words each turn, so
//           more Gemini credit: about 500 tokens a group message.
//
// EVERY DOUBT LETS THE BOT REPLY: a slow store, an error, no record. Silence is only for what is known:
// our person replied to this very customer, moments ago. A payment photo still goes on (as in a takeover),
// and a customer calling the bot or swiping on its message is answered at once.
const config = require('../../config');
const store = require('../../store');

const READ_MS = 1500;
const MIN = 60 * 1000;
let timer = null;

const liveList = () => String(process.env.CONVERSATION_LIVE || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
const isLive = (name) => liveList().includes(name);
const holdMs = () => config.conversationEngine.handoverHoldMin * MIN;
const groupOf = (chatId) => (/@whapi/.test(String(chatId || '')) ? String(chatId).replace(/^wag-/, '').replace(/@.*$/, '').replace(/\D/g, '') : null);
const within = (p) => Promise.race([p, new Promise((res) => setTimeout(() => res(null), READ_MS))]);

const defaults = () => {
  const engine = require('./engine');
  return { repo: engine._repository ? engine._repository() : null };
};

const isSender = (s, m) => {
  const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const me = ten(m.from);
  const name = String(m.profileName || '').trim();
  return s.pending.concat(s.replied_to).some((e) => (e.phone ? ten(e.phone) === me : Boolean(name) && e.by === name));
};

// -> true when this message waits for our person. Never throws.
async function holdForPerson(m, { repo = null, now = Date.now() } = {}) {
  try {
    if (!isLive('quiet') || !m || m._resumed) return false;
    const group = m.whapiGroup ? String(m.whapiGroup).replace(/\D/g, '') : groupOf(m.chatId);
    if (!group) return false;
    const gc = require('../groupCustomer');
    if (gc.isInternal(m.chatId) || !gc.get(m.chatId) || gc.isStaffNumber(m.from)) return false;
    if (gc.addressedToBot(m.body)) return false;
    const r = repo || defaults().repo;
    if (!r) return false;
    const list = await within(r.handoverStates('g:' + group));
    if (!list) return false;
    const s = list.find((x) => x.state === 'staff_engaged' && x.last_at && now - x.last_at <= holdMs() && isSender(x, m));
    if (!s) return false;
    // Swiped on the bot's own message: for the bot.
    if (m.contextId) {
      const q = await within(r.messageById('g:' + group, String(m.contextId)));
      if (q && q.dir === 'out' && q.sender_kind === 'bot') return false;
    }
    store.log('convo-live', `${m.chatId}: held for ${s.person || 'our person'}, who is answering this customer`);
    try {
      require('../conversation').record(m.chatId, 'customer', String(m.body || ''), m.profileName || m.from);
    } catch (_) {
      /* memory is a help */
    }
    return true;
  } catch (e) {
    store.log('convo-live', `not held, an error: ${String((e && e.message) || e).slice(0, 100)}`);
    return false;
  }
}

// OUR PERSON WENT QUIET: what waited is answered once, all of it together. A taken-over group is left to
// the person. A thanks needs nothing. Photos stay with the person: only their words can be replayed.
async function resumeQuiet(bot, { repo = null, now = Date.now() } = {}) {
  if (!isLive('quiet')) return 0;
  const r = repo || defaults().repo;
  if (!r || !r.handoverWaiting) return 0;
  const { planOf } = require('./handover');
  const takeover = require('../takeover');
  let done = 0;
  for (const s of await r.handoverWaiting(now - holdMs())) {
    const group = s.chat_key.startsWith('g:') ? s.chat_key.slice(2) : null;
    if (!group) continue;
    const chatId = `wag-${group}@whapi`;
    if (takeover.active(chatId)) continue;
    const plan = planOf(s);
    await r.saveHandoverState({ ...s, state: 'bot', person: null, since: null, last_at: null, pending: [], replied_to: [], staff_replies: [] });
    if (plan.action !== 'answer') continue;
    const words = s.pending.map((e) => String(e.text || '').trim()).filter(Boolean);
    if (!words.length) continue;
    const last = s.pending[s.pending.length - 1];
    await bot.handleMessage({ id: `resume-${now}-${group}`, from: last.phone || '', chatId, isGroup: true, whapiGroup: group, profileName: last.by, body: [...new Set(words)].join('\n'), hasMedia: false, type: 'text', mediaType: 'text', _resumed: true });
    store.log('convo-live', `${chatId}: our person went quiet, ${words.length} waiting message(s) answered`);
    done++;
  }
  return done;
}

// What the model is given in a group, kept short. Never quoted to anyone. Nothing on a failure.
const CONTEXT_CHARS = 1500;
async function contextBlock(chatId, { repo = null } = {}) {
  try {
    if (!isLive('context')) return '';
    const group = groupOf(chatId);
    if (!group) return '';
    const r = repo || defaults().repo;
    if (!r) return '';
    const builder = require('./contextBuilder');
    const c = await within(builder.build(r, { chatKey: 'g:' + group }));
    if (!c) return '';
    const text = builder.asPrompt(c, CONTEXT_CHARS);
    return text ? `[What this group is about, for you only: never quote it or say you have it. Stock, price and order status still come from your tools.]\n${text}\n[End]\n\n` : '';
  } catch (e) {
    store.log('convo-live', `no context: ${String((e && e.message) || e).slice(0, 100)}`);
    return '';
  }
}

function start(bot) {
  if (timer) return;
  timer = setInterval(() => resumeQuiet(bot).catch((e) => store.log('convo-live', `resume failed: ${String((e && e.message) || e).slice(0, 100)}`)), MIN);
  if (timer.unref) timer.unref();
}

module.exports = { isLive, liveList, holdForPerson, resumeQuiet, contextBlock, start };
