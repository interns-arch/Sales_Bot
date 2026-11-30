'use strict';
// IS THIS THE HELPER ASKING FOR A CUSTOMER'S AGENT TO BE CHANGED, or answering its preview? (founder, 30 Nov:
// Prateek Sir maps agents from WhatsApp — agent/tools/agentMapping.) A gate for WHO answers his message — the code that
// reads his part answers, or the agent with its tools — as his "group bana do" and stock list asks have; the agent then
// reads what he wants. A swipe onto a question, or "#id …", stays an answer.
function asked(m) {
  const said = String((m && m.body) || '');
  if (!said.trim()) return false;
  // His OK / NO to the preview carries its own id.
  if (/\bMAP-\d+\b/i.test(said)) return true;
  if ((m && m.contextId) || /^\s*#\d+/.test(said)) return false;
  return /\bagent\b/i.test(said) && /\b(change|badal\w*|badlo|kar\s*do|kardo|krdo|karo|set|map\w*|assign\w*|bana\s*do|lagao|laga\s*do|daal\s*do|shift)\b/i.test(said);
}

module.exports = { asked };
