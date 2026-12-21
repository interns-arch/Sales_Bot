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
//   decide  Step 9: a customer who swiped on our person's message waits for that person. If nobody has
//           answered after the same quiet time, the bot answers. Every other decision is only written
//           down: the bot's own reading of the message goes on as it does (groupCustomer).
//
//   claims  Module 7: the bot's own "order punched" is checked with the portal first. If the portal
//           says there is no such order or it is cancelled, the customer is told it is being confirmed
//           and the admins are told. A "punched" naming no order needs a real one in this chat.
//
//   parts   Module 5: search options for another car or the other side are dropped, and only the start
//           of a number shows every number holding it. Maruti revisions stay beside an exact part.
//
//   billreply Module 9: a bill goes as a reply to its SO in that chat, by order number only.
//
//   waiting a customer's message read as for a person: if nobody has answered after the same quiet time
//           and the model says they are still waiting on the shop, the bot answers it (founder, 5 Nov).
//
//   promises the bot said it would confirm and come back: if nothing has gone to them, it looks again, and
//           then the team is told (core/convo/promises).
//
//   optioncard several parts fit: the bot sends the list itself, with stock and MRP (core/optionCard).
//
//   remind  a takeover with a customer waiting and nobody replying: the admins are told (core/takeover).
//
//   askperson the model chose to send nothing: it looks once more, and a request for a person or an
//           unanswered ask goes to the team and is answered (agent/index).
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

// A SWIPE ONTO OUR PERSON'S MESSAGE IS ANSWERED BY THE BOT (founder, 15 Dec, Kalra Motor: N Kalra's "Available?" and
// "Bill item 9 8 6 4 1", swiped onto Cartrend's photo and list, waited for Cartrend; asked "should the bot answer
// swipes on staff messages itself?" — "Bot answers them"). Neither Step 9 nor the quiet hold keeps such a message.
// SWIPE_ON_STAFF_WAITS=on brings the wait back.
const botAnswersSwipes = () => String(process.env.SWIPE_ON_STAFF_WAITS || '').toLowerCase() !== 'on';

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
    // A PART NUMBER IS NOT HELD (founder, 5 Nov; live, Car Shoppe: "71731M68P00. 02pcs" waited for our
    // person, whose next line, about something else, counted as the answer, and it was never searched).
    if (String(m.body || '').split('\n').some((line) => require('../partish').partNumber(line))) return false;
    const r = repo || defaults().repo;
    if (!r) return false;
    const list = await within(r.handoverStates('g:' + group));
    if (!list) return false;
    const s = list.find((x) => x.state === 'staff_engaged' && x.last_at && now - x.last_at <= holdMs() && isSender(x, m));
    if (!s) return false;
    // A swipe (onto anyone's message) is for the bot now — see botAnswersSwipes.
    if (m.contextId && botAnswersSwipes()) {
      store.log('convo-live', `${m.chatId}: a swipe while ${s.person || 'our person'} is answering — the bot answers it`);
      return false;
    }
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
async function resumeQuiet(bot, { repo = null, now = Date.now(), cover = teamCovered } = {}) {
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
    // ONE TEAM (founder, 11 Nov: "treat as bot and other sales team member all same as a team ... if sales member
    // reply about somthing or commit anything in group then not reply and when bot takover bot also know about the
    // conversation what our sales team answer and after that is bot need to answer anything or not"). What our
    // person said is read first: answered or promised, the bot says nothing; otherwise it answers only what is open.
    const teamSaid = (s.staff_replies || []).map((e) => `${e.by || 'Our person'}: ${String(e.text || '').trim()}`).filter((x) => !/:\s*$/.test(x));
    let open = '';
    if (teamSaid.length) {
      let recent = '';
      try {
        recent = require('../groupContext').recentLines(chatId).slice(-12).join(' | ');
      } catch (_) {
        /* the words alone */
      }
      const verdict = await cover(words.join('\n'), teamSaid.join('\n'), recent);
      if (verdict && verdict.needed === false) {
        store.log('convo-live', `${chatId}: our person went quiet; they had answered or promised what was asked — nothing more from the bot`);
        continue;
      }
      open = (verdict && verdict.what) || '';
    }
    const last = s.pending[s.pending.length - 1];
    await bot.handleMessage({ id: `resume-${now}-${group}`, from: last.phone || '', chatId, isGroup: true, whapiGroup: group, profileName: last.by, body: [...new Set(words)].join('\n'), hasMedia: false, type: 'text', mediaType: 'text', _resumed: true, ...(teamSaid.length ? { _teamSaid: teamSaid.join('\n').slice(0, 1200), _open: String(open).slice(0, 200) } : {}) });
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

// STEP 9: SWIPED ON OUR PERSON'S MESSAGE. Kept in the database first: a restart must not lose it, and what
// cannot be kept is not held. -> true when it waits. Never throws.
const SWIPED_PHOTO_FRESH_MS = 2 * 60 * 60 * 1000;
async function holdForDecision(m, { repo = null, now = Date.now() } = {}) {
  try {
    if (!isLive('decide') || !m || m._resumed || !m.contextId || !m.id) return false;
    const group = m.whapiGroup ? String(m.whapiGroup).replace(/\D/g, '') : groupOf(m.chatId);
    if (!group) return false;
    const gc = require('../groupCustomer');
    if (gc.isInternal(m.chatId) || !gc.get(m.chatId) || gc.isStaffNumber(m.from) || gc.addressedToBot(m.body)) return false;
    const r = repo || defaults().repo;
    if (!r || !r.holdMessage) return false;
    const chatKey = 'g:' + group;
    const q = await within(r.messageById(chatKey, String(m.contextId)));
    if (!q) return false;
    const ourPerson = q.dir === 'out' ? q.sender_kind === 'admin' : q.sender_kind === 'staff' || q.sender_kind === 'admin';
    if (!ourPerson) return false;
    if (botAnswersSwipes()) {
      store.log('convo-live', `${m.chatId}: swiped onto ${q.sender_name || 'our person'}'s message — the bot answers it`);
      return false;
    }
    // A swipe onto our person's PHOTO from hours ago (core/swipedPhoto; Anil Trading Impex, 5 Dec: photos of 3 Dec)
    // is a new enquiry, not an answer in a talk going on now: the bot reads it with the photo. Held, it would come back
    // as bare words (resumed messages carry no photo).
    const qAt = Date.parse(q.at) || Number(q.at) || 0;
    if (m.swipedPhoto && qAt && now - qAt > SWIPED_PHOTO_FRESH_MS) {
      store.log('convo-live', `${m.chatId}: swiped onto ${q.sender_name || 'our person'}'s photo of ${Math.round((now - qAt) / 3600000)} h ago — the bot reads it now`);
      return false;
    }
    // KALRA MOTORS: THEIR "OK" PUNCHES (founder, 5 Dec; core/cartDraft.directPunch). Live 18:39: our person asked "yeh
    // punch krna hai?", the customer swiped "Ok" onto it and it waited here for that person. In a direct-punch group a
    // short answer while a cart is open goes to the bot; the punch check reads whether it is a real go-ahead.
    if (require('../cartDraft').directPunch(m.chatId) && String(m.body || '').trim().length <= 40) {
      const open = (() => {
        try {
          return require('../orders').findDraft(m.chatId);
        } catch (_) {
          return null;
        }
      })();
      if (open && (open.lines || []).length) {
        store.log('convo-live', `${m.chatId}: swiped onto ${q.sender_name || 'our person'}'s message with ${open.id} open — direct-punch group, the bot answers`);
        return false;
      }
    }
    const kept = await within(r.holdMessage({ msg_id: String(m.id), chat_key: chatKey, group_id: group, phone: String(m.from || ''), name: m.profileName || null, body: String(m.body || ''), why: `swiped on ${q.sender_name || 'our person'}'s message`, at: now }));
    if (!kept) return false;
    store.log('convo-live', `${m.chatId}: waits for ${q.sender_name || 'our person'}, whose message they swiped on`);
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

// READ AS FOR A PERSON (customerBot's own reading, which stands). The bot stays quiet as it does; this only
// keeps the words, so that nobody taking it up is noticed. Never throws, and changes nothing if it fails.
async function holdForLater(m, words, { repo = null, now = Date.now() } = {}) {
  try {
    const text = String(words || '').trim();
    if (!isLive('waiting') || !m || m._resumed || !m.id || !text) return false;
    const group = m.whapiGroup ? String(m.whapiGroup).replace(/\D/g, '') : groupOf(m.chatId);
    if (!group) return false;
    const gc = require('../groupCustomer');
    if (gc.isInternal(m.chatId) || !gc.get(m.chatId) || gc.isStaffNumber(m.from)) return false;
    if (require('../takeover')._ackByList(text)) return false;
    const r = repo || defaults().repo;
    if (!r || !r.holdMessage) return false;
    return Boolean(await within(r.holdMessage({ msg_id: String(m.id), chat_key: 'g:' + group, group_id: group, phone: String(m.from || ''), name: m.profileName || null, body: text, why: WHY_FOR_PERSON, at: now })));
  } catch (e) {
    store.log('convo-live', `not kept: ${String((e && e.message) || e).slice(0, 100)}`);
    return false;
  }
}
const WHY_FOR_PERSON = 'read as for a person';

// Half an hour on, are they still waiting on the shop? "On the way" and "yes" are not. -> true, false, or
// null when the model cannot say.
async function stillWaiting(words, lines, ai = require('../ai')) {
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  try {
    const r = await ai._model(
      'A customer of a car-parts shop wrote this in a WhatsApp group, in Hinglish, and nobody from the shop has answered for half an hour. Is the customer waiting for an answer or an action from the shop: a question, a rate, stock, an order, a bill, material, or a complaint? Talk with their own people, "on the way", "yes", an empty nudge with nothing asked before it, is not. Return ONLY JSON {"waiting": true|false}.',
      JSON.stringify({ customerWrote: String(words).slice(0, 500), groupJustBefore: String(lines || '').slice(0, 800) }),
      { timeoutMs: 8000 },
    );
    return r && typeof r.waiting === 'boolean' ? r.waiting : null;
  } catch (_) {
    return null;
  }
}

// HAS OUR TEAM ALREADY COVERED IT? -> { needed, what } | null (no model: the bot answers, as before).
async function teamCovered(customerWords, teamSaid, recent, ai = require('../ai')) {
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  try {
    const r = await ai._model(
      'A car-parts shop and its ordering bot work as ONE team in a customer\'s WhatsApp group (Hinglish). Our salesperson was talking to the customer and has gone quiet. Below: what the customer wrote since that nobody has answered, what our salesperson said, and the group just before. Must the bot still answer something? needed is false when our salesperson already answered it, or promised to do it (a promise to check, send, bill, punch, deliver or call stands: the bot must not do it again or say otherwise), or the customer\'s words need nothing (ok, thanks, a yes or no to our person, talk with their own people). needed is true only when the customer asked something nobody from us has answered or promised. Return ONLY JSON {"needed": true|false, "what": "the open question in a few words, or empty"}.',
      JSON.stringify({ customerWrote: String(customerWords).slice(0, 600), ourSalespersonSaid: String(teamSaid).slice(0, 900), groupJustBefore: String(recent || '').slice(-1500) }),
      { timeoutMs: 8000 },
    );
    return r && typeof r.needed === 'boolean' ? { needed: r.needed, what: typeof r.what === 'string' ? r.what : '' } : null;
  } catch (_) {
    return null;
  }
}

// A REQUEST FOR A PERSON GOES TO THEIR AGENT (founder, 5 Nov; tried on the real model: the prompt's rule of 3 Nov
// was passed over, "we need person to answer, not bot" got a chatty reply and nobody was asked). Put in front of
// their words, where the model reads it each turn. A rule for the model, not a reading of their words here.
const askPersonRule = () => (isLive('askperson') ? '[If this customer asks to speak to a person, says they do not want the bot, or says nobody is answering them: call ask_my_agent now, with what they want if you know it, then tell them in one short line that the team has it and will reply. Do not ask them first what they need.]\n' : '');

const tenOf = (v) => String(v || '').replace(/\D/g, '').slice(-10);

// Nobody answered in the quiet time: the bot does, all of one person's together. Our person speaking since
// closes it, as does the bot answering a later message of theirs: the bot's reply to someone else does not.
// A taken-over group stays with the person, and is looked at again.
async function resumeHeld(bot, { repo = null, now = Date.now(), ask = stillWaiting } = {}) {
  if (!isLive('decide') && !isLive('waiting')) return 0;
  const r = repo || defaults().repo;
  if (!r || !r.heldWaiting) return 0;
  const takeover = require('../takeover');
  const waiting = await r.heldWaiting(now - holdMs());
  const byPerson = new Map();
  for (const h of waiting) {
    const k = `${h.group_id}|${h.phone}`;
    byPerson.set(k, [...(byPerson.get(k) || []), h]);
  }
  let done = 0;
  for (const list of byPerson.values()) {
    const first = list[0];
    const chatId = `wag-${first.group_id}@whapi`;
    if (takeover.active(chatId)) continue;
    const finish = async (outcome) => {
      for (const h of list) await r.finishHeld(h.id, outcome, now);
    };
    const recent = await r.chatMessages(first.chat_key, 30);
    const since = recent.filter((x) => x.at > first.at);
    const person = since.some((x) => (x.dir === 'out' ? x.sender_kind === 'admin' && x.delivery !== 'failed' : x.sender_kind === 'staff' || x.sender_kind === 'admin'));
    const theirLater = since.find((x) => x.dir === 'in' && tenOf(x.sender_phone) === tenOf(first.phone));
    const botOnIt = Boolean(theirLater) && since.some((x) => x.dir === 'out' && x.sender_kind === 'bot' && x.delivery !== 'failed' && x.at > theirLater.at);
    const answered = person || botOnIt;
    if (answered) {
      await finish('answered by us');
      continue;
    }
    const words = list.map((h) => String(h.body || '').trim()).filter(Boolean);
    if (!words.length) {
      await finish('a file only, left with our person');
      continue;
    }
    if (words.every((w) => takeover._ackByList(w))) {
      await finish('only thanks or ok');
      continue;
    }
    const joined = [...new Set(words)].join('\n');
    const forPerson = list.every((h) => h.why === WHY_FOR_PERSON);
    const verdict = await ask(joined, recent.slice(-8).map((x) => `${x.sender_name || x.dir}: ${String(x.text || '').slice(0, 80)}`).join(' | '));
    // No word from the model: a swipe is answered, as it was. What the bot already read as for a person stays so.
    if (verdict === false || (verdict === null && forPerson)) {
      await finish('not waiting on us');
      continue;
    }
    await finish('answered by the bot');
    const last = list[list.length - 1];
    await bot.handleMessage({ id: `held-${now}-${first.group_id}`, from: last.phone || '', chatId, isGroup: true, whapiGroup: first.group_id, profileName: last.name, body: [...new Set(words)].join('\n'), hasMedia: false, type: 'text', mediaType: 'text', _resumed: true });
    store.log('convo-live', `${chatId}: nobody answered, ${words.length} waiting message(s) answered by the bot`);
    done++;
  }
  return done;
}

// MODULE 7: THE BOT SAYS IT WAS PUNCHED. -> the words to send: the same, unless known to be wrong. The
// portal is asked only when the words make the claim. Nothing is ever held back on a doubt.
const CLAIM_MS = 4000;
const CLAIM_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const REAL_PUNCH = /order punch aur confirm|\border\s+\d{3,}\s*[·-]\s*so\b/i;
const NOT_CONFIRMED = 'Order abhi confirm kar rahe hain sir, confirm hote hi batate hain.';
let botRef = null;

// Our own warning quotes the words it stopped: it must not be stopped in its turn.
const CLAIM_ALERT = '⚠️ Bot ne order punch likha tha';
async function tellAdminsOfClaim(chatId, words, why) {
  if (!botRef || !botRef.transport) return;
  const text = `${CLAIM_ALERT}, par portal par sahi nahi mila (${why}). Customer ko ye nahi gaya, use "confirm karke batate hain" gaya. Is chat ka order dekh lijiye: ${String(chatId).split('@')[0]}\n\n${String(words).slice(0, 200)}`;
  for (const n of config.adminNumbers || []) {
    try {
      await require('../escalation').ensureWindow(botRef.transport, n, 'Bot alert — details follow');
      await botRef.transport.sendText(n, text);
    } catch (e) {
      store.log('convo-live', `admin not told of a blocked claim: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
}

async function checkClaim(chatId, text, { repo = null, deps = null, tell = tellAdminsOfClaim, now = Date.now() } = {}) {
  try {
    if (!isLive('claims') || typeof text !== 'string' || text.startsWith(CLAIM_ALERT)) return text;
    const os = require('./orderStatus');
    const claim = os.punchedClaim(text);
    if (!claim) return text;
    let why = null;
    if (claim.orderNo) {
      const verdict = await Promise.race([os.punchedOnPortal(claim.orderNo, { deps }), new Promise((res) => setTimeout(() => res('not_checked'), CLAIM_MS))]);
      if (verdict === 'not_on_portal') why = `order ${claim.orderNo} is not there`;
      if (verdict === 'said_but_cancelled') why = `order ${claim.orderNo} is cancelled`;
    } else {
      const r = repo || defaults().repo;
      const key = require('./engine')._chatOf(chatId).chat_key;
      const recent = r ? await within(r.chatMessages(key, 50)) : null;
      if (recent && !recent.some((x) => x.dir === 'out' && x.sender_kind === 'bot' && x.delivery !== 'failed' && now - x.at <= CLAIM_LOOKBACK_MS && REAL_PUNCH.test(String(x.text || '')))) why = 'no order punched in this chat in 7 days';
    }
    if (!why) return text;
    store.log('convo-live', `${chatId}: "punched" stopped, ${why}: ${text.slice(0, 120)}`);
    Promise.resolve(tell(chatId, text, why)).catch(() => {});
    return NOT_CONFIRMED;
  } catch (e) {
    store.log('convo-live', `claim not checked: ${String((e && e.message) || e).slice(0, 100)}`);
    return text;
  }
}

// MODULE 9: A BILL UNDER ITS SO. -> { replyTo } or null. By order number only, in this chat only. An id we
// made up for a send with no answer ("wag-...") is no message to reply to. A split order's bill finds its
// parent's SO from the portal, as in shadow.
async function billReply(chatId, orderId, { repo = null, parentOf = null } = {}) {
  try {
    if (!isLive('billreply') || !orderId) return null;
    const r = repo || defaults().repo;
    if (!r || !r.docLinksFor) return null;
    const docs = await within(r.docLinksFor(require('./engine')._chatOf(chatId).chat_key));
    if (!docs) return null;
    const { target } = require('./docLinks');
    const usable = docs.filter((d) => d.message_id && !/^wag-/.test(String(d.message_id)));
    let so = target(usable, orderId);
    if (!so) {
      const portal = require('../../integrations/dealerPortal');
      const parent = await within((parentOf ? parentOf(orderId) : portal.enabled() ? portal.order(orderId).then((o) => o && o.parent_order_id) : Promise.resolve(null)).catch(() => null));
      if (parent) so = target(usable, parent);
    }
    return so ? { replyTo: so.message_id } : null;
  } catch (e) {
    store.log('convo-live', `bill not linked: ${String((e && e.message) || e).slice(0, 100)}`);
    return null;
  }
}

// THE PORTAL REFUSES THE STOCK AND PRICE CHECK (4 Nov: 14 hours of it, and nobody knew, because each customer
// only heard "checking"). Not behind a switch: it only tells the admins. Three refusals in 15 minutes, then
// at most every 6 hours.
// PRECISE, NOT THE WHOLE PORTAL (founder, 6 Nov: "bot send prcise msg to admin not like this blamming all dealer
// portal"; live, 10:57: one part, CT005000, had no MRP on the portal, and the admins read that the portal refused
// every check). A refusal that names a part is about that part: told at once, once per part in 6 hours, and it is not
// counted below. Any other: three in 15 minutes, with the portal's reason in plain words and the parts asked.
const REFUSED_SPAN_MS = 15 * MIN;
const REFUSED_EVERY_MS = 6 * 60 * MIN;
let refusals = [];
let refusedToldAt = 0;
const partToldAt = new Map();
function partFault(full) {
  const mrp = full.match(/MRP missing or invalid[^"]*?part_no=([A-Za-z0-9][A-Za-z0-9\-\/.]*)/i);
  if (mrp) {
    const part = mrp[1].replace(/[.]+$/, '');
    return { part, key: 'mrp:' + part.toUpperCase(), why: 'no MRP', text: `⚠️ Part *${part}* ka MRP Dealer Portal par nahi hai, isliye sirf is part ka rate aur stock check nahi ho raha. Portal team se is part ka MRP daalwa dijiye.` };
  }
  // TWO ERP PRODUCTS FOR ONE PART (founder, 27 Nov: "what is this msg?" — HTTP 409 "Duplicate active
  // ERP products exist for part 28100M74L00" was said as "ye portal pe pehle se hai", naming other parts).
  const dup = full.match(/Duplicate active ERP products exist for part ([A-Za-z0-9][A-Za-z0-9\-\/.]*)/i);
  if (dup) {
    const part = dup[1].replace(/[.]+$/, '');
    return { part, key: 'dup:' + part.toUpperCase(), why: 'duplicate ERP product', text: `⚠️ Part *${part}* Dealer Portal pe do baar hai (duplicate ERP product), isliye jis list mein ye part hai uska stock aur rate check nahi ho raha. Portal team se dono ko ek karwa dijiye.` };
  }
  return null;
}
async function tellAdminsOfPortal(bot, text) {
  for (const n of config.adminNumbers || []) {
    await require('../escalation').ensureWindow(bot.transport, n, 'Bot alert — details follow');
    await bot.transport.sendText(n, text);
  }
}
async function portalRefused({ now = Date.now(), bot = botRef, error = null, parts = [] } = {}) {
  try {
    const full = String((error && error.message) || error || '');
    const fault = partFault(full);
    if (fault) {
      if (now - (partToldAt.get(fault.key) || 0) < REFUSED_EVERY_MS || !bot || !bot.transport) return false;
      partToldAt.set(fault.key, now);
      store.log('convo-live', `the portal refuses part ${fault.part} (${fault.why}): admins told`);
      await tellAdminsOfPortal(bot, fault.text);
      return true;
    }
    refusals = [...refusals.filter((t) => now - t < REFUSED_SPAN_MS), now];
    if (refusals.length < 3 || now - refusedToldAt < REFUSED_EVERY_MS || !bot || !bot.transport) return false;
    refusedToldAt = now;
    store.log('convo-live', 'the portal keeps refusing stock and price checks: admins told');
    const why = require('../portalWhy').portalWhy(full).hi;
    const asked = [...new Set((parts || []).map((p) => String(p || '').trim()).filter(Boolean))];
    const text =
      `⚠️ Dealer Portal ne 15 minute mein ${refusals.length} baar stock aur rate check mana kiya.` +
      (/error diya/.test(why) ? '' : ` Wajah: ${why}.`) +
      (asked.length ? ` Aakhri baar ye part${asked.length > 1 ? 's' : ''} the: ${asked.slice(0, 5).join(', ')}${asked.length > 5 ? ` aur ${asked.length - 5} aur` : ''}.` : '') +
      ' Portal team ko yahi bata dijiye.';
    await tellAdminsOfPortal(bot, text);
    return true;
  } catch (e) {
    store.log('convo-live', `admins not told of the refusals: ${String((e && e.message) || e).slice(0, 100)}`);
    return false;
  }
}

function start(bot) {
  if (timer) return;
  botRef = bot;
  const failed = (e) => store.log('convo-live', `resume failed: ${String((e && e.message) || e).slice(0, 100)}`);
  timer = setInterval(() => {
    resumeQuiet(bot).catch(failed);
    resumeHeld(bot).catch(failed);
    require('./promises').tick(bot).catch(failed);
  }, MIN);
  if (timer.unref) timer.unref();
}

module.exports = { isLive, liveList, holdForPerson, resumeQuiet, teamCovered, contextBlock, holdForDecision, holdForLater, stillWaiting, askPersonRule, portalRefused, resumeHeld, checkClaim, billReply, start };
