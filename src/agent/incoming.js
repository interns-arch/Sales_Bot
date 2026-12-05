'use strict';
// WHAT THE CUSTOMER ACTUALLY DID — in words the model can read.
//
// A WhatsApp message is more than its text. Meta's messages webhook (read 24
// Sep) delivers, besides the words: which message this one swipe-replies to,
// that it was forwarded, that the words were a CAPTION under a photo, an emoji
// reaction on one of our messages, an EDIT of something they sent, a DELETION,
// a shared location or contact, a sticker, a product from our catalogue, an ad
// it came in from. The model only ever saw the text, so "2" swiped onto our
// "Kitne chahiye?" and "2" typed out of nowhere were the same message to it,
// and a 👍 on "Yahi chahiye, 20 pcs?" was nothing at all.
//
// So the message goes to the agent with short bracketed notes in front of it,
// and the prompt explains what each one means (agent/prompt.js, "WHATSAPP, AS
// IT REACHES YOU"). The notes describe; they never decide. What a reaction or
// an edit MEANS for the cart is the model's judgement, made with its tools.
//
// And a CATCH-UP. Some messages never reach the agent — a photo is read by the
// order pipeline, a customer form owns the chat until it is finished — and
// the agent's own memory has a hole where they were. Everything said in the
// chat since the agent last spoke is put in front of the next message it does
// see. The first time a chat reaches the agent at all, that is the recent
// conversation the template path had with them, so it does not start blind.
const conversation = require('../core/conversation');
const agentSeen = require('../core/chatState').slot('agentSeen');

function clip(t, n = 160) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// The message they swiped on, whole (3 Nov, live, Kalra: at 160 characters only the first part
// of a two-part cart was seen, so "Already arranged" on it took that part out).
const QUOTE_CHARS = 2000;

// A message that carries no text but still says something.
function isEvent(m) {
  return Boolean(
    m &&
      (m.reaction || m.edit || m.revoke || (m.contacts && m.contacts.length) || m.sticker || m.location || m.unsupported || m.order || m.system),
  );
}

// `quoted(id)` -> { dir: 'us' | 'customer', text } | null. The bot owns that
// memory (the last forty messages each way, by WhatsApp id); this only asks.
function which(quoted, id) {
  const q = typeof quoted === 'function' && id ? quoted(id) : null;
  return q && q.text ? q : null;
}
const whose = (q) => (q.dir === 'us' ? 'OUR' : 'THEIR OWN');

// The notes for one message, and the words themselves, as one block.
function envelope(m, { text, quoted, attachment } = {}) {
  const notes = [];
  // An update another app had us send them (POST /api/notify/customer):
  // the order it was about, so a reply to it is understood.
  const update = m && m.from && !m.isGroup ? require('../core/notifyContext').noteFor(m.from) : null;
  if (update) notes.push(update);

  // WHO IS SPEAKING IN A GROUP (founder, 28 Oct, "Test whapi 2": "Mera naam
  // kya hai" got "aapka naam mujhe nahi pata"). The group is one customer's
  // account; the writer is named so they can be answered as themselves.
  if (m.whapiGroup) {
    const g = require('../core/groupCustomer').get(String(m.chatId || '').replace(/~\d+$/, ''));
    notes.push(
      `[In the WhatsApp group${m.chatName && m.chatName !== 'WhatsApp group' ? ' "' + clip(m.chatName, 60) + '"' : ''}: written by ${m.profileName ? clip(m.profileName, 40) + ' ' : ''}(+${String(m.from || '').replace(/\D/g, '')}).` +
        (g ? ` This group is the account "${clip(g.name, 60)}" — parts, cart, orders and ledger are for that account, whoever in the group asks.]` : ' No account is linked to this group yet.]'),
    );
  }

  if (m.forwarded) {
    notes.push(
      m.forwarded === 'frequently'
        ? '[Forwarded many times — someone else wrote this]'
        : '[Forwarded — someone else wrote this]',
    );
  }
  if (m.referral) notes.push(`[Came in from our ad${m.referral.headline ? ': "' + clip(m.referral.headline, 80) + '"' : ''}]`);
  if (m.product) notes.push(`[Asked from a product in our WhatsApp catalogue: ${m.product.productId || 'unknown id'}]`);

  // A swipe-reply. Not for a reaction, which names its message separately.
  if (m.contextId && !m.reaction) {
    const q = which(quoted, m.contextId);
    notes.push(
      q
        ? `[Swipe-reply to ${whose(q)} earlier message: "${clip(q.text, QUOTE_CHARS)}"]`
        : '[Swipe-reply to an older message we no longer have on record]',
    );
  }

  if (m.reaction) {
    const q = which(quoted, m.reaction.messageId);
    const target = q ? `${whose(q)} message "${clip(q.text)}"` : 'one of our earlier messages';
    notes.push(m.reaction.emoji ? `[Reacted ${m.reaction.emoji} to ${target}]` : `[Took back their reaction on ${target}]`);
  }

  if (m.edit) {
    const q = which(quoted, m.edit.originalId);
    notes.push(`[EDITED their earlier message${q ? ' "' + clip(q.text) + '"' : ''} — the new version replaces it. It now reads:]`);
  }
  if (m.revoke) {
    const q = which(quoted, m.revoke.originalId);
    notes.push(`[DELETED their earlier message${q ? ' "' + clip(q.text) + '"' : ''} — they took it back]`);
  }

  if (m.caption) {
    const kind = m.mediaType === 'video' ? 'a video (we cannot watch videos)' : m.mediaType === 'document' ? 'a document' : 'a photo';
    notes.push(`[Sent ${kind}; the words below were written UNDER it]`);
  }
  if (m.location) {
    const l = m.location;
    const where = [l.name, l.address].filter(Boolean).join(', ');
    notes.push(`[Shared a location${where ? ': ' + clip(where, 120) : ''} (${l.lat}, ${l.lng})]`);
  }
  if (m.contacts && m.contacts.length) {
    notes.push(`[Shared contact${m.contacts.length > 1 ? 's' : ''}: ${m.contacts.map((c) => [c.name, c.phone].filter(Boolean).join(' ')).join('; ')}]`);
  }
  if (m.sticker) notes.push('[Sent a sticker]');
  if (m.unsupported) notes.push('[Sent something WhatsApp could not show us]');
  // A tap on our buttons or list: the words they saw, not just our id.
  if (m.choice && m.choice.title) {
    notes.push(`[Tapped "${clip(m.choice.title, 60)}"${m.choice.description ? ' — ' + clip(m.choice.description, 80) : ''} on our ${m.choice.from === 'list' ? 'list' : 'buttons'}]`);
  }
  if (m.order && m.order.items && m.order.items.length) {
    notes.push(`[Sent an order from our WhatsApp catalogue: ${m.order.items.map((i) => `${i.productId || '?'} × ${i.qty}`).join(', ')}${m.order.text ? ' — note: "' + clip(m.order.text, 100) + '"' : ''}]`);
  }
  if (m.system) notes.push(`[WhatsApp notice, not from the person: ${clip(m.system.body || m.system.type || 'system message', 140)}${m.system.newWaId ? ' (new number ' + m.system.newWaId + ')' : ''}]`);

  // WHAT AN ATTACHMENT SAID. Photos, documents and voice notes are read before
  // the agent sees the message (pipeline/media.readForAgent) and arrive here
  // as what they contain — never as a reply somebody else already wrote.
  if (attachment) notes.push(describeAttachment(attachment));

  const words = m.edit ? m.edit.text : text;
  return [...notes, String(words || '').trim()].filter(Boolean).join('\n');
}

function describeAttachment(a) {
  const listed = (lines) =>
    lines
      .slice(0, 60)
      .map((l, i) => `${i + 1}. ${l.item}${l.qtyMissing ? ' (no quantity given)' : ' x ' + l.qty}`)
      .join('\n') + (lines.length > 60 ? `\n… and ${lines.length - 60} more` : '');
  if (a.kind === 'voice') {
    if (a.transcript && a.previous && a.previous.transcript)
      return `[Sent a VOICE NOTE. What it says is below — written down by machine, so a part number in it may be misheard. Their voice note ${a.previous.secondsAgo} s before said: "${String(a.previous.transcript).replace(/\s+/g, ' ').slice(0, 600)}". If this one starts or ends mid-sentence, the two are ONE message cut in two: read them together, and answer only what was not answered already]`;
    return a.transcript
      ? '[Sent a VOICE NOTE. What it says is below — written down by machine, so a part number in it may be misheard]'
      : '[Sent a voice note we could not make out. If it matters, ask_a_person with reason "voice_note" — the recording goes with it]';
  }
  if (a.kind === 'photo') {
    if (a.forForm) return '[Sent a photo]';
    // Their payment screenshot, already with accounts (customerBot.paymentScreenshot).
    if (a.paymentShot) {
      return a.paymentShot.sent
        ? `[Sent a PAYMENT SCREENSHOT. It has already gone to our accounts team to check, as ${a.paymentShot.id} — do NOT call payment_done for it. Thank them warmly and say accounts are checking it and they will hear as soon as it is confirmed${a.paymentShot.held ? ', and then their held order goes ahead' : ''}. Never say it is received, confirmed or settled yourself]`
        : `[Sent a PAYMENT SCREENSHOT, but our accounts team could not be reached just now (${a.paymentShot.id}). Thank them, and ask_a_person so someone checks the payment — the screenshot goes with it]`;
    }
    // Several photos sent one after another: ONE message, answered once
    // (bots/customerBot answerCustomer).
    if (a.album > 1) {
      const head = `[Sent ${a.album} PHOTOS together — answer them as ONE list, in one reply: every part, in stock or not${a.unread ? `; ${a.unread} of the photos had no readable part number` : ''}.`;
      return a.lines && a.lines.length ? `${head} Together they read as ${a.lines.length} order line(s):\n${listed(a.lines)}]` : `${head} No part number could be read from any of them. If they want something from them, ask_a_person]`;
    }
    if (a.lines && a.lines.length) return `[Sent a PHOTO. It reads as ${a.lines.length} order line(s):\n${listed(a.lines)}]`;
    return `[Sent a photo; no part number could be read from it${a.note ? ' (' + a.note + ')' : ''}. If they want something from it, ask_a_person — the photo goes with it]`;
  }
  if (a.kind === 'document') {
    const name = a.fileName ? ` "${clip(a.fileName, 60)}"` : '';
    if (a.lines && a.lines.length) return `[Sent a document${name}. It lists ${a.lines.length} order line(s):\n${listed(a.lines)}]`;
    if (a.billParts) return `[Sent a document${name}: a bill / invoice with ${a.billParts} part line(s) on it. Do NOT check those parts on your own. Only if they ask about its parts (stock, availability, price, order them): parts_from_pdf. Otherwise ask what they want done with it]`;
    return `[Sent a document${name}; nothing in it could be read as an order${a.note ? ' (' + a.note + ')' : ''}]`;
  }
  return '[Sent an attachment]';
}

// One line for the conversation log, so the chat's own record — which the
// template path answers from, and the catch-up below reads — says what
// happened instead of logging a photo with a caption as if it were typed.
function forLog(m) {
  const body = String(m.body || '').trim();
  if (m.reaction) return m.reaction.emoji ? `(reacted ${m.reaction.emoji})` : '(took back a reaction)';
  if (m.edit) return `(edited a message) ${clip(m.edit.text, 250)}`;
  if (m.revoke) return '(deleted a message)';
  if (m.sticker) return '(sticker)';
  if (m.contacts && m.contacts.length) return '(shared a contact)';
  if (m.location && !body) return '(shared a location)';
  const kind =
    m.mediaType === 'image' ? 'photo' : m.mediaType === 'video' ? 'video' : m.mediaType === 'document' ? 'document' : m.voice ? 'voice note' : m.mediaType === 'audio' ? 'audio' : null;
  if (kind && body) return `(${kind}) ${body}`;
  if (kind) return `(${kind})`;
  return (m.forwarded ? '(forwarded) ' : '') + (body || `(${m.mediaType || 'message'})`);
}

// Everything said in this chat since the agent last spoke, other than the
// message it is answering now (recorded at `before`).
function catchUp(chatId, before) {
  const seen = (agentSeen.get(chatId) || {}).at || 0;
  const turns = conversation.turns(chatId).filter((t) => t.at > seen && (!before || t.at < before));
  if (!turns.length) return '';
  // A PERSON AT THE SHOP ANSWERED SOME OF IT (core/takeover, founder, 28 Oct):
  // their lines are what the customer was told, by us — taken as said, never
  // asked again. Facts in them (price, stock, a date) are checked with the
  // tools before they are repeated.
  const admin = turns.some((t) => t.role === 'admin');
  return (
    (admin
      ? "[Earlier in this chat, before this message reached you. A person at our shop (\"Admin\") took this chat over for a while and replied by hand — the customer saw those lines as our replies. Carry on from them: never ask again what the customer already told, keep what the admin promised, and check any price, stock or date with the tools before you repeat it:\n"
      : "[Earlier in this chat, answered by the shop's order desk before this message reached you:\n") +
    turns.map((t) => `${t.role === 'customer' ? 'Customer' : t.role === 'admin' ? 'Admin' + (t.by ? ' (' + t.by + ')' : '') : 'Us'}: ${clip(t.text, 300)}`).join('\n') +
    ']'
  );
}

// The agent has spoken; everything up to now is in its own memory.
function markSeen(chatId) {
  if (chatId) agentSeen.set(chatId, { at: Date.now() });
}

// The whole input for one agent turn.
function forAgent(m, { text, quoted, before, attachment } = {}) {
  return [catchUp(m.chatId, before), envelope(m, { text, quoted, attachment })].filter(Boolean).join('\n\n');
}

// THE PHOTO BEING TALKED ABOUT. A question about a photo reaches a person
// with the photo, or he is asked to name a part from the words "label photo".
// Held per chat, the way core/voiceNote holds a recording.
const photos = new Map();
function holdPhoto(chatId, photo) {
  if (chatId && photo && photo.base64) photos.set(chatId, { ...photo, at: Date.now() });
}
function heldPhoto(chatId) {
  const p = photos.get(chatId);
  return p && Date.now() - p.at < 30 * 60 * 1000 ? { base64: p.base64, mime: p.mime } : null;
}
function dropPhoto(chatId) {
  photos.delete(chatId);
}

module.exports = { envelope, forLog, catchUp, markSeen, forAgent, isEvent, holdPhoto, heldPhoto, dropPhoto, describeAttachment };
