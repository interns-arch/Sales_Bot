'use strict';
// THE GROUP'S OWN CONVERSATION, IN FRONT OF EVERY GROUP REPLY (founder, 29 Oct:
// "in group bot understand the all the group msg context and reply
// accordingly"). Live that morning, CARTRENDS🤝CAR SHOPPE: the customer asked
// for the credit note against invoice 4158, then "@… कृपया जवाब दे" and "और इसके
// price भी बता दें" — each answered alone ("kaun sa part?"), and the first a
// nudge to one of our people, not to the bot at all.
//
// Each turn in a group now carries the last messages in it — everyone's, the
// bot's own included, each with who wrote it (the customer, or our staff by
// name) — and how to read the one in hand against them: what "iska", "wahi",
// "please reply" point to, and when a message is for someone else (an
// @mention, our staff by name, our staff talking to the customer), in which
// case the bot answers only with something the asker needs now, else
// "(no reply)".
const LAST = 15;
const WITHIN_MS = 24 * 60 * 60 * 1000;

// A group chat: Whapi, SensiBot or a WhatsApp group id, or a member's key in one.
const isGroupChat = (chatId) => /@whapi|@sensibot|@g\.us/.test(String(chatId || ''));
const groupIdOf = (chatId) => {
  const s = String(chatId || '');
  const g = require('./groupChat').groupOf(s);
  return g || s;
};

function hhmm(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
}

// Who wrote it, as a person in the group would say it.
function whoWrote(row) {
  if (row.dir === 'out') return 'Bot (you)';
  const p = String(row.phone || '');
  const staff = p ? require('./staffDirectory').whoIsSync(p) : null;
  if (staff && staff.staff) return `${staff.name || '+' + p} (our staff)`;
  const name = String(row.sender || '').trim();
  return `${name || 'Customer'} (+${p})`;
}

// The last messages of the group as lines, "HH:MM who: text", oldest first —
// the message in hand (`current`) left out. [] when not a group or none.
function recentLines(chatId, current = '') {
  if (!isGroupChat(chatId)) return [];
  let rows = [];
  try {
    rows = require('./chatLog').messages(groupIdOf(chatId), { limit: 60 });
  } catch (_) {
    return [];
  }
  const since = Date.now() - WITHIN_MS;
  rows = rows.filter((r) => r && r.dir !== 'note' && new Date(r.at).getTime() >= since && String(r.text || '').trim());
  // The message in hand is logged before this turn: not repeated as history.
  const cur = String(current || '').trim();
  if (rows.length && rows[rows.length - 1].dir === 'in' && cur && String(rows[rows.length - 1].text || '').trim() === cur) rows = rows.slice(0, -1);
  return rows.slice(-LAST).map((r) => `${hhmm(r.at)} ${whoWrote(r)}: ${String(r.text).replace(/\s+/g, ' ').trim().slice(0, 260)}`);
}

// THE LONGER CONVERSATION, FOR THE AGENT (founder, 6 Nov: "bot must store group msg context in long term
// and understand whole conversation"). Every message is kept for good (core/chatLog, bot_chat_messages);
// the agent now reads the last LONG_LAST of the past LONG_DAYS from there, everyone's, the bot's and our
// staff's, not 15 of the last day. The file's last day when the database cannot be read.
const LONG_LAST = 40;
const LONG_DAYS = 7;
async function longLines(chatId, current = '') {
  if (!isGroupChat(chatId)) return [];
  let rows = [];
  try {
    rows = await require('./chatLog').historyMessages(groupIdOf(chatId), { limit: 200 });
  } catch (_) {
    return recentLines(chatId, current);
  }
  const since = Date.now() - LONG_DAYS * 24 * 60 * 60 * 1000;
  rows = (rows || []).filter((r) => r && r.dir !== 'note' && new Date(r.at).getTime() >= since && String(r.text || '').trim());
  const cur = String(current || '').trim();
  if (rows.length && rows[rows.length - 1].dir === 'in' && cur && String(rows[rows.length - 1].text || '').trim() === cur) rows = rows.slice(0, -1);
  if (!rows.length) return recentLines(chatId, current);
  const day = (iso) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
  return rows.slice(-LONG_LAST).map((r) => `${day(r.at)} ${hhmm(r.at)} ${whoWrote(r)}: ${String(r.text).replace(/\s+/g, ' ').trim().slice(0, 300)}`);
}
async function longBlock(chatId, current = '') {
  const lines = await longLines(chatId, current).catch(() => recentLines(chatId, current));
  return lines.length ? wrap(lines) : '';
}

// -> the block to put before the message in hand, or '' when there is nothing
// earlier in the group (or it is not a group). `current` is the message in hand,
// left out of the list.
function block(chatId, current = '') {
  const lines = recentLines(chatId, current);
  if (!lines.length) return '';
  return wrap(lines);
}
function wrap(lines) {
  return (
    '[THE GROUP CONVERSATION SO FAR — the last messages in this WhatsApp group, oldest first, everyone\'s and yours:\n' +
    lines.join('\n') +
    '\nRead the message below against this. "iska / iske / wahi / ye wala / its price" point to what was just said here; "please reply / jawab do / kya hua" is about the last thing asked that is still open — say where that stands (with whom, from what a tool or the conversation says) instead of asking what they want. ' +
    'You and our staff are ONE team: what our staff said or promised in this group stands — never repeat it, contradict it or do it again; add only what is still open. ' +
    'A message that is for someone else — it @mentions a person (@ and digits), names one of our staff ("Dinesh ji", "Roshan ji"), or is our staff talking to the customer — is not for you: answer it only when you can give something the asker needs right now (a price, stock, an order or bill status); otherwise reply exactly (no reply). Never answer one message as if the conversation started with it.]\n'
  );
}

module.exports = { block, longBlock, recentLines, isGroupChat, _longLines: longLines, whoWrote };
