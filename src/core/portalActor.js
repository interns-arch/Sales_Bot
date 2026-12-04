'use strict';
// WHO IS ACTING, FOR THE DEALER PORTAL (founder, 4 Dec: "anything happen from any agent bot always use his login like
// order punch, advance order, loss billing, part enq, everything"). The number a message came from, kept for
// everything done while it is handled (an AsyncLocalStorage), so a portal call with no login of its own goes on
// that agent's own portal login (integrations/dealerPortal asActor). A customer's number has no login: as before.
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();

// Runs fn with `phone` as the one acting.
function run(phone, fn) {
  const p = String(phone || '').replace(/\D/g, '');
  return als.run({ phone: p.length >= 10 ? p : null }, fn);
}
// The number acting now, or null.
function phone() {
  const s = als.getStore();
  return (s && s.phone) || null;
}

module.exports = { run, phone };
