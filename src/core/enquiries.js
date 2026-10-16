'use strict';
// A CUSTOMER'S ENQUIRY, FOLLOWED TO THE END (founder, 16 Oct: "create a
// section in dashboard about inquiry with the details and the msg is sent to
// who and get any response or the person msg on that number or not"; the flow
// he confirmed from the previews that day).
//
//   1. ask_my_agent sends it as ENQ-0001 to the customer's agent — or Ronak
//      when none is mapped — with two buttons: "Main le raha hoon" /
//      "Kisi aur ko do".
//   2. Taking it is confirmed; passing it asks to whom, and that agent gets it
//      with the same buttons.
//   3. Two hours on (in working hours) the holder is asked "Customer se baat
//      hui? Kya hua?" with five answers; he can also write it on his own,
//      swiped onto the enquiry or naming ENQ-0001.
//   4. "Phone nahi utha" is asked about once more the next day at 11, then
//      closed as not reached.
//   5. The customer writing to the bot again is noted and told to the holder.
//
// Every step is an approvalLog event (kind "enquiry"), which the dashboard's
// Enquiries tab reads; WhatsApp's delivered / read ticks too. What is still
// open lives in a chatState slot with no `at`, so the janitor never drops it.
const config = require('../config');
const store = require('../store');
const approvalLog = require('./approvalLog');
const chatState = require('./chatState');

const open = chatState.slot('enquiries.open'); // ENQ id -> the enquiry still being followed
const byMsg = chatState.slot('enquiries.msgs', { maxAgeMs: 30 * 86400000 }); // our message id -> { ref, at }

const ASK_AFTER_MS = 2 * 60 * 60 * 1000;
const CUSTOMER_QUIET_MS = 30 * 60 * 1000; // the same conversation is not "wrote again"
const NOTE_EVERY_MS = 6 * 60 * 60 * 1000;
const EVERY_MS = 5 * 60 * 1000;

const OUTCOMES = {
  1: { key: 'will order', label: 'Baat hui — order dega', status: 'talked — will order' },
  2: { key: 'rate only', label: 'Baat hui — sirf rate poocha', status: 'talked — rate only' },
  3: { key: 'wants account', label: 'Baat hui — account khulwana hai', status: 'talked — wants account' },
  4: { key: 'not reached', label: 'Phone nahi utha / reply nahi', status: 'not reached' },
  5: { key: 'not interested', label: 'Nahi chahiye', status: 'not interested' },
};

const norm = (p) => {
  const d = store.normPhone(p);
  return d.length === 10 ? '91' + d : d;
};
const chatOf = (phone) => norm(phone) + '@cloud';
const pretty = (p) => {
  const d = norm(p);
  return d.length === 12 ? `+${d.slice(0, 2)} ${d.slice(2, 7)} ${d.slice(7)}` : '+' + d;
};
const nextId = () => 'ENQ-' + String(store.nextSeq('enq')).padStart(4, '0');

// India's clock: hour of day, and the next 10:00 / 11:00.
const istHour = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hour12: false }).format(new Date(ms)));
function nextIst(hour, from = Date.now()) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(from));
  let t = new Date(`${ymd}T${String(hour).padStart(2, '0')}:00:00+05:30`).getTime();
  if (t <= from) t += 86400000;
  return t;
}
// The check goes in working hours: two hours on, or 10 am when that falls at night.
function askTimeFor(sentAt) {
  const t = sentAt + ASK_AFTER_MS;
  const h = istHour(t);
  return h >= 9 && h < 20 ? t : nextIst(10, t);
}

function record(e, event, extra = {}) {
  approvalLog.record({ kind: 'enquiry', id: e.id, event, customer: e.customer || null, phone: e.phone || null, ...extra });
}

async function send(bot, phone, text, buttons) {
  const chat = chatOf(phone);
  await require('./escalation').ensureWindow(bot.transport, norm(phone), 'Customer enquiry — details follow', 'Enquiry').catch(() => {});
  let id = null;
  if (buttons && bot.transport.sendChoices) {
    if (text.length > 1000) {
      const first = await bot.transport.sendToChat(chat, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chat, first, text);
      text = buttons.short;
    }
    id = await bot.transport.sendChoices(norm(phone), text, buttons.list);
  } else {
    id = await bot.transport.sendToChat(chat, text);
  }
  if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
  return id;
}

const takeButtons = (id) => ({
  short: `${id} — aap lenge?`,
  list: [
    { id: `ENQ_TAKE ${id}`, title: 'Main le raha hoon' },
    { id: `ENQ_PASS ${id}`, title: 'Kisi aur ko do' },
  ],
});

// THE ENQUIRY, SENT. `to` is who gets it; `agent` is who the portal maps the
// customer to (null when none). -> { id, msgId }
async function create(bot, { phone, customer, accountId, about, aboutLabel, words, agent, to, card }) {
  const e = {
    id: nextId(),
    phone: norm(phone),
    customer: customer || null,
    accountId: accountId || null,
    about: aboutLabel || about || 'Other',
    words: words || null,
    agentName: agent ? agent.name : null,
    holderName: to.name,
    holderPhone: norm(to.phone),
    sentAt: Date.now(),
    stage: 'sent',
  };
  e.askAt = askTimeFor(e.sentAt);
  const text = [
    `📩 *Customer enquiry* — ${e.id}`,
    `${customer || 'New number'} (${pretty(phone)})`,
    `Enquiry: *${e.about}*${words ? ' — "' + String(words).slice(0, 300) + '"' : ''}`,
    agent ? null : '⚠️ Is customer pe koi agent mapped nahi hai — isliye aapko bheja gaya hai.',
    '',
    card || (customer ? `*${customer}*` : 'Account abhi nahi hai.'),
    '',
    'Kripya customer se baat kar lijiye.',
  ]
    .filter((x) => x !== null)
    .join('\n');
  const msgId = await send(bot, e.holderPhone, text, takeButtons(e.id));
  e.msgIds = [msgId].filter(Boolean);
  open.set(e.id, e);
  if (msgId) byMsg.set(msgId, { ref: e.id, at: Date.now() });
  record(e, 'sent', {
    about: e.about,
    words: e.words,
    accountId: e.accountId,
    agent: e.agentName,
    sentTo: e.holderName,
    sentToPhone: e.holderPhone,
    fallback: !agent,
    msgId,
    text,
  });
  store.log('enquiry', `${e.id}: ${e.about} from ${e.phone} sent to ${e.holderName}${agent ? '' : ' (no agent mapped)'}`);
  return { id: e.id, msgId };
}

// WhatsApp's own ticks on an enquiry message: delivered, then read — once each.
function onStatus({ id, status, at }) {
  if (!id || !['delivered', 'read'].includes(status)) return;
  const hit = byMsg.get(id);
  if (!hit) return;
  const e = open.get(hit.ref) || { id: hit.ref };
  const seen = approvalLog.forId(hit.ref).some((x) => x.event === status && x.msgId === id);
  if (seen) return;
  approvalLog.record({ kind: 'enquiry', id: hit.ref, event: status, msgId: id, customer: e.customer || null, ...(at ? { whatsappAt: at } : {}) });
}

// The sales team by name, for "Kisi aur ko do".
function team() {
  const dir = require('./staffDirectory');
  const phones = [...new Set([...(config.salesTeamNumbers || []), ...Object.keys((config.creation && config.creation.team) || {})].map(norm))];
  return phones.map((p) => ({ phone: p, name: dir.whoIsSync(p).name })).filter((x) => x.name);
}

function outcomeQuestion(e) {
  return [
    `${e.id} — ${e.customer ? e.customer + ' ' : ''}(${pretty(e.phone)})${e.words ? ' (' + String(e.words).slice(0, 80) + ')' : ''}`,
    'Customer se baat hui? Kya hua?',
    ...Object.entries(OUTCOMES).map(([n, o]) => `${n}. ${o.label}`),
  ].join('\n');
}

async function ask(bot, e, { reminder = false } = {}) {
  const id = await send(bot, e.holderPhone, outcomeQuestion(e)).catch(() => null);
  e.stage = 'asked';
  e.askedAt = Date.now();
  e.askedMsgId = id || null;
  e.touchAt = Date.now();
  if (reminder) e.reminded = true;
  delete e.remindAt;
  open.set(e.id, e);
  if (id) byMsg.set(id, { ref: e.id, at: Date.now() });
  record(e, reminder ? 'reminded' : 'asked', { to: e.holderName });
}

// Every few minutes: the two-hour check, and the next-day reminder.
async function tick(bot, now = Date.now()) {
  for (const [id, raw] of open.entries()) {
    const e = { ...raw, id };
    // Finished and two weeks old: nothing left to follow (the log keeps it).
    if (e.stage === 'done') {
      if (now - (e.sentAt || 0) > 14 * 86400000) open.delete(id);
      continue;
    }
    if ((e.stage === 'sent' || e.stage === 'accepted') && now >= (e.askAt || 0)) await ask(bot, e).catch(() => {});
    else if (e.remindAt && now >= e.remindAt) await ask(bot, e, { reminder: true }).catch(() => {});
    else if (e.stage === 'asked' && !e.reminded && e.askedAt && now - e.askedAt > 22 * 3600000) {
      e.remindAt = nextIst(11, now);
      open.set(id, e);
    }
  }
}

let timer = null;
function start(bot) {
  if (timer) return;
  const run = () => tick(bot).catch((err) => store.log('enquiry', 'tick failed: ' + String((err && err.message) || err).slice(0, 100)));
  setTimeout(run, 60 * 1000).unref();
  timer = setInterval(run, EVERY_MS);
  if (timer.unref) timer.unref();
}

// Which open enquiry an agent's message is about: a tapped button, a swipe onto
// one of its messages, its id written out, or — for a bare reply — the one whose
// question is the last thing we sent him.
function whichFor(m, lastOurs) {
  const from = norm(m.from);
  const mine = [...open.entries()].map(([id, e]) => ({ ...e, id })).filter((e) => e.holderPhone === from && e.stage !== 'done');
  const btn = String(m.buttonId || '').match(/^ENQ_(TAKE|PASS)\s+(ENQ-\d+)$/i);
  if (btn) return { e: mine.find((e) => e.id === btn[2].toUpperCase()) || null, button: btn[1].toUpperCase(), tied: true };
  const swiped = m.contextId ? byMsg.get(m.contextId) : null;
  if (swiped) return { e: mine.find((e) => e.id === swiped.ref) || null, tied: true };
  const named = String(m.body || '').match(/\bENQ[\s-]?(\d{1,6})\b/i);
  if (named) return { e: mine.find((e) => e.id === 'ENQ-' + named[1].padStart(4, '0')) || null, tied: true };
  if (lastOurs) {
    const hit = byMsg.get(lastOurs);
    if (hit) return { e: mine.find((e) => e.id === hit.ref && ['asked', 'passing'].includes(e.stage)) || null, tied: true };
  }
  // A bare reply soon after the bot asked him something about one enquiry —
  // "Kya hua?" or "Kisko dena hai?" — ONLY then, never after he has just taken
  // it (16 Oct, live: Ronak took ENQ-0003, and his "hello", "hiii" and
  // "Gautam Motor" were each answered with the enquiry again).
  const recent = mine.filter((e) => e.touchAt && Date.now() - e.touchAt < TOUCH_MS && ['asked', 'passing'].includes(e.stage));
  if (recent.length === 1) return { e: recent[0], tied: false };
  return { e: null };
}
const TOUCH_MS = 30 * 60 * 1000;

const READ_STEP =
  'Their answer about a customer enquiry they were sent. value: "take" if they are taking it ("le liya", "ok", "main dekh leta hoon"); "pass" if someone else should; ' +
  'or the outcome after talking to the customer as its number — 1 talked, will order; 2 talked, only asked the rate; 3 talked, wants an account opened; 4 could not reach / no answer; 5 not interested.';

// THE AGENT'S REPLY. -> true when it was about an enquiry and has been answered.
async function agentReply(bot, m, reply, { lastOurs } = {}) {
  if (!open.size) return false;
  const { e: found, button, tied } = whichFor(m, lastOurs);
  if (!found) return false;
  const e = found;
  const said = String(m.body || '').trim();
  // A greeting is never an answer here: "hi" starts fresh, as everywhere.
  if (!button && /^\s*(hi+|hello+|hey+|hii+|namaste|good\s*(morning|evening|afternoon))\s*[!.]*\s*$/i.test(said)) return false;
  const who = require('./staffDirectory').whoIsSync(m.from).name || e.holderName;
  // Every answer here is a fresh "last spoke about this enquiry".
  const told = reply;
  reply = async (x) => {
    const cur = open.get(e.id);
    if (cur) open.set(e.id, { ...cur, touchAt: Date.now() });
    return told(x);
  };

  // "Kisko dena hai?" — a name from the sales team.
  if (e.stage === 'passing' && !button) {
    const people = team().filter((x) => x.phone !== e.holderPhone);
    const pickN = /^\s*(\d{1,2})\s*$/.exec(said);
    const low = said.toLowerCase();
    const hits = pickN && e.passList ? [people.find((x) => x.phone === e.passList[Number(pickN[1]) - 1])].filter(Boolean) : people.filter((x) => low && (x.name.toLowerCase().includes(low) || low.includes(x.name.toLowerCase().split(' ')[0])));
    if (hits.length !== 1) {
      // Not swiped onto it and not a name: something else, answered elsewhere.
      if (!tied) return false;
      e.passList = people.slice(0, 15).map((x) => x.phone);
      open.set(e.id, e);
      await reply(`Kisko dena hai? Number bhejiye:\n${people.slice(0, 15).map((x, i) => `${i + 1}. ${x.name}`).join('\n')}`);
      return true;
    }
    const to = hits[0];
    record(e, 'passed', { by: who, to: to.name, toPhone: to.phone });
    Object.assign(e, { holderName: to.name, holderPhone: to.phone, stage: 'sent', sentAt: Date.now(), askAt: askTimeFor(Date.now()) });
    delete e.passList;
    open.set(e.id, e);
    const text = `📩 *Customer enquiry* — ${e.id} (${who} ne aapko diya)\n${e.customer || 'New number'} (${pretty(e.phone)})\nEnquiry: *${e.about}*${e.words ? ' — "' + e.words + '"' : ''}\n\nKripya customer se baat kar lijiye.`;
    const id = await send(bot, to.phone, text, takeButtons(e.id)).catch(() => null);
    if (id) byMsg.set(id, { ref: e.id, at: Date.now() });
    record(e, 'sent', { about: e.about, words: e.words, agent: e.agentName, sentTo: to.name, sentToPhone: to.phone, passedBy: who, msgId: id, text });
    await reply(`✅ ${e.id} ${to.name} ko bhej diya. Unke accept karne pe bata dunga.`);
    return true;
  }

  // What the reply means: a button says it; words are read by the model.
  let choice = button === 'TAKE' ? 'take' : button === 'PASS' ? 'pass' : null;
  if (!choice) {
    const n = /^\s*([1-5])\b/.exec(said);
    if (n && e.stage === 'asked') choice = n[1];
  }
  if (!choice && said) {
    const read = await require('./replyReader')
      .readFormReply({ flow: 'a customer enquiry the agent was sent', step: READ_STEP, question: e.stage === 'asked' ? outcomeQuestion(e) : `${e.id} — aap lenge?`, reply: said, phone: norm(m.from) })
      .catch(() => null);
    if (read && read.intent === 'new') return false;
    if (read && read.intent === 'answer') choice = String(read.value).trim().toLowerCase();
    // Not tied to the enquiry: only an outcome to "Kya hua?" is taken; anything
    // else is his own message and goes on to be answered.
    if (!tied && !OUTCOMES[Number(choice)]) return false;
    if (!choice) {
      await reply(e.stage === 'asked' ? outcomeQuestion(e) : `${e.id} — aap lenge, ya kisi aur ko dena hai? ("le liya" / "kisi aur ko do")`);
      return true;
    }
  }

  if (choice === 'take') {
    if (e.stage === 'sent') {
      e.stage = 'accepted';
      open.set(e.id, e);
      record(e, 'accepted', { by: who });
    }
    await reply(`✅ ${e.id} aapke naam — ${pretty(e.phone)}${e.words ? ' (' + e.words + ')' : ''}.\nCustomer se baat karke yahin bata dijiye kya hua. 2 ghante mein main ek baar pooch lunga.`);
    return true;
  }
  if (choice === 'pass') {
    e.stage = 'passing';
    const people = team().filter((x) => x.phone !== e.holderPhone);
    e.passList = people.slice(0, 15).map((x) => x.phone);
    open.set(e.id, e);
    await reply('Kisko dena hai? Agent ka naam bhejiye (jaise Jagdish, Alam).');
    return true;
  }
  const o = OUTCOMES[Number(choice)];
  if (!o) return false;
  // Their words, without the number in front, are the note.
  const note = said.replace(/^\s*[1-5]\s*[.,):-]?\s*/, '').trim() || null;
  record(e, 'outcome', { by: who, outcome: o.key, status: o.status, note });
  if (o.key === 'not reached' && !e.reminded) {
    e.stage = 'waiting';
    e.remindAt = nextIst(11);
    open.set(e.id, e);
    await reply(`Theek hai. Kal 11 baje ek baar phir yaad dila dunga — tab tak customer ka reply aaye to yahin bata dunga.`);
    return true;
  }
  e.stage = 'done';
  open.set(e.id, e);
  if (o.key === 'not reached') record(e, 'closed', { result: 'not reached' });
  const noAccount = !e.accountId;
  await reply(
    `✅ Note kar liya — ${e.id}: ${o.label.replace(/^Baat hui — /, 'baat hui, ').toLowerCase()}${note ? ' ("' + note + '")' : ''}.` +
      (noAccount && ['will order', 'wants account', 'rate only'].includes(o.key) ? '\nIs number ka account nahi hai — kholna hai to "customer bana do" likhiye, main form shuru kar dunga.' : ''),
  );
  return true;
}

// THE CUSTOMER WROTE AGAIN — not in the same conversation that raised it.
async function customerWrote(bot, m) {
  const p = norm(m.from);
  const now = Date.now();
  const hits = [...open.entries()].map(([id, e]) => ({ ...e, id })).filter((e) => e.phone === p && now - e.sentAt > CUSTOMER_QUIET_MS && now - e.sentAt < 14 * 86400000);
  for (const e of hits) {
    if (e.lastWroteAt && now - e.lastWroteAt < NOTE_EVERY_MS) continue;
    const text = String(m.body || (m.mediaType ? '(' + m.mediaType + ')' : '')).slice(0, 200);
    e.lastWroteAt = now;
    open.set(e.id, e);
    record(e, 'customer wrote', { text });
    await send(bot, e.holderPhone, `ℹ️ ${e.id} ka customer (${pretty(e.phone)}) ne abhi bot pe likha: "${text}"`).catch(() => null);
  }
}

// THE TWO SENT BEFORE THIS (15 and 16 Oct), from the chat log — once.
function backfill() {
  const st = store.load();
  if (st.enquiriesBackfilled) return 0;
  let n = 0;
  try {
    const fs = require('fs');
    const file = require('path').join(config.sharedDir, 'chats.jsonl');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
    for (const line of lines) {
      if (!line.includes('Customer enquiry')) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch (_) {
        continue;
      }
      if (r.dir !== 'out' || /ENQ-\d/.test(r.text || '')) continue;
      const t = String(r.text || '');
      const head = t.match(/Customer enquiry\* — (.+?) \(\+(\d+)\)/);
      if (!head) continue;
      const about = (t.match(/Enquiry: \*([^*]+)\*/) || [])[1] || 'Other';
      const words = (t.match(/Enquiry: \*[^*]+\* — "([^"]*)"/) || [])[1] || null;
      const fallback = /koi agent mapped nahi/.test(t);
      const toPhone = norm(r.phone || r.chatId);
      const toName = require('./staffDirectory').whoIsSync(toPhone).name || 'Ronak';
      const id = nextId();
      approvalLog.record({
        at: r.at,
        kind: 'enquiry',
        id,
        event: 'sent',
        customer: head[1] === 'New number' ? null : head[1],
        phone: norm(head[2]),
        about,
        words,
        agent: null,
        sentTo: toName,
        sentToPhone: toPhone,
        fallback,
        msgId: r.wamid || null,
        text: t,
        backfilled: true,
      });
      n++;
    }
  } catch (e) {
    store.log('enquiry', 'backfill failed: ' + String((e && e.message) || e).slice(0, 100));
  }
  st.enquiriesBackfilled = true;
  store.save();
  if (n) store.log('enquiry', `backfilled ${n} enquiry(s) from the chat log`);
  return n;
}

module.exports = { create, onStatus, agentReply, customerWrote, tick, start, backfill, OUTCOMES, _open: open, _byMsg: byMsg, _askTimeFor: askTimeFor };
