'use strict';
// IS THIS THE HELPER ASKING FOR A CUSTOMER'S AGENT TO BE CHANGED, or answering its preview? (founder, 30 Nov:
// Prateek Sir maps agents from WhatsApp — agent/tools/agentMapping.) A gate for WHO answers his message — the code that
// reads his part answers, or the agent with its tools — as his "group bana do" and stock list asks have; the agent then
// reads what he wants. A swipe onto a question, or "#id …", stays an answer.
// A NUMBERED LIST THE AGENT JUST SHOWED HIM (founder, 30 Nov; live: "Pitzo ka agent Prateek ko bana do" -> three
// Pitzo accounts -> his "1." went to the code reading his part answers and got "koi order pending nahi hai").
const listShown = require('./chatState').slot('helper.listShown', { maxAgeMs: 15 * 60 * 1000 }); // chatId -> { at, n }
function noteReply(chatId, reply) {
  const n = (String(reply || '').match(/^\s*\*?\d{1,2}[.)]/gm) || []).length;
  if (chatId && n >= 2) listShown.set(chatId, { at: Date.now(), n });
  else if (chatId) listShown.delete(chatId);
}
function pickOfList(m) {
  const s = listShown.get(m && m.chatId);
  if (!s || Date.now() - s.at > 15 * 60 * 1000 || (m && m.contextId)) return false;
  const k = String((m && m.body) || '').trim().match(/^(\d{1,2})\s*[.)]?$/);
  return Boolean(k && Number(k[1]) >= 1 && Number(k[1]) <= s.n);
}

function asked(m) {
  const said = String((m && m.body) || '');
  if (!said.trim()) return false;
  if (pickOfList(m)) return true;
  // His OK / NO to the preview carries its own id.
  if (/\bMAP-\d+\b/i.test(said)) return true;
  if ((m && m.contextId) || /^\s*#\d+/.test(said)) return false;
  return /\bagent\b/i.test(said) && /\b(change|badal\w*|badlo|kar\s*do|kardo|krdo|karo|set|map\w*|assign\w*|bana\s*do|lagao|laga\s*do|daal\s*do|shift)\b/i.test(said);
}

module.exports = { asked, noteReply, pickOfList };
