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
        if (isDown(e) && Date.now() - item.at < GIVE_UP_MS) {
          store.save();
          store.log('portal-queue', `${item.key}: portal down again — kept`);
          break; // down again: the rest wait too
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

function start(bot) {
  if (timer) return;
  timer = setInterval(() => runOnce(bot).catch(() => {}), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { add, register, start, runOnce, isDown, list, _portalUp: portalUp };
