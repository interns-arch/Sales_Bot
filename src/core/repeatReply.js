'use strict';
// THE SAME MESSAGE AGAIN, WORD FOR WORD, IN ANY CHAT (founder, 14 Nov: "i want this changes foe everywhere all group,
// agent msg customer msg everywhere"; live, Kalra Motor 16:57: "Send available items" got the list posted a minute
// before, which the group's repeat filter held back, and they got nothing). A reply that is what this chat was just
// sent is never an answer: the agent is told so and writes again. Only where the repeat would be dropped (a Whapi group,
// the filter's own test): elsewhere "cart dikhao" twice may rightly get the same cart, and the model's reply check
// (agent/verifier) stops a list sent back for a go-ahead in every chat.

function same(chatId, reply) {
  const body = String(reply || '').trim();
  if (body.length < 15 || !chatId) return false;
  try {
    const id = String(chatId);
    const w = id.match(/^wag-(\d+)@whapi/);
    if (w) return require('../integrations/whapi').alreadyPosted(w[1], body);
  } catch (_) {
    /* a doubt never stops a reply */
  }
  return false;
}

const FIX =
  'it is word for word the message this chat already got from you moments ago, so it answers nothing (in a group it would not even reach them). Read what they ask NOW and do that — a go-ahead for what is in stock is the order for those parts — or answer their new question in a new message';

module.exports = { same, FIX };
