'use strict';
// WORK FOR A TURN THAT HAS GIVEN UP LEAVES THE QUEUE (founder, 21 Nov; live: from 14:53 IST the stock-check queue
// stayed full for three hours, and every turn that timed out at 90 s and said "dobara bhej dijiye" left its stock
// check waiting in line, for a reply nobody would get). A chat turn runs inside run(ms, fn); anything it starts —
// tools, stock checks, price calls — can ask left() how long its turn still has. A wait in a queue stops there.
// Background work (a long list, core/patience) is detached: it has no turn waiting on it.
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

// A SLOW PORTAL, SAID TO THE CHAT ONCE A TURN (founder, 30 Nov: "after 45 sec still not get response bot retry for
// another 45 sec and tell agent/customer we are checking. please wait a minute"): the turn's runner gives a way to
// send a line to its chat (opts.say); core/availability calls pleaseWait() before it tries the price check again.
const WAIT_HI = 'Hum check kar rahe hain, ek minute rukiye 🙏';
const WAIT_EN = 'We are checking — please wait a minute 🙏';

module.exports = {
  // fn runs with a deadline ms from now. opts.say(text): a line to this turn's chat; opts.lang: 'en' | 'hi'.
  run: (ms, fn, opts = {}) => als.run({ until: Date.now() + Math.max(0, Number(ms) || 0), say: opts.say || null, lang: opts.lang || 'hi', waited: false }, fn),
  // "Please wait a minute" to this turn's chat — once a turn; nothing outside a turn. -> true when said.
  pleaseWait: async () => {
    const s = als.getStore();
    if (!s || !s.say || s.waited) return false;
    s.waited = true;
    try {
      await s.say(s.lang === 'en' ? WAIT_EN : WAIT_HI);
      return true;
    } catch (_) {
      return false;
    }
  },
  // fn runs with no turn deadline (work that goes on after the turn).
  detach: (fn) => als.run(null, fn),
  // ms the current turn still has; Infinity outside a turn.
  left: (now = Date.now()) => {
    const s = als.getStore();
    return s && s.until ? Math.max(0, s.until - now) : Infinity;
  },
};
