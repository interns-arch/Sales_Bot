'use strict';
// Group ids a message has come from, so a reply goes back as a group message.
const HEARD_GROUPS = new Set();
// Official WhatsApp Cloud API transport (Meta Graph API).
// Same surface as the linked-device transports:
//   start(), sendText(number, text), sendToChat(chatId, text),
//   onMessage(handler), status()
// Receiving needs the webhook route (console/server.js mounts
// GET+POST /webhook/wa) reachable on a PUBLIC https URL — Meta se
// configure hota hai. Sending works standalone (24h service window
// ya approved template ke andar).
const config = require('../config');
const store = require('../store');
const seen = require('../core/seen');
const pyMirror = require('./pyMirror');
const pyTrace = require('./pyTrace');
// Every outgoing word passes through this: no backend code reaches a person (core/safeText).
const { clean } = require('../core/safeText');
// And a customer never reads our people's names: their department (core/teamNames).
// Our fixed stock lines in the chat's own words (core/readerWords).
const forReader = (text, to) => require('../core/readerWords').hinglish(require('../core/teamNames').forReader(text, to), to);
// Something we posted in a Whapi group: the customer's last word there has had an answer (core/cartNudge). -> id
const spokeIn = (chatId, id) => {
  if (id) {
    try {
      require('../core/cartNudge').spoke(chatId);
    } catch (_) {
      /* a reminder's bookkeeping only */
    }
  }
  return id;
};
// "Namaste" once a day to a chat, then the words as a person says them (core/greetOnce).
const greetOnce = (text, to) => require('../core/greetOnce').once(text, to);

const GRAPH = 'https://graph.facebook.com/v23.0';
// A file upload to Meta has a time limit (21 Nov: it had none, and a stuck upload held its chat).
const MEDIA_UPLOAD_MS = parseInt(process.env.CLOUD_MEDIA_UPLOAD_TIMEOUT_MS || '90000', 10);
const FILE_RETRY_MS = 2000;
// Paid templates only when WA_TEMPLATES=on (founder, 30 Nov: "stop sending template"); a template's words, as text.
const templatesOn = () => /^on$/i.test(String(process.env.WA_TEMPLATES || '').trim());
const templateWords = (components) =>
  (components || [])
    .filter((c) => c && c.type === 'body')
    .flatMap((c) => (c.parameters || []).map((p) => (p && p.type === 'text' ? String(p.text || '').trim() : '')))
    .filter(Boolean)
    .join('\n');

// The parts of an inbound message that are not plain text, as Meta documents
// them (developers.facebook.com, "messages webhook reference", read 24 Sep).
// Every field is null/false when absent, so a handler can test it directly.
function whatsappExtras(msg) {
  const ctx = msg.context || {};
  const inner = (msg.edit && msg.edit.message) || {};
  const captionOf = (x) => (x && (x.image || x.video || x.document) && (x.image || x.video || x.document).caption) || null;
  return {
    // The words under a photo, video or document. `body` carries them too, as
    // it always has; this says that they WERE a caption, which "3pise" typed
    // on its own and "3pise" under a photo of the part are not.
    caption: captionOf(msg),
    // Sent on from someone else — a mechanic's list, another dealer's message.
    // Meta distinguishes forwarded (up to 5 hops) from frequently forwarded.
    forwarded: ctx.frequently_forwarded ? 'frequently' : ctx.forwarded ? 'forwarded' : null,
    // An emoji on one of OUR messages (Meta: within the last 30 days). No
    // emoji means they took a reaction back.
    reaction: msg.reaction ? { messageId: msg.reaction.message_id || null, emoji: msg.reaction.emoji || null } : null,
    // They edited a message they sent (Meta: within 15 minutes). The new
    // version is here; the original is identified by id.
    edit: msg.edit
      ? {
          originalId: msg.edit.original_message_id || null,
          text: (inner.text && inner.text.body) || captionOf(inner) || '',
          type: inner.type || null,
        }
      : null,
    // They deleted a message they sent (Meta: within two days).
    revoke: msg.revoke ? { originalId: msg.revoke.original_message_id || null } : null,
    contacts: Array.isArray(msg.contacts)
      ? msg.contacts.map((c) => ({
          name: (c.name && (c.name.formatted_name || [c.name.first_name, c.name.last_name].filter(Boolean).join(' '))) || null,
          phone: ((c.phones || [])[0] && (c.phones[0].wa_id || c.phones[0].phone)) || null,
        }))
      : null,
    sticker: Boolean(msg.sticker),
    // A voice recording, as opposed to an audio file they attached.
    voice: Boolean(msg.audio && msg.audio.voice),
    // Asked from a product in our WhatsApp catalogue.
    product: ctx.referred_product
      ? { catalogId: ctx.referred_product.catalog_id || null, productId: ctx.referred_product.product_retailer_id || null }
      : null,
    // Arrived through a Click-to-WhatsApp ad.
    referral: msg.referral ? { headline: msg.referral.headline || null, body: msg.referral.body || null, url: msg.referral.source_url || null } : null,
    // Something WhatsApp itself could not show us (Meta type "unsupported").
    unsupported: msg.type === 'unsupported',
    // WHAT THEY TAPPED (Meta: interactive button_reply / list_reply, and a
    // template's quick-reply "button"). `body` holds our id for the handlers;
    // this keeps the words they saw on it ("2. 55311M76G21", "✅ Approve").
    choice:
      msg.interactive && (msg.interactive.button_reply || msg.interactive.list_reply)
        ? {
            id: (msg.interactive.button_reply || msg.interactive.list_reply).id || null,
            title: (msg.interactive.button_reply || msg.interactive.list_reply).title || null,
            description: (msg.interactive.list_reply && msg.interactive.list_reply.description) || null,
            from: msg.interactive.list_reply ? 'list' : 'button',
          }
        : msg.button
          ? { id: msg.button.payload || null, title: msg.button.text || null, description: null, from: 'template' }
          : null,
    // A CART FROM OUR CATALOGUE (Meta type "order"): what they picked, each
    // with its quantity and the price the catalogue showed.
    order: msg.order
      ? {
          catalogId: msg.order.catalog_id || null,
          text: msg.order.text || null,
          items: (msg.order.product_items || []).map((p) => ({ productId: p.product_retailer_id || null, qty: Number(p.quantity) || 1, price: p.item_price != null ? Number(p.item_price) : null, currency: p.currency || null })),
        }
      : null,
    // WHATSAPP ITSELF, not the person (Meta type "system"): "changed their
    // phone number from … to …", with the new number.
    system: msg.system ? { body: msg.system.body || null, type: msg.system.type || null, newWaId: msg.system.wa_id || msg.system.new_wa_id || null } : null,
  };
}

class CloudTransport {
  constructor(botKey, label) {
    this.botKey = botKey;
    this.label = label;
    this.number = config.bots[botKey].number;
    this.mode = 'CLOUD';
    this.state = 'send-ready (webhook pending)';
    this.handlers = [];
    this.roles = [botKey];
    this.qrDataUrl = null; 
    require('../core/resendFailed').attach(this);
  }

  async start() {
    if (this._started) return;
    this._started = true;
    store.log(this.botKey, `${this.label} on OFFICIAL Cloud API (${this.number}) — sending live; receiving needs webhook`);
  }

  onMessage(fn) {
    this.handlers.push(fn);
  }

  // A message WhatsApp would not deliver: fn({ id, to, code, why }). Called
  // for every "failed" status the webhook brings (core/deliveryWatch).
  onDeliveryFailed(fn) {
    (this.failHandlers = this.failHandlers || []).push(fn);
  }

  // Every status WhatsApp reports for our messages: fn({ id, to, status, at }).
  onStatus(fn) {
    (this.statusHandlers = this.statusHandlers || []).push(fn);
  }

  // A CLOSED CHAT: the message waits for their next message instead (core/heldMessages; founder, 30 Nov: "stop
  // sending template and bot store the msg in queue for 30 days"). -> 'held:<id>', or null when it can go now.
  _holdIfClosed(to, item) {
    const held = require('../core/heldMessages');
    if (!held.enabled() || !/^\d{8,15}$/.test(String(to || ''))) return null;
    if (require('../core/escalation').windowOpen(to)) return null;
    return held.hold(this.botKey, to, item);
  }

  async _post(path, body) {
    const res = await fetch(`${GRAPH}/${path}`, {
      // A send that hangs holds the chat's queue (QA review, 7 Oct).
      signal: AbortSignal.timeout(30000),
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.cloud.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = (data.error && (data.error.message + (data.error.error_data ? ' | ' + JSON.stringify(data.error.error_data) : ''))) || 'HTTP ' + res.status;
      throw new Error('CloudAPI: ' + err);
    }
    // An approver's message, kept to go again if WhatsApp fails it later (core/resendFailed, 14 Dec).
    try {
      require('../core/resendFailed').remember(data && data.messages && data.messages[0] && data.messages[0].id, path, body);
    } catch (_) {
      /* keeping it is a help only */
    }
    return data;
  }

  // A FILE GOES AGAIN, ONCE, ON META'S GENERAL ERROR (founder, 5 Nov; live, 19:41: "(#131000) Something went wrong" on
  // the SO of order 3485, so neither the agent nor the customer's group got it). Every other refusal means what it says.
  async _postFile(body) {
    const path = `${config.cloud.phoneNumberId}/messages`;
    try {
      return await this._post(path, body);
    } catch (e) {
      if (!/\(#131000\)/.test(String((e && e.message) || e))) throw e;
      store.log(this.botKey, `file to ${body.to} failed on Meta's general error, trying once more`);
      await new Promise((r) => setTimeout(r, FILE_RETRY_MS));
      return this._post(path, body);
    }
  }

  // Returns the WhatsApp message id. The escalation flow needs it: the helper
  // answers by REPLYING to our question rather than typing "E7 <part>", and the
  // only thing tying that reply to the question is this id.
  async sendText(number, text) {
    text = greetOnce(forReader(clean(text), number), number);
    // A SensiBot group chat (integrations/sensibot): posted there instead.
    // A Whapi group chat (integrations/whapi) — before SensiBot, which knows the same group ids.
    const wag = require('../integrations/whapi').groupOf(number);
    if (wag) return require('../integrations/whapi').reply(wag, text);
    const sbg = require('../integrations/sensibot').groupOf(number);
    if (sbg) return require('../integrations/sensibot').reply(sbg, text);
    const to = store.normPhone(number);
    const held = this._holdIfClosed(to, { kind: 'text', text });
    if (held) return held;
    // WhatsApp refuses a text over 4096 characters; a 30-part analysis is
    // more. It goes as several messages, cut between lines. The id returned is
    // the last one's, the message a reply would swipe onto.
    let id = null;
    for (const piece of pieces(text)) {
      const data = await this._post(`${config.cloud.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: piece, preview_url: false },
      });
      store.log(this.botKey, `send -> ${to} [cloud]: ${piece.slice(0, 120).replace(/\n/g, ' | ')}`);
      id = (data && data.messages && data.messages[0] && data.messages[0].id) || id;
      // Kept, so a refusal for the 24 hours can go again in a template (core/windowResend).
      require('../core/windowResend').note(data && data.messages && data.messages[0] && data.messages[0].id, to, piece);
    }
    return id;
  }

  // NO REPLY BUTTONS. This transport used to send them, and they were taken
  // out on purpose: the bot talks like a person at a parts counter, and a
  // person asks a question and reads the answer. Every question that carried
  // buttons already asked itself in words and reads a typed reply.
  //
  // The INBOUND side still understands a tap (see the webhook parser below),
  // because buttons already sent sit in customers' chats and can be tapped
  // days later.
  //
  // THE ONE EXCEPTION: an APPROVAL REQUEST to an approver (founder, 9 Oct:
  // "when msg send for approval add button of done and rejected"). Approvers
  // are staff, not customers. The tap's id is "OK <id>" / "NO <id>" — the very
  // words they could type — so customerCreate.readDecision reads a tap and a
  // typed answer the same way. WhatsApp caps a button body at 1024 characters:
  // a longer request goes as text first, the buttons under it.
  // A CHOICE, TAPPED (founder, 10 Oct: "ask prateek sir with number button
  // like in list (if list give 3 suggestion this part msg has three button 123
  // and if it has four then four button)"). WhatsApp allows three reply
  // buttons; four to ten go as a list (one "Choose" button opening the rows).
  // choices: [{ id, title, description? }] — the id comes back as the body.
  async sendChoices(number, text, choices, { button = 'Choose' } = {}) {
    text = greetOnce(forReader(clean(text), number), number);
    // A SensiBot group chat (integrations/sensibot): posted there instead.
    // A Whapi group chat (integrations/whapi) — before SensiBot, which knows the same group ids.
    const wag = require('../integrations/whapi').groupOf(number);
    if (wag) return require('../integrations/whapi').reply(wag, [text, ...(choices || []).slice(0, 10).map((c, i) => `${i + 1}. ${c.title}`)].join('\n'));
    const sbg = require('../integrations/sensibot').groupOf(number);
    if (sbg) return require('../integrations/sensibot').reply(sbg, [text, ...(choices || []).slice(0, 10).map((c, i) => `${i + 1}. ${c.title}`)].join('\n'));
    const to = store.normPhone(number);
    const list = (choices || []).slice(0, 10);
    if (!list.length) return this.sendText(to, text);
    const held = this._holdIfClosed(to, { kind: 'choices', text, choices: list, button });
    if (held) return held;
    const body = { text: String(text || '').slice(0, 1024) || 'Choose one:' };
    const interactive =
      list.length <= 3
        ? { type: 'button', body, action: { buttons: list.map((c) => ({ type: 'reply', reply: { id: String(c.id).slice(0, 256), title: String(c.title).slice(0, 20) } })) } }
        : {
            type: 'list',
            body,
            action: {
              button: String(button).slice(0, 20),
              sections: [{ title: 'Options', rows: list.map((c) => ({ id: String(c.id).slice(0, 200), title: String(c.title).slice(0, 24), ...(c.description ? { description: String(c.description).slice(0, 72) } : {}) })) }],
            },
          };
    const data = await this._post(`${config.cloud.phoneNumberId}/messages`, { messaging_product: 'whatsapp', to, type: 'interactive', interactive });
    store.log(this.botKey, `send -> ${to} [cloud]: [choices ${list.map((c) => c.title).join('/')}] ${body.text.slice(0, 80).replace(/\n/g, ' | ')}`);
    const sentId = (data && data.messages && data.messages[0] && data.messages[0].id) || null;
    require('../core/windowResend').note(sentId, to, body.text);
    return sentId;
  }

  // titles: [yes, no] for the two buttons, when 'Approve' / 'Reject' is not
  // what the answer means (a credit request to Prateek Sir: done / reject).
  async sendApproval(number, text, requestId, titles = null) {
    text = clean(text);
    const to = store.normPhone(number);
    const id = String(requestId || '').toUpperCase();
    const held = this._holdIfClosed(to, { kind: 'approval', text, requestId: id, titles });
    if (held) return held;
    let body = String(text || '');
    let firstId = null;
    if (body.length > 1000) {
      firstId = await this.sendText(to, body);
      body = `${id} — approve?`;
    }
    const data = await this._post(`${config.cloud.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: body },
        action: {
          buttons: [
            { type: 'reply', reply: { id: `OK ${id}`, title: ((titles && titles[0]) || '✅ Approve').slice(0, 20) } },
            { type: 'reply', reply: { id: `NO ${id}`, title: ((titles && titles[1]) || '❌ Reject').slice(0, 20) } },
          ],
        },
      },
    });
    store.log(this.botKey, `send -> ${to} [cloud]: [Approve/Reject ${id}] ${body.slice(0, 100).replace(/\n/g, ' | ')}`);
    return (data && data.messages && data.messages[0] && data.messages[0].id) || firstId;
  }

  // Send a FILE. Two steps: upload the bytes to get a media id, then send a
  // message referencing it. A 71-line order does not belong in a chat bubble —
  // the customer sent a spreadsheet and can only check our answer against
  // theirs in the same form.
  // opts.replyTo: the message this file answers, a bill under its SO (core/convo/live, `billreply`).
  async sendDocument(chatId, buffer, filename, mime, caption, opts = {}) {
    caption = forReader(clean(caption), chatId);
    const replyTo = (opts && opts.replyTo) || null;
    // A SensiBot group chat (integrations/sensibot): posted there instead.
    // A Whapi group chat (integrations/whapi) — before SensiBot, which knows the same group ids.
    // THE FILE ITSELF, in a Whapi group (founder, 28 Oct: "in group bot send
    // all the pdf image which he sending … in one o one msg").
    const wag = require('../integrations/whapi').groupOf(chatId);
    // opts.strict: the file or nothing — a refused file is not replaced by its caption alone (core/cartDraft: a caption
    // saying "Draft SO bhej diya" with no PDF, founder, 7 Dec, Bansal Auto Parts review).
    if (wag) return spokeIn(chatId, await require('../integrations/whapi').sendFile(wag, buffer, mime, filename, caption, 'document', { ...(replyTo ? { quoted: replyTo } : {}), strict: Boolean(opts.strict) }));
    const sbg = require('../integrations/sensibot').groupOf(chatId);
    if (sbg) return opts.strict ? null : require('../integrations/sensibot').reply(sbg, caption || null);
    const to = String(chatId || '').split('@')[0];
    const held = this._holdIfClosed(to, { kind: 'document', buffer, filename, mime, caption });
    if (held) return held;
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([buffer], { type: mime }), filename);

    const up = await fetch(`${GRAPH}/${config.cloud.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.cloud.token },
      body: form,
      signal: AbortSignal.timeout(MEDIA_UPLOAD_MS),
    });
    const upData = await up.json().catch(() => ({}));
    if (!up.ok || !upData.id) {
      throw new Error('CloudAPI media upload: ' + ((upData.error && upData.error.message) || 'HTTP ' + up.status));
    }

    const doc = {
      messaging_product: 'whatsapp',
      to,
      type: 'document',
      document: { id: upData.id, filename, ...(caption ? { caption } : {}) },
    };
    let data;
    try {
      data = await this._postFile(replyTo ? { ...doc, context: { message_id: replyTo } } : doc);
    } catch (e) {
      // Too old to quote, or gone: the file itself still goes.
      if (!replyTo) throw e;
      store.log(this.botKey, `file not sent as a reply, sent plain: ${String((e && e.message) || e).slice(0, 120)}`);
      data = await this._postFile(doc);
    }
    store.log(this.botKey, `send -> ${to} [cloud]: 📄 ${filename} (${buffer.length} bytes)`);
    // The message id, as sendMedia gives (31 Oct, live: nothing came back, so
    // core/customerDocs took a delivered bill as refused and sent Rahul Sinha
    // Mangla Motors' bill every 15 minutes — 29 times).
    return (data && data.messages && data.messages[0] && data.messages[0].id) || true;
  }

  // Send a PICTURE. Same two steps as a document. The helper cannot say what
  // part is in a photo they were never shown — before this, an unreadable
  // photo reached them as the words "label photo" and nothing else.
  async sendImage(chatId, buffer, mime, caption) {
    return this.sendMedia(chatId, buffer, mime, caption, 'image');
  }

  // A voice note the bot cannot understand can still be forwarded to somebody
  // who can listen to it. WhatsApp allows no caption on an audio message, so
  // the question goes as its own text just before it.
  async sendAudio(chatId, buffer, mime) {
    return this.sendMedia(chatId, buffer, mime || 'audio/ogg', null, 'audio');
  }

  async sendMedia(chatId, buffer, mime, caption, kind) {
    caption = forReader(clean(caption), chatId);
    // A SensiBot group chat (integrations/sensibot): posted there instead.
    // A Whapi group chat (integrations/whapi) — before SensiBot, which knows the same group ids.
    const wag = require('../integrations/whapi').groupOf(chatId);
    if (wag) return require('../integrations/whapi').sendFile(wag, buffer, mime, null, caption, kind || 'image');
    const sbg = require('../integrations/sensibot').groupOf(chatId);
    if (sbg) return require('../integrations/sensibot').reply(sbg, caption || null);
    const to = String(chatId || '').split('@')[0];
    const held = this._holdIfClosed(to, { kind: 'media', buffer, mime: mime || 'image/jpeg', caption, mediaKind: kind || 'image' });
    if (held) return held;
    const type = kind === 'voice' ? 'audio' : kind || 'image';
    const name = type === 'audio' ? 'voice.ogg' : type === 'video' ? 'video.mp4' : 'photo.jpg';
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime || 'image/jpeg');
    form.append('file', new Blob([buffer], { type: mime || 'image/jpeg' }), name);

    const up = await fetch(`${GRAPH}/${config.cloud.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.cloud.token },
      body: form,
      signal: AbortSignal.timeout(MEDIA_UPLOAD_MS),
    });
    const upData = await up.json().catch(() => ({}));
    if (!up.ok || !upData.id) {
      throw new Error('CloudAPI media upload: ' + ((upData.error && upData.error.message) || 'HTTP ' + up.status));
    }

    const payload = { messaging_product: 'whatsapp', to, type };
    payload[type] = { id: upData.id, ...(caption && type !== 'audio' ? { caption } : {}) };
    const data = await this._postFile(payload);
    store.log(this.botKey, `send -> ${to} [cloud]: ${type === 'audio' ? '🎤 voice' : '📷 photo'} (${buffer.length} bytes)`);
    return (data && data.messages && data.messages[0] && data.messages[0].id) || null;
  }

  // Blue ticks, and the "typing..." bubble the customer already understands.
  //
  // This is one call: it marks their message READ and starts the indicator.
  // WhatsApp shows it for up to 25 seconds, or until we actually send —
  // whichever comes first — so it needs no cancelling.
  //
  // It is worth having beyond the look of it: a photo takes a few seconds to
  // read and a portal lookup a second or two, and in that gap the customer has
  // no idea their message even arrived.
  async sendTyping(messageId) {
    if (!messageId) return false;
    try {
      await this._post(`${config.cloud.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
        typing_indicator: { type: 'text' },
      });
      return true;
    } catch (e) {
      // Never let this break a reply. If the account or the API version does
      // not support it, the customer simply sees no indicator.
      store.log(this.botKey, 'typing indicator failed: ' + String((e && e.message) || e).slice(0, 120));
      return false;
    }
  }

  // chatId may be a 1:1 number or a group id — route accordingly.
  async sendToChat(chatId, text) {
    text = greetOnce(forReader(clean(text), chatId), chatId);
    // A SensiBot group chat (integrations/sensibot): posted there instead.
    // A Whapi group chat (integrations/whapi) — before SensiBot, which knows the same group ids.
    const wag = require('../integrations/whapi').groupOf(chatId);
    if (wag) return spokeIn(chatId, await require('../integrations/whapi').reply(wag, text));
    const sbg = require('../integrations/sensibot').groupOf(chatId);
    if (sbg) return require('../integrations/sensibot').reply(sbg, text);
    const id = String(chatId || '');
    const groups = require('../core/groups');
    // ...or one a group message came from (GROUPS_ANSWER_ALL answers groups
    // it did not create, so they are not in the registry).
    if (/@g\.us/.test(id) || groups.findByGroupId(id) || HEARD_GROUPS.has(id)) {
      return this.sendToGroup(id, text);
    }
    return this.sendText(id.split('@')[0], text);
  }

  // ---- Groups -------------------------------------------------------------
  // Contract verified by probing the live API (see core/groups.js).
  async createGroup({ subject, participants, joinApprovalMode }) {
    if (!subject) throw new Error('group subject is required');
    const body = {
      messaging_product: 'whatsapp',
      subject: String(subject).slice(0, 100),
      join_approval_mode: joinApprovalMode || 'auto_approve',
    };
    // Whoever must never be in a group is left out here too (config.neverInGroups).
    const people = (participants || []).map((p) => store.normPhone(p)).filter(Boolean).filter(config.notBarredFromGroups);
    if (people.length) body.participants = people.map((user) => ({ user }));

    const data = await this._post(`${config.cloud.phoneNumberId}/groups`, body);
    // be tolerant about where the id lands in the response
    const groupId =
      data.group_id || data.id || (data.groups && data.groups[0] && (data.groups[0].id || data.groups[0].group_id));
    if (!groupId) throw new Error('group created but no id in response: ' + JSON.stringify(data).slice(0, 200));
    store.log(this.botKey, `group created: "${subject}" -> ${groupId} (${people.length} participant(s) requested)`);
    return { groupId: String(groupId), inviteLink: data.invite_link || data.link || null, raw: data };
  }

  async listGroups() {
    const res = await fetch(`${GRAPH}/${config.cloud.phoneNumberId}/groups`, {
      headers: { Authorization: 'Bearer ' + config.cloud.token },
      signal: AbortSignal.timeout(20000),
    });
    return res.json();
  }

  // send into a group; chatId here is the group id
  async sendToGroup(groupId, text) {
    text = clean(text);
    for (const piece of pieces(text)) {
      await this._post(`${config.cloud.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        recipient_type: 'group',
        to: String(groupId).split('@')[0],
        type: 'text',
        text: { body: piece, preview_url: false },
      });
    }
    store.log(this.botKey, `send -> group ${groupId}: ${text.slice(0, 100).replace(/\n/g, ' | ')}`);
  }

  // template send — business-initiated messages (24h window ke bahar) ke liye
  // A TEMPLATE WITH A FILE ON TOP (founder, 29 Oct: "send invoice too" — a
  // customer silent for over 24 hours can be sent only a template, and only a
  // template with a DOCUMENT header carries a file). The PDF is uploaded as
  // for sendDocument, then named in the header.
  async sendDocumentTemplate(number, templateName, langCode, buffer, filename, bodyTexts) {
    if (!templatesOn()) return this.sendDocument(store.normPhone(number) + '@cloud', buffer, filename, 'application/pdf', (bodyTexts || []).map(String).filter(Boolean).join('\n') || null);
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'application/pdf');
    form.append('file', new Blob([buffer], { type: 'application/pdf' }), filename);
    const up = await fetch(`${GRAPH}/${config.cloud.phoneNumberId}/media`, { method: 'POST', headers: { Authorization: 'Bearer ' + config.cloud.token }, body: form, signal: AbortSignal.timeout(MEDIA_UPLOAD_MS) });
    const upData = await up.json().catch(() => ({}));
    if (!up.ok || !upData.id) throw new Error('CloudAPI media upload: ' + ((upData.error && upData.error.message) || 'HTTP ' + up.status));
    return this.sendTemplate(number, templateName, langCode, [
      { type: 'header', parameters: [{ type: 'document', document: { id: upData.id, filename } }] },
      ...(bodyTexts && bodyTexts.length ? [{ type: 'body', parameters: bodyTexts.map((t) => ({ type: 'text', text: String(t).slice(0, 900) })) }] : []),
    ]);
  }

  async sendTemplate(number, templateName, langCode, components) {
    const to = store.normPhone(number);
    // NO TEMPLATES (founder, 30 Nov): its words go as a plain message — now if their chat is open, else when they write.
    if (!templatesOn()) return this.sendText(to, templateWords(components));
    const data = await this._post(`${config.cloud.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: { name: templateName, language: { code: langCode || 'en' }, ...(components ? { components } : {}) },
    });
    store.log(this.botKey, `send -> ${to} [cloud template:${templateName}]`);
    // The message id, for a caller that reports what was sent.
    return (data && data.messages && data.messages[0] && data.messages[0].id) || null;
  }

  // A message the bot could not handle: one honest line to the sender, and
  // the admins told (at most once every 30 minutes, with the error).
  async _crashed(m, e) {
    if (!m || !m.from) return;
    const why = String((e && e.message) || e).slice(0, 160);
    require('../core/metrics').record('crash', { chat: m.chatId || m.from, why });
    require('../core/chatLog').note(this.botKey, m.chatId || m.from, m.from, 'the bot failed on this message: ' + why);
    if (!m.isGroup) {
      await this.sendText(m.from, 'Maaf kijiye, aapka message process karte hue ek technical dikkat aa gayi. Team ko bata diya hai — thodi der mein jawab milega.').catch(() => {});
    }
    const now = Date.now();
    if (now - (this._crashAlertAt || 0) < 30 * 60 * 1000) return;
    this._crashAlertAt = now;
    for (const admin of config.adminNumbers || []) {
      // Plain words (founder, 17 Oct); the error itself is in metrics and the chat log.
      await this.sendText(admin, `⚠️ +${m.from} ka message bot process nahi kar paya (technical dikkat). Unhe bata diya hai ki team jawab degi — unka chat dekh lijiye.`).catch(() => {});
    }
  }

  // media id -> base64 (photo orders ke liye)
  async _downloadMedia(mediaId) {
    const meta = await fetch(`${GRAPH}/${mediaId}`, {
      headers: { Authorization: 'Bearer ' + config.cloud.token },
      signal: AbortSignal.timeout(20000),
    }).then((r) => r.json());
    if (!meta.url) return null;
    const bin = await fetch(meta.url, { headers: { Authorization: 'Bearer ' + config.cloud.token }, signal: AbortSignal.timeout(60000) });
    if (!bin.ok) return null;
    const buf = Buffer.from(await bin.arrayBuffer());
    return { base64: buf.toString('base64'), mime: meta.mime_type || 'image/jpeg' };
  }

  // Meta webhook POST body -> dispatch to bot handlers
  // Feed a message in as if it had arrived from WhatsApp. SimTransport has had
  // this all along; the Cloud one needs it too so recorded customer traffic can
  // be replayed against the live portal without inventing a webhook payload.
  // Nothing is sent to the number the message claims to be from — replies go
  // wherever the caller set chatId.
  async injectIncoming(m) {
    for (const fn of this.handlers) {
      if ((await fn(m)) === true) break;
    }
  }

  // A message a restart stopped half way: in a chat, they are asked to send it again.
  async _cutOff(msg) {
    if (msg.group_id || msg.group || (msg.context && msg.context.group_id)) return;
    const chatId = store.normPhone(msg.from) + '@cloud';
    const words = msg.text && msg.text.body ? String(msg.text.body).replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    // THE CUT MESSAGE IS SENT AGAIN, SO IT IS NOT KEPT AS ONE THEY SAID (founder, 7 Dec; live, Nirmal, ORD-2422: a "Ha"
    // cut by a deploy stayed between our advance order question and the "Ha" he sent again, which then no longer
    // counted as the answer). Their resent message takes its place.
    try {
      const q = require('../core/chatState').slot('quotable');
      const row = q.get(chatId);
      if (row && (row.items || []).some((x) => x.id === msg.id)) q.set(chatId, { ...row, items: row.items.filter((x) => x.id !== msg.id) });
    } catch (_) {
      /* the question is only matched less often */
    }
    const t = require('../core/lang').for(chatId);
    const text = t(
      `Your message${words ? ` "${words}"` : ''} stopped half way on our side. Please check the last message from us and send it again.`,
      `Aapka message${words ? ` "${words}"` : ''} hamari taraf beech mein ruk gaya tha. Hamara pichhla message dekh kar kripya dobara bhej dijiye.`,
    );
    // RIGHT AFTER A RESTART THE SEND CAN FAIL (17 Nov, live, Bhupendra: his list cut off at 17:31 IST was never asked
    // for again, and nothing said why). Tried three times, and a failure is written down.
    for (let i = 0; i < 3; i++) {
      try {
        const id = await this.sendText(chatId, text);
        store.log(this.botKey, `${chatId}: asked to send again the message a restart cut off${words ? ` ("${words}")` : ''}`);
        try {
          require('../core/chatLog').outgoing(this.botKey, chatId, text, 'text', id);
        } catch (_) {
          /* the chat log is a record only */
        }
        return;
      } catch (e) {
        store.log(this.botKey, `${chatId}: the ask to resend a cut-off message failed (try ${i + 1}): ` + String((e && e.message) || e).slice(0, 100));
        await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
      }
    }
  }

  async handleWebhook(body) {
    this.state = 'connected (webhook live)';
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        // Meta sends more than inbound messages here (delivery statuses,
        // errors, template updates). Log what actually arrived — silently
        // dropping them makes "webhook fired but nothing happened"
        // impossible to debug.
        const pnid = value.metadata && value.metadata.phone_number_id;
        const kinds = Object.keys(value).filter((k) => k !== 'messaging_product' && k !== 'metadata');
        if (!value.messages) {
          // Meta puts the REASON inside each status, not at the top level.
          // Reading only value.errors meant a failed send logged as a bare
          // "failed -> 91xxxx" with no cause — which is how an escalation that
          // never reached the helper looked exactly like one that did.
          const detail = (value.statuses || [])
            .map((s) => {
              const why = (s.errors || [])
                .map((e) =>
                  [e.code, e.title || e.message, e.error_data && e.error_data.details]
                    .filter(Boolean)
                    .join(' ')
                )
                .join('; ');
              return (
                `${s.status}${s.recipient_id ? ' -> ' + s.recipient_id : ''}` +
                (why ? ` [${why}]` : '')
              );
            })
            .join(', ');
          const errs = (value.errors || []).map((e) => e.title || e.message).join('; ');
          // Every tick, for whoever follows a message (core/enquiries: delivered / read).
          for (const s of value.statuses || []) {
            for (const fn of this.statusHandlers || []) Promise.resolve().then(() => fn({ id: s.id, to: s.recipient_id, status: s.status, at: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : null })).catch(() => {});
          }
          for (const s of value.statuses || []) {
            if (s.status !== 'failed' || !(this.failHandlers || []).length) continue;
            const e0 = (s.errors || [])[0] || {};
            const info = {
              id: s.id,
              to: s.recipient_id,
              code: e0.code || null,
              why: [e0.title || e0.message, e0.error_data && e0.error_data.details].filter(Boolean).join(' - '),
            };
            for (const fn of this.failHandlers) Promise.resolve().then(() => fn(info)).catch(() => {});
          }
          store.log(
            this.botKey,
            `webhook [${change.field}] pn=${pnid || '?'} keys=${kinds.join('+') || 'none'}` +
              (detail ? ` :: ${detail}` : '') +
              (errs ? ` :: ERROR ${errs}` : '')
          );
        }
        // sirf APNE number ke events process karo — shared WABA par doosre
        // numbers (e.g. 414/ProcureHub) ke events bhi aa sakte hain
        if (pnid && pnid !== config.cloud.phoneNumberId) {
          store.log(this.botKey, `webhook ignored: for phone_number_id ${pnid}, not ours (${config.cloud.phoneNumberId})`);
          continue;
        }
        for (const msg of value.messages || []) {
          // The same message, twice. Meta retries a webhook it believes was
          // not acknowledged, so this is not a rare case - and a repeat used
          // to double the cart, or punch the order again (core/seen).
          // One a restart cut off is not run again: it may be a "haan" whose work is
          // half done (core/seen). They are asked to send it again.
          const claimed = seen.claim(this.botKey, msg.id);
          if (claimed === 'cut') await this._cutOff(msg).catch((e) => store.log(this.botKey, 'cut-off message: ' + String((e && e.message) || e).slice(0, 100)));
          if (claimed !== 'new') continue;
          try {
            // GROUP DETECTION. The exact field Meta uses for inbound group
            // messages is not documented in what we have, so check every
            // plausible location. When something looks group-ish but we
            // cannot place it, the raw payload is logged below so the real
            // shape can be read off a live message once.
            const groupId =
              msg.group_id ||
              (msg.group && (msg.group.id || msg.group.group_id)) ||
              (msg.context && msg.context.group_id) ||
              (value.metadata && value.metadata.group_id) ||
              null;
            const isGroup = Boolean(groupId);
            if (isGroup) HEARD_GROUPS.add(String(groupId));
            // The name on their WhatsApp profile. Meta sends it beside the
            // message; the helper asked about a part needs to know WHO is asking.
            const contact = (value.contacts || []).find((c) => c && c.wa_id === msg.from) || (value.contacts || [])[0];
            const m = {
              // When WhatsApp says they sent it (seconds), for how long they
              // really waited — relay and queue included (core/metrics).
              sentAt: Number(msg.timestamp) > 0 ? Number(msg.timestamp) * 1000 : null,
              profileName: (contact && contact.profile && contact.profile.name) || '',
              from: store.normPhone(msg.from),
              chatId: isGroup ? String(groupId) : store.normPhone(msg.from) + '@cloud',
              chatName: (msg.group && msg.group.subject) || '',
              isGroup,
              // This message's own id. Needed to mark it read and to show the
              // customer that something is being typed.
              id: msg.id || null,
              // Which message this one is a reply to. WhatsApp puts it here
              // when someone swipes-to-reply, and it is how the helper's bare
              // "23710M74L00" gets matched to the right question.
              contextId: (msg.context && msg.context.id) || null,
              body:
                (msg.text && msg.text.body) ||
                (msg.image && msg.image.caption) ||
                (msg.document && msg.document.caption) ||
                // A video is not downloaded, but the words under it are still
                // the customer talking. Dropped, the message fell silent.
                (msg.video && msg.video.caption) ||
                // A TAPPED BUTTON. The id is ours - we set it when the
                // buttons were sent - and the title is what the customer
                // saw. The id becomes the body so handlers read an exact
                // string instead of parsing a label. A customer may always
                // ignore the buttons and type instead, so nothing may
                // depend on the tap having happened.
                (msg.interactive &&
                  msg.interactive.button_reply &&
                  (msg.interactive.button_reply.id || msg.interactive.button_reply.title)) ||
                (msg.interactive && msg.interactive.list_reply && msg.interactive.list_reply.id) ||
                (msg.button && (msg.button.payload || msg.button.text)) ||
                '',
              // Kept apart from the body so a handler can tell a TAP from
              // somebody typing the same words.
              buttonId:
                (msg.interactive && msg.interactive.button_reply && msg.interactive.button_reply.id) ||
                (msg.interactive && msg.interactive.list_reply && msg.interactive.list_reply.id) ||
                null,
              hasMedia: Boolean(msg.image || msg.document),
              mediaType: msg.type,
              fileName: (msg.document && msg.document.filename) || '',
              // A dropped pin. The customer-creation form needs the shop's
              // latitude and longitude, and asking a garage owner to type
              // "28.6139" is asking for a wrong number — WhatsApp's own
              // location share is exact and is one tap.
              location:
                msg.location && msg.location.latitude !== undefined
                  ? {
                      lat: Number(msg.location.latitude),
                      lng: Number(msg.location.longitude),
                      name: msg.location.name || null,
                      address: msg.location.address || null,
                    }
                  : null,
              // EVERYTHING ELSE A WHATSAPP MESSAGE CAN CARRY, per Meta's
              // messages-webhook reference. Structured, and kept OUT of `body`
              // where it is not the customer typing: an edit put into body
              // would reach the order parser as a fresh "25 pcs" on top of the
              // "20 pcs" it corrects, and the cart would hold both. The agent
              // reads these through agent/incoming; the template path, which
              // does not understand them, sees an empty body and passes, as
              // it always did.
              ...whatsappExtras(msg),
            };
            // Learn the real payload shape: log anything carrying a hint of a
            // group that we did not manage to parse into a group id.
            if (!isGroup && /group/i.test(JSON.stringify(msg))) {
              store.log(this.botKey, 'UNRECOGNISED GROUP PAYLOAD (raw): ' + JSON.stringify(msg).slice(0, 700));
            }
            // A copy for the Python port in shadow; never waited on (wa/pyMirror).
            pyMirror.inbound(this.botKey, msg, value, m);
            // Voice notes were never downloaded, so there was nothing to
            // pass on to a person — the customer just got "I cannot listen to
            // voice messages". Eleven of those in seventeen days on one chat.
            if (msg.audio && msg.audio.id) {
              const media = await this._downloadMedia(msg.audio.id);
              if (media) {
                m.mediaBase64 = media.base64;
                m.mediaMime = media.mime;
                m.hasMedia = true;
              }
            }
            if (msg.image && msg.image.id) {
              const media = await this._downloadMedia(msg.image.id);
              if (media && /^image\//.test(media.mime)) {
                m.mediaBase64 = media.base64;
                m.mediaMime = media.mime;
              }
            }
            // A customer forwarding "FORD PENDING LIST 1-09.xlsx" is sending an
            // order. Documents were flagged hasMedia but never fetched, so the
            // message arrived with an empty body and fell out of every handler
            // — the customer got total silence, which is worse than a refusal.
            if (msg.document && msg.document.id) {
              const media = await this._downloadMedia(msg.document.id);
              if (media) {
                m.mediaBase64 = media.base64;
                m.mediaMime = msg.document.mime_type || media.mime;
              }
            }
            store.log(this.botKey, `recv <- ${m.from} [cloud]: ${(m.body || '(' + m.mediaType + ')').slice(0, 100).replace(/\n/g, ' | ')}`);
            // In shadow, the whole run is recorded for the Python port to replay (wa/pyTrace).
            await pyTrace.run(this.botKey, msg, m, async () => {
              for (const fn of this.handlers) {
                if ((await fn(m)) === true) break;
              }
            });
          } catch (e) {
            store.log(this.botKey, 'cloud webhook handler error: ' + String((e && e.message) || e).slice(0, 200));
            // NEVER SILENCE (QA review, 7 Oct): the message used to be marked
            // done and the customer heard nothing. They get one line, and the
            // admins are told what broke.
            await this._crashed(m, e).catch(() => {});
          } finally {
            seen.done(this.botKey, msg.id);
          }
        }
      }
    }
  }

  status() {
    return { mode: this.mode, state: this.state, qrDataUrl: null, roles: this.roles };
  }
}

// A text cut into messages WhatsApp accepts (4096 characters), between lines
// where it can, and never splitting a line that fits.
const PIECE_MAX = 3800;
function pieces(text, max = PIECE_MAX) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return [s];
  const out = [];
  let cur = '';
  for (const line of s.split('\n')) {
    // One line longer than a whole message: cut it where it must be cut.
    const parts = line.length > max ? line.match(new RegExp('[\\s\\S]{1,' + max + '}', 'g')) : [line];
    for (const p of parts) {
      if (cur && cur.length + 1 + p.length > max) {
        out.push(cur);
        cur = p;
      } else {
        cur = cur ? cur + '\n' + p : p;
      }
    }
  }
  if (cur) out.push(cur);
  return out;
}

module.exports = { CloudTransport, _pieces: pieces, _whatsappExtras: whatsappExtras };
