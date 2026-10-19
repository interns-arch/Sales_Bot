'use strict';
// WHEN THE DEALER PORTAL IS DOWN, THE REQUEST WAITS FOR IT (founder, 15 Oct:
// "if the dealer portal is not working or it is down use the queues to store
// request and hit when the server is back" — Prateek Sir's OK WA-MV8D51SN hit
// a 502 and was simply lost). A request the portal could not take because it
// was down is kept here, saved with the bot's state so a restart keeps it,
// and run again once the portal answers. Whoever asked is told when it went
// through.
//
// Each kind has its handler (register): it runs the request again and says
// what happened. A handler that meets the portal down again leaves it queued.

const store = require('../store');

const EVERY_MS = 3 * 60 * 1000;
const GIVE_UP_MS = 3 * 24 * 60 * 60 * 1000;
// Failing while the portal answers everything else: not the portal being down
// but this request it will not take (19 Oct, WA-MVCDKX6G: 797 tries over two
// days, the approver told "portal down" while orders were being punched).
// After this many such tries the admins are told plainly and it is dropped.
const UP_FAILS = 3;
const handlers = new Map(); // kind -> async (bot, item) => void (throws err.portalDown to stay queued)
let timer = null;
let running = false;

function list() {
  const st = store.load();
  if (!Array.isArray(st.portalQueue)) st.portalQueue = [];
  return st.portalQueue;
}

// A request for later. `key` keeps one entry per request.
function add({ kind, key, chatId, label, data }) {
  const q = list();
  if (q.some((x) => x.key === key)) return false;
  q.push({ kind, key, chatId: chatId || null, label: label || key, data: data || {}, at: Date.now(), tries: 0 });
  store.save();
  store.log('portal-queue', `queued ${key} (${kind}) — the portal is down`);
  return true;
}

const register = (kind, fn) => handlers.set(kind, fn);
const isDown = (e) => Boolean(e && e.portalDown);

// Is the portal answering? A read nobody waits on.
async function portalUp() {
  const res = await require('../integrations/dealerPortal').searchByName('16510M65L10', 1).catch(() => null);
  return Boolean(res && !res.error);
}

async function runOnce(bot) {
  if (running) return;
  const q = list();
  if (!q.length) return;
  running = true;
  try {
    if (!(await portalUp())) return;
    for (const item of [...q]) {
      const fn = handlers.get(item.kind);
      const drop = () => {
        const i = list().findIndex((x) => x.key === item.key);
        if (i >= 0) list().splice(i, 1);
        store.save();
      };
      if (!fn) {
        drop();
        continue;
      }
      item.tries += 1;
      try {
        await fn(bot, item);
        drop();
        store.log('portal-queue', `${item.key} went through after ${item.tries} try(ies)`);
      } catch (e) {
        // The portal answered a moment ago: is it down now, or is it only this request?
        const upNow = isDown(e) ? await portalUp() : false;
        if (isDown(e) && !upNow && Date.now() - item.at < GIVE_UP_MS) {
          store.save();
          store.log('portal-queue', `${item.key}: portal down again — kept`);
          break; // down again: the rest wait too
        }
        if (isDown(e) && upNow) {
          item.upFails = (item.upFails || 0) + 1;
          if (item.upFails < UP_FAILS) {
            store.save();
            store.log('portal-queue', `${item.key}: the portal is up but would not take it (${item.upFails}/${UP_FAILS}) — kept`);
            continue; // the rest still go
          }
          drop();
          store.log('portal-queue', `${item.key}: the portal is up but will not take it — admins told, dropped`);
          await tellRefused(bot, item);
          continue;
        }
        drop();
        store.log('portal-queue', `${item.key} failed: ` + String((e && e.message) || e).slice(0, 120));
        if (item.chatId && bot && bot.transport) {
          const text = `${item.label}: Dealer Portal wapas aa gaya, par ye abhi bhi nahi ho paya. Kripya dobara try kijiye.`;
          await bot.transport.sendToChat(item.chatId, text).catch(() => null);
        }
      }
    }
  } finally {
    running = false;
  }
}

// The admins, and whoever asked, in plain words: the portal works, this one
// request it will not take — never "portal down", never a code.
async function tellRefused(bot, item) {
  if (!bot || !bot.transport) return;
  const what = item.data && item.data.name ? `${item.label} (${item.data.name})` : item.label;
  const admin = `⚠️ *${what}* — the Dealer Portal is working, but it will not take this request (tried ${item.tries} times). Please check its details on the portal (state, PIN, phone, email) and do it there by hand.`;
  for (const p of require('../config').adminNumbers || []) await bot.transport.sendText(p, admin).catch(() => null);
  if (item.chatId) {
    const text = `${what}: Dealer Portal chal raha hai, par ye request nahi le raha. Admin ko bata diya hai — wo details check karke portal pe kar denge.`;
    const id = await bot.transport.sendToChat(item.chatId, text).catch(() => null);
    if (bot.recordOutgoing) bot.recordOutgoing(item.chatId, id, text);
  }
}

function start(bot) {
  if (timer) return;
  timer = setInterval(() => runOnce(bot).catch(() => {}), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { add, register, start, runOnce, isDown, list, _portalUp: portalUp };
