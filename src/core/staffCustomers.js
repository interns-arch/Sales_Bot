'use strict';
// THE CUSTOMERS EACH OF OUR PEOPLE WORKS WITH (founder, 13 Nov: "when agent give customer name happening bot not search
// customer ... bot should learn if agent say again and again then after some time bot should understand that this is
// customer name not agent ask about what's happening"; live, Ronak: "Happening" four times got "Sab badhiya!", and only
// "Customer Name - Happening" opened the account).
//
// Every account a staff member opens is noted against their number. The staff agent is shown the names they work with,
// so a name that reads as a word ("Happening", "Perfect", "Royal") is known as a customer and searched. Nothing is
// guessed: the account is still found with find_customer, and the agent still confirms when several match.
const chatState = require('./chatState');

const slot = chatState.slot('staff.customers', { maxAgeMs: 90 * 24 * 60 * 60 * 1000 });
const KEEP = 40;
const SHOW = 25;
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// An account opened for them: counted, newest first.
function note(phone, account) {
  const k = ten(phone);
  if (k.length !== 10 || !account || !account.name) return;
  const rec = slot.get(k) || { at: Date.now(), list: [] };
  const id = Number(account.id || account.buyerId) || null;
  const name = String(account.name).trim();
  const was = rec.list.find((x) => (id && x.id === id) || x.name.toLowerCase() === name.toLowerCase());
  const row = { id: id || (was && was.id) || null, name, n: ((was && was.n) || 0) + 1, at: Date.now() };
  rec.list = [row, ...rec.list.filter((x) => x !== was)].slice(0, KEEP);
  rec.at = Date.now();
  slot.set(k, rec);
}

// Before this list was kept: what the activity log says they opened in the last two weeks, read once per number.
const seeded = new Set();
function seedFromLogs(phone) {
  const k = ten(phone);
  if (k.length !== 10 || seeded.has(k) || slot.get(k)) return;
  seeded.add(k);
  try {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(require('../config').dataDir, 'logs');
    const days = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-14);
    const re = new RegExp(`${k}@\\w+: use_customer (\\d+) (.+)$`);
    for (const f of days) {
      for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
        if (!line.includes(k) || !line.includes('use_customer')) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch (_) {
          continue;
        }
        const m = re.exec(String(e.msg || ''));
        if (m) note(k, { id: Number(m[1]), name: m[2].trim() });
      }
    }
  } catch (_) {
    /* no logs: the list starts now */
  }
}

// Their customers, most used and most recent first.
function of(phone) {
  seedFromLogs(phone);
  const rec = slot.get(ten(phone));
  if (!rec) return [];
  return [...rec.list].sort((a, b) => b.n - a.n || b.at - a.at).slice(0, SHOW);
}

// One line for the staff agent, or ''.
function block(phone) {
  const list = of(phone);
  if (!list.length) return '';
  return `[Customers this staff member works with (most used first): ${list.map((x) => x.name).join(', ')}. When no customer is chosen, a message that is one of these names — even one that reads as an ordinary word, like "Happening" — IS that customer: call find_customer with it; never answer it as small talk.]\n`;
}

module.exports = { note, of, block };
