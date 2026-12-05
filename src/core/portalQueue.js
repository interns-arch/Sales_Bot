'use strict';
// THE TASK QUEUE FOR THE DEALER PORTAL (founder, 15 Oct: "if the dealer portal
// is not working or it is down use the queues to store request and hit when
// the server is back"; 19 Oct: "queue and backoff the requests which are
// getting failed ... polling the health of the dealer portal ... continue from
// there ... if the message is really important and out of the 24 hour then
// send the whatsapp template ... clear the task from the queue once it is
// done"). The portal's API is unreliable: a write can fail, and a write can
// work while its answer is lost.
//
//   - Every job the bot writes to the portal that failed is kept here (saved
//     with the bot's state, so a restart keeps it) under its kind:
//       orderPunch    an order punched (agent or customer)
//       confirmSO     Confirm SO after the punch (allocation starts)
//       cancelSO      an SO taken back
//       accountCreate a new account approved on WhatsApp
//       discountWrite a discount rule approved on WhatsApp
//       lossSubmit    a loss-billing approval request
//       partCreate    a new part from the data-entry desk
//       partRecheck   parts asked about while it was down: looked at again, answered in the chat
//   - HEALTH: the portal is checked every minute with a small read. While it
//     is down nothing is sent; the queue runs again the moment it answers.
//   - BACKOFF: each job is tried again after 1, 2, 4, 8, 15 and then every 30
//     minutes, for up to three days.
//   - DOWN OR REFUSED: a job that fails while the portal answers everything
//     else is not "the portal is down" — after three such tries the admins are
//     told plainly to check it (19 Oct, WA-MVCDKX6G: 797 tries over two days,
//     the approver told "portal down" while orders were being punched).
//   - NO DOUBLES: each handler first checks whether its job already happened
//     (an order, account, rule or request that exists) and carries on from
//     the step that failed.
//   - THE RESULT goes to whoever asked (say): inside their 24-hour window as
//     a text; outside it, an important result goes after the order_update
//     template and a small one waits until they write.
//   - A job that is done is cleared from the queue.

const store = require('../store');

const TICK_MS = 60 * 1000; // health check, and due jobs run
const BACKOFF_MIN = [1, 2, 4, 8, 15, 30];
const GIVE_UP_MS = 3 * 24 * 60 * 60 * 1000;
const UP_FAILS = 3;
const handlers = new Map(); // kind -> async (bot, item) => void (throws err.portalDown to stay queued)
// kind -> { lastTryAfterMs, giveUp(bot, item) }: after the three refusals, one
// more try that much later, then giveUp tells whoever is concerned in its own
// words (lossSubmit, founder 24 Oct: "after 3 retries ... resend after 5 min
// again, still fail then show one msg in plain").
const kindOpts = new Map();
let timer = null;
let running = false;
const health = { up: true, since: Date.now(), checkedAt: 0 };

function list() {
  const st = store.load();
  if (!Array.isArray(st.portalQueue)) st.portalQueue = [];
  return st.portalQueue;
}

const backoffMs = (tries) => BACKOFF_MIN[Math.min(Math.max(tries, 1), BACKOFF_MIN.length) - 1] * 60 * 1000;

// A job for later. `key` keeps one entry per job. `important`: its result goes
// out even when the person's 24-hour window is shut (template first).
function add({ kind, key, chatId, label, data, important = true }) {
  const q = list();
  if (q.some((x) => x.key === key)) return false;
  q.push({ kind, key, chatId: chatId || null, label: label || key, data: data || {}, important: important !== false, at: Date.now(), tries: 0, upFails: 0, nextAt: Date.now() + backoffMs(1) });
  store.save();
  store.log('portal-queue', `queued ${key} (${kind}) — the portal did not take it; tried again by itself`);
  return true;
}

function drop(key) {
  const q = list();
  const i = q.findIndex((x) => x.key === key);
  if (i >= 0) q.splice(i, 1);
  store.save();
}

const register = (kind, fn, opts) => {
  handlers.set(kind, fn);
  if (opts) kindOpts.set(kind, opts);
};
const isDown = (e) => Boolean(e && e.portalDown);

// Is the portal answering? A read nobody waits on.
async function portalUp() {
  const res = await require('../integrations/dealerPortal').searchByName('16510M65L10', 1).catch(() => null);
  return Boolean(res && !res.error);
}

async function checkHealth() {
  const up = await portalUp();
  health.checkedAt = Date.now();
  if (up !== health.up) {
    store.log('portal-queue', up ? `the Dealer Portal answers again (down ${Math.round((Date.now() - health.since) / 60000)} min) — ${list().length} job(s) waiting` : 'the Dealer Portal is not answering — jobs wait in the queue');
    health.up = up;
    health.since = Date.now();
    // Back up: everything waiting is due now.
    if (up) for (const item of list()) item.nextAt = Date.now();
    // ...and the stock checks paused while it was down go again now, not after the rest of their pause (5 Dec, live,
    // Chawala Motors: the portal was back at 10:35 IST, the pause ran to 10:39, and three part questions in between
    // got "confirm karke batata hoon" with nothing kept to answer them).
    if (up) {
      try {
        require('../integrations/dealerPortal').liftBrake();
      } catch (_) {
        /* only the pause */
      }
    }
  }
  return up;
}

async function runOnce(bot, { force = false } = {}) {
  if (running) return;
  const q = list();
  if (!q.length) return;
  running = true;
  try {
    if (!(await checkHealth())) return;
    for (const item of [...q]) {
      if (!force && item.nextAt && item.nextAt > Date.now()) continue;
      const fn = handlers.get(item.kind);
      if (!fn) {
        drop(item.key);
        continue;
      }
      item.tries += 1;
      try {
        delete item.lastWhy;
        await fn(bot, item);
        drop(item.key);
        store.log('portal-queue', `${item.key} done after ${item.tries} try(ies) — cleared from the queue`);
      } catch (e) {
        // What the portal said, in plain words, for the admins if it never goes (portalWhy: no codes, no JSON).
        item.lastWhy = require('./portalWhy').plainWhy(e).en;
        const old = Date.now() - item.at >= GIVE_UP_MS;
        // The portal answered a moment ago: is it down now, or is it only this job?
        const upNow = isDown(e) ? await portalUp() : false;
        if (isDown(e) && !upNow && !old) {
          health.up = false;
          health.since = Date.now();
          item.nextAt = Date.now() + backoffMs(item.tries);
          store.save();
          store.log('portal-queue', `${item.key}: the portal is down again — kept, next try in ${backoffMs(item.tries) / 60000} min`);
          break; // down: the rest wait for the health check too
        }
        if (isDown(e) && (upNow || old)) {
          item.upFails = (item.upFails || 0) + (upNow ? 1 : 0);
          if (item.upFails < UP_FAILS && !old) {
            item.nextAt = Date.now() + backoffMs(item.tries);
            store.save();
            store.log('portal-queue', `${item.key}: the portal is up but would not take it (${item.upFails}/${UP_FAILS}) — next try in ${backoffMs(item.tries) / 60000} min`);
            continue; // the rest still go
          }
          const ko = kindOpts.get(item.kind) || {};
          if (ko.lastTryAfterMs && !item.lastTry && !old) {
            item.lastTry = true;
            item.nextAt = Date.now() + ko.lastTryAfterMs;
            store.save();
            store.log('portal-queue', `${item.key}: refused ${item.upFails} times — one last try in ${Math.round(ko.lastTryAfterMs / 60000)} min`);
            continue;
          }
          drop(item.key);
          store.log('portal-queue', `${item.key}: ${old ? 'not through in three days' : 'the portal is up but will not take it'} — ${ko.giveUp ? 'told in plain words' : 'admins told'}, cleared from the queue`);
          if (ko.giveUp) await ko.giveUp(bot, item).catch((e2) => store.log('portal-queue', `${item.key}: could not tell: ` + String((e2 && e2.message) || e2).slice(0, 100)));
          else await tellRefused(bot, item, old);
          continue;
        }
        drop(item.key);
        store.log('portal-queue', `${item.key} failed: ` + String((e && e.message) || e).slice(0, 120));
        await say(bot, item, `${item.label}: Dealer Portal wapas aa gaya, par ye abhi bhi nahi ho paya. Kripya dobara try kijiye.`);
      }
    }
  } finally {
    running = false;
  }
}

// ---- the result, to whoever asked ----

const phoneOf = (chatId) => {
  const s = String(chatId || '');
  if (!/@(cloud|c\.us|s\.whatsapp\.net)$/.test(s) && !/^sim-\d+$/.test(s)) return null; // a group: no 24-hour window
  return s.replace(/^sim-/, '').split('@')[0].replace(/\D/g, '') || null;
};

const held = require('./chatState').slot('portalQueue.held', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 }); // phone -> [{ text, at }]

// Send a job's result to its chat. Inside the 24-hour window: as it is.
// Outside it: an important one after the order_update template; a small one
// waits until they write (deliverHeld). -> true when it went out.
async function say(bot, item, text, { important } = {}) {
  if (!item || !item.chatId || !bot || !bot.transport || !text) return false;
  const imp = important != null ? important : item.important !== false;
  const phone = phoneOf(item.chatId);
  const esc = require('./escalation');
  if (phone && esc.windowOpen && !esc.windowOpen(phone)) {
    if (!imp) {
      held.set(phone, [...(held.get(phone) || []), { text, at: Date.now() }]);
      store.log('portal-queue', `${item.key}: result kept for +${phone} until they write (24-hour window shut)`);
      return false;
    }
    const line = String(text).split('\n')[0].replace(/[*_~]/g, '').slice(0, 200);
    await esc.ensureWindow(bot.transport, phone, line, String(item.label || 'Update').slice(0, 60));
  }
  const id = await bot.transport.sendToChat(item.chatId, text).catch(() => null);
  if (bot.recordOutgoing) bot.recordOutgoing(item.chatId, id, text);
  return true;
}

// They wrote: whatever was kept for them goes now.
async function deliverHeld(bot, chatId, from) {
  const phone = String(from || '').replace(/\D/g, '');
  const kept = phone ? held.get(phone) : null;
  if (!kept || !kept.length) return 0;
  held.delete(phone);
  for (const k of kept) {
    const id = await bot.transport.sendToChat(chatId, k.text).catch(() => null);
    if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, k.text);
  }
  store.log('portal-queue', `+${phone} wrote: ${kept.length} kept result(s) sent`);
  return kept.length;
}

// The admins, and whoever asked, in plain words: the portal works, this one
// job it will not take — never "portal down", never a code.
async function tellRefused(bot, item, gaveUp = false) {
  if (!bot || !bot.transport) return;
  const what = item.data && item.data.name ? `${item.label} (${item.data.name})` : item.label;
  // WHAT THE PORTAL SAID, and the account checks only for an account (founder, 16 Nov, "explain this": DSC-PC12, a
  // discount the portal refused because the customer had a rule for it, told the admins to check state and PIN).
  const why = item.lastWhy && !/not answering/i.test(item.lastWhy) ? ` The portal says: ${item.lastWhy}.` : '';
  const check = item.kind === 'accountCreate' ? ' Please check its details on the portal (state, PIN, phone, email) and do it there by hand.' : ' Please do it on the portal by hand.';
  const admin = gaveUp
    ? `⚠️ *${what}* — the Dealer Portal did not take this in three days (tried ${item.tries} times).${why} Please do it on the portal by hand.`
    : `⚠️ *${what}* — the Dealer Portal is working, but it will not take this request (tried ${item.tries} times).${why}${check}`;
  for (const p of require('../config').adminNumbers || []) await bot.transport.sendText(p, admin).catch(() => null);
  await say(bot, item, `${what}: Dealer Portal chal raha hai, par ye request nahi le raha. Admin ko bata diya hai — wo details check karke portal pe kar denge.`, { important: true });
}

function start(bot) {
  if (timer) return;
  timer = setInterval(() => runOnce(bot).catch(() => {}), TICK_MS);
  if (timer.unref) timer.unref();
}

const isUp = () => health.up;

module.exports = { add, register, start, runOnce, isDown, isUp, list, say, deliverHeld, checkHealth, _tellRefused: tellRefused, _portalUp: portalUp, _health: health, _backoffMs: backoffMs };
