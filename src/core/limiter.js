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

async function run(name, max, fn) {
  const p = pool(name, max);
  if (p.active >= p.max) await new Promise((ok) => p.queue.push(ok));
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
