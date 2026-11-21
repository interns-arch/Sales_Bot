'use strict';
// A LONG LIST RUNS IN THE BACKGROUND, WITH NO ONE ON A CHAT TURN WAITING (founder, 11 Nov; live, Shubham Singh Rajput
// and Ronak: 30 Maruti parts in two calls of 15, every call cut off at 20 seconds, and an empty "Complete list").
// Inside run(), the portal's stock and price calls go in smaller batches and are waited on for longer. Everyone else
// keeps the normal batch and wait.
const { AsyncLocalStorage } = require('async_hooks');
const config = require('../config');

const als = new AsyncLocalStorage();
const on = () => als.getStore() === true;

module.exports = {
  // A list runs on after the chat turn that started it: no turn deadline (core/turnDeadline).
  run: (fn) => require('./turnDeadline').detach(() => als.run(true, fn)),
  on,
  batch: (normal) => (on() ? config.dealerPortal.listBatch : normal),
  timeoutMs: () => (on() ? config.dealerPortal.listTimeoutMs : 0),
};
