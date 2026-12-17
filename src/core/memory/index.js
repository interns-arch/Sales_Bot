'use strict';
// THE LONG MEMORY, AS THE MODEL SEES IT (founder, 17 Dec). core/memory/episodes writes down each finished
// conversation; core/memory/profile keeps what this customer prefers. Here they become one block in front of a
// customer's message: the profile, their last RECENT episodes, and up to RELEVANT older ones closest in meaning to
// what they just wrote. About 1,000–1,300 tokens at most.
//
// It is background, never evidence: price, stock and the cart are always fetched fresh, and the block says so.
// MEMORY_RECALL=off leaves it out (memory is still written).
const mem = require('./store');
const store = require('../../store');

const on = () => String(process.env.MEMORY_RECALL || 'on').trim().toLowerCase() !== 'off';
const RECENT = () => Number(process.env.MEMORY_RECALL_RECENT || 5);
const RELEVANT = () => Number(process.env.MEMORY_RECALL_RELEVANT || 3);
const MAX_CHARS = 5000;

// The key a chat's messages are kept under (core/chatLog.keyOf): the number for a 1:1 chat, the group id for a group.
function keyFor(chatId, phone) {
  const c = String(chatId || '');
  if (/@g\.us|@whapi|@sensibot/.test(c)) return c.replace(/~\d+$/, '');
  const d = String(phone || c.split('@')[0] || '').replace(/\D/g, '');
  return d || c;
}

const day = (iso) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' });
function epLine(e) {
  const bits = [e.summary];
  if (e.orders && e.orders.length) bits.push('orders: ' + e.orders.join(', '));
  if (e.open) bits.push('still open then: ' + e.open);
  return `- ${day(e.startedAt)} (${e.outcome || 'other'}, ${e.messages} msgs): ${bits.join(' · ')}`;
}

let embedder = async (text) => require('../kb/embeddings').embed(text);

// -> the block, or '' when there is nothing to remember (or recall is off). Never throws, never slow: the
// embedding for "relevant" gets 1.5 s, then it goes without.
async function block(chatId, { phone, said } = {}) {
  if (!on()) return '';
  try {
    const key = keyFor(chatId, phone);
    if (!key) return '';
    const [prof, recent] = await Promise.all([require('./profile').get(key), mem.recentEpisodes(key, RECENT())]);
    let older = [];
    if (said && String(said).trim().length >= 3 && RELEVANT() > 0 && recent.length >= RECENT()) {
      const vec = await Promise.race([embedder(String(said).slice(0, 500)).catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))]);
      if (vec) older = (await mem.similarEpisodes(key, vec, RELEVANT(), recent.map((e) => e.id).filter((x) => x != null))).filter((e) => e.score == null || e.score >= 0.55);
    }
    const p = require('./profile').forPrompt(prof.profile);
    if (!p && !recent.length && !older.length) return '';
    const lines = ['[WHAT WE REMEMBER ABOUT THIS CHAT FROM EARLIER CONVERSATIONS — background only. Prices, stock, discounts and the cart are NEVER taken from here: always fetch them fresh. Do not recite this to them; use it to understand what they mean and what they usually want.]'];
    if (p) lines.push('Profile: ' + p);
    if (recent.length) lines.push('Last conversations (newest first):', ...recent.map(epLine));
    if (older.length) lines.push('Older conversations that match what they wrote now:', ...older.map(epLine));
    let out = lines.join('\n');
    if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS - 1) + '…';
    return out + '\n\n';
  } catch (e) {
    store.log('memory', 'recall failed: ' + String((e && e.message) || e).slice(0, 100));
    return '';
  }
}

function start() {
  require('./episodes').start();
}

module.exports = { block, keyFor, start, on, episodes: require('./episodes'), profile: require('./profile'), store: mem, _setEmbedder: (fn) => (embedder = fn || (async (text) => require('../kb/embeddings').embed(text))) };
