'use strict';
// WORK FOR A TURN THAT HAS GIVEN UP LEAVES THE QUEUE (founder, 21 Nov; live: from 14:53 IST the stock-check queue
// stayed full for three hours, and every turn that timed out at 90 s and said "dobara bhej dijiye" left its stock
// check waiting in line, for a reply nobody would get). A chat turn runs inside run(ms, fn); anything it starts —
// tools, stock checks, price calls — can ask left() how long its turn still has. A wait in a queue stops there.
// Background work (a long list, core/patience) is detached: it has no turn waiting on it.
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

module.exports = {
  // fn runs with a deadline ms from now.
  run: (ms, fn) => als.run({ until: Date.now() + Math.max(0, Number(ms) || 0) }, fn),
  // fn runs with no turn deadline (work that goes on after the turn).
  detach: (fn) => als.run(null, fn),
  // ms the current turn still has; Infinity outside a turn.
  left: (now = Date.now()) => {
    const s = als.getStore();
    return s && s.until ? Math.max(0, s.until - now) : Infinity;
  },
};
