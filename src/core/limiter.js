'use strict';
// HOW MANY AT ONCE (QA review, 7 Oct). Each chat already runs one message at a
// time (wa/relayPoller), but every chat ran in parallel with no ceiling — a
// burst of customers meant that many model turns, photo reads and portal calls
// at once on a box with half a CPU. A named pool of slots: work beyond the
// limit waits, in arrival order, for one to free.

const pools = new Map();

function pool(name, max) {
  if (!pools.has(name)) pools.set(name, { max: Math.max(1, max || 1), active: 0, queue: [] });
  const p = pools.get(name);
  if (max) p.max = Math.max(1, max);
  return p;
}

// Wait for a place, at most maxWaitMs and never past the chat turn's own end (core/turnDeadline):
// a waiter that gives up leaves the line and fails as a timeout (founder, 21 Nov: waiting had no limit,
// and turns that had already given up kept their place in line).
function waitTurn(p, maxWaitMs, what) {
  const ms = Math.min(maxWaitMs > 0 ? maxWaitMs : Infinity, require('./turnDeadline').left());
  if (ms === Infinity) return new Promise((ok) => p.queue.push(ok));
  return new Promise((ok, no) => {
    let timer = null;
    const go = () => {
      clearTimeout(timer);
      ok();
    };
    p.queue.push(go);
    timer = setTimeout(() => {
      const i = p.queue.indexOf(go);
      if (i >= 0) p.queue.splice(i, 1);
      no(new Error(`${what || 'queue'}: waited ${Math.round(ms / 1000)} s for a place — the operation was aborted due to timeout`));
    }, ms);
    if (timer.unref) timer.unref();
  });
}

async function run(name, max, fn, opts = {}) {
  const p = pool(name, max);
  // While, not if: a place freed for this waiter can be taken by a newcomer first.
  while (p.active >= p.max) await waitTurn(p, opts.maxWaitMs, opts.what || name);
  p.active++;
  try {
    return await fn();
  } finally {
    p.active--;
    const next = p.queue.shift();
    if (next) next();
  }
}

const stats = (name) => {
  const p = pools.get(name);
  return p ? { max: p.max, active: p.active, waiting: p.queue.length } : { max: 0, active: 0, waiting: 0 };
};

module.exports = { run, stats };
