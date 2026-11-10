'use strict';
// A PROMISE IS KEPT (founder, 5 Nov; live, Kalra Motors: "Stock confirm karke batata hoon", nobody asked, and
// nothing ever came back). `promises` in CONVERSATION_LIVE.
//
// The bot's own words say it will confirm and come back. After CHECK_MS with nothing more said to them, the model
// looks again with its tools and tells them. Still nothing after RETRY_MS: the team is told, by the same enquiry
// any request for a person takes. Our person replying, the bot answering, or a person already asked closes it.
//
// These are the bot's words, not a customer's: reading a customer's message stays with the model. Our own groups
// and our own numbers are left out: staff lists have their own rounds. A taken-over chat is left to its person.
const store = require('../../store');

const MIN = 60 * 1000;
const CHECK_MS = 12 * MIN;
const RETRY_MS = 15 * MIN;
const PROMISE = /\b(confirm|check)\s*(kar|karke|krke|karwa)\s*(ke\s*)?(batat|bata\s*de|bhej)|\bcheck\s*kar\s*raha\b|\bconfirm\s*ho\s*raha\b|\bstock\s*confirm\b|\bthodi\s*der\s*(mein|me)\s*batat|\bwill\s*(confirm|check)\b/i;

const isPromise = (text) => PROMISE.test(String(text || ''));
const chatIdOf = (key) => (key.startsWith('g:') ? `wag-${key.slice(2)}@whapi` : `${key.slice(2)}@cloud`);
const on = () => require('./live').isLive('promises');

async function onOutgoing(r, row, { ours = false } = {}) {
  if (!on() || ours || !r.insertPromise || row.dir !== 'out' || row.sender_kind !== 'bot' || row.delivery === 'failed' || !isPromise(row.text)) return false;
  if (await r.openPromise(row.chat_key)) return false;
  await r.insertPromise({ msg_key: row.msg_key, chat_key: row.chat_key, text: String(row.text).slice(0, 500), at: row.at, next_at: row.at + CHECK_MS });
  return true;
}

const noteFor = (p) =>
  `[You told this customer you would confirm and come back, and nothing has gone to them since: "${String(p.text).slice(0, 200)}". Check it again now with your tools, and tell them what you find: the exact part, and whether it is in stock. If a tool still cannot answer, call ask_my_agent so the team has it, and tell them so in one line.]`;

async function tellTeam(bot, p, { chatId, phone }) {
  const gc = require('../groupCustomer');
  const c = chatId.includes('@whapi') ? gc.get(chatId) : require('../customers').known(phone);
  const customerAgent = require('../customerAgent');
  const own = c && c.buyerId ? await customerAgent.agentFor(c.buyerId, c.name).catch(() => null) : null;
  const to = own && own.phone ? own : customerAgent.fallback();
  const { id } = await require('../enquiries').create(bot, { phone, customer: c && c.name, accountId: c && c.buyerId, about: 'other', aboutLabel: 'Waiting for a confirmation', words: `The bot told them it would confirm and could not: ${String(p.text).slice(0, 240)}`, agent: own && own.phone ? own : null, to, card: null });
  store.log('promises', `${chatId}: the promise could not be kept, enquiry ${id} sent to the team`);
}

async function tick(bot, { repo = null, now = Date.now(), follow = null, tell = tellTeam } = {}) {
  if (!on()) return 0;
  const r = repo || (require('./engine')._repository ? require('./engine')._repository() : null);
  if (!r || !r.promisesDue) return 0;
  const { partsIn } = require('./tasks');
  const takeover = require('../takeover');
  let acted = 0;
  for (const p of await r.promisesDue(now)) {
    const chatId = chatIdOf(p.chat_key);
    const group = p.chat_key.startsWith('g:');
    const finish = (outcome) => r.finishPromise(p.id, outcome, now);
    if (takeover.active(chatId)) {
      await finish('taken over');
      continue;
    }
    const recent = await r.chatMessages(p.chat_key, 40);
    const since = recent.filter((x) => x.at > p.at);
    if (since.some((x) => (x.dir === 'out' ? x.sender_kind === 'admin' && x.delivery !== 'failed' : x.sender_kind === 'staff' || x.sender_kind === 'admin'))) {
      await finish('our person answered');
      continue;
    }
    // In a group the bot may be answering someone else: the same part, or a promise that named none.
    const named = partsIn(p.text);
    const botAnswered = since.some((x) => x.dir === 'out' && x.sender_kind === 'bot' && x.delivery !== 'failed' && !isPromise(x.text) && (!group || !named.length || partsIn(x.text).some((n) => named.includes(n))));
    if (botAnswered) {
      await finish('the bot answered');
      continue;
    }
    if (Object.values(store.load().escalationsOpen || {}).some((e) => e && e.chatId === chatId && !e.timedOut)) {
      await finish('a person was asked');
      continue;
    }
    const lastIn = [...recent].reverse().find((x) => x.dir === 'in' && x.sender_kind === 'customer');
    const phone = group ? (lastIn && lastIn.sender_phone) || '' : p.chat_key.slice(2);
    if (!p.attempts) {
      // Written before the model runs: a restart must not ask twice.
      await r.bumpPromise(p.id, 1, now + RETRY_MS);
      const run = follow || ((a) => require('../../agent').followUp(a));
      const sent = await run({ bot, chatId, phone, note: noteFor(p) }).catch((e) => {
        store.log('promises', `${chatId}: look again failed: ${String((e && e.message) || e).slice(0, 100)}`);
        return false;
      });
      store.log('promises', `${chatId}: looked again at what it promised${sent ? ', and told them' : ', nothing sent'}`);
      acted++;
      continue;
    }
    // People are told in working hours; it stays open until then.
    const hour = Number(new Date(now + 5.5 * 60 * MIN).toISOString().slice(11, 13));
    if (hour < 9 || hour >= 21) continue;
    await tell(bot, p, { chatId, phone });
    await finish('team told');
    acted++;
  }
  return acted;
}

module.exports = { isPromise, onOutgoing, tick, noteFor, CHECK_MS, RETRY_MS };
