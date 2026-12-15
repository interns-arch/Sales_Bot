'use strict';
// Render relay se incoming Cloud API webhooks kheenchta hai aur cloud
// transports ko de deta hai.
//
// 13 Sep, three things that lost or trusted messages they should not have:
//   * /pull deleted the batch the moment it was handed over, so a bot that
//     died half way through lost the rest. Now messages are taken on LEASE and
//     acknowledged only after they were handled; an old relay that does not
//     understand `lease=1` simply behaves as before.
//   * Every error was swallowed with `.catch(() => {})`. Now it is logged, and
//     a batch that failed is not acknowledged, so the relay offers it again.
//     A message that keeps failing is let go after MAX_ATTEMPTS, so one bad
//     payload cannot block the line forever.
//   * The signature Meta put on the webhook was never checked on this path.
//     With WA_APP_SECRET set it now is, against the exact bytes Meta signed.
const config = require('../config');
const store = require('../store');
const signature = require('./signature');

const MAX_ATTEMPTS = 3;
// The longest one message may hold its chat (a list job or a slow portal answers well inside this).
const CHAT_TURN_MAX_MS = Math.max(60000, parseInt(process.env.CHAT_TURN_MAX_MS || String(6 * 60 * 1000), 10) || 6 * 60 * 1000);

// HOW MANY MESSAGES OF A CHAT ARE WAITING behind the one being answered
// (founder, 29 Oct, Shubham Maurya: six part lines typed one by one got six
// full carts). The staff agent asks before it sends a cart (agent/staff).
const waiting = new Map(); // 'chat:<phone>' -> messages queued, not yet started
const digitsOf = (p) => String(p || '').replace(/\D/g, '');
function newerWaiting(phone) {
  return (waiting.get('chat:' + digitsOf(phone)) || 0) > 0;
}

// true = genuine, false = forged, null = cannot tell (the relay did not send
// the raw body - an older relay build).
function verify(evt) {
  if (!signature.configured()) return true;
  if (!evt || typeof evt.raw !== 'string') return null;
  return signature.valid(Buffer.from(evt.raw, 'utf8'), evt.sig);
}

function start(bots) {
  if (!config.relay.url || !config.relay.secret) return;
  const cloudTransports = [...new Set(Object.values(bots).map((b) => b.transport))].filter(
    (t) => t.mode === 'CLOUD'
  );
  if (!cloudTransports.length) {
    store.log('relay', 'relay URL set hai par koi CLOUD transport nahi (CUSTOMER_TRANSPORT=cloud karo) — poller off');
    return;
  }
  const auth = { Authorization: `Bearer ${config.relay.secret}` };
  // The secret is ALSO still sent in the query: the relay on Render is only
  // updated when someone pushes, and an old relay reads it from there.
  const q = `secret=${encodeURIComponent(config.relay.secret)}`;
  const attempts = new Map(); // relay event id -> failures so far
  let failures = 0;
  let busy = false;
  let busySince = 0;
  let warnedUnverifiable = false;
  let warnedNoAck = false;

  // ONE QUEUE PER CHAT, NOT ONE FOR EVERYONE.
  //
  // 25 Sep, live: a salesman sent a photo per part — each read by vision and
  // priced, ~10 s apiece — and every other customer waited behind all of them.
  // "Bot not responding" was a customer's message sitting at the back of
  // somebody else's photo queue. A chat's own messages still go strictly in
  // order (a quantity must follow its part); different chats no longer wait
  // for each other, and the poll keeps pulling while they are answered.
  const chains = new Map(); // chat -> the promise its next message waits on
  const inFlight = new Set(); // relay event ids taken and not yet finished

  const chatOf = (evt) => {
    try {
      const v = evt.body.entry[0].changes[0].value;
      const msg = (v.messages || [])[0];
      if (msg && msg.from) return 'chat:' + msg.from;
    } catch (_) {
      /* not a message: a status, a template update */
    }
    return 'evt:' + (evt.id || Math.random()); // nothing to keep in order with
  };

  const ack = async (ids) => {
    if (!ids.length) return;
    try {
      const res = await fetch(`${config.relay.url}/ack?${q}`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
        signal: AbortSignal.timeout(15000),
      });
      // An old relay has no /ack: it already deleted what it handed over.
      if (!res.ok && !warnedNoAck) {
        warnedNoAck = true;
        store.log('relay', 'relay did not accept /ack (HTTP ' + res.status + ') - running without acknowledgements');
      }
    } catch (e) {
      store.log('relay', 'ack failed: ' + String((e && e.message) || e).slice(0, 100) + ' - the relay will offer these again; duplicates are dropped by message id');
    }
  };

  // One event, start to finish: handed to the transports, then acknowledged —
  // or, after MAX_ATTEMPTS failures, let go. A burst (see below) is one event
  // carrying the ids of every message in it.
  const handle = async (evt) => {
    let failed = false;
    for (const t of cloudTransports) {
      try {
        await t.handleWebhook(evt.body);
      } catch (e) {
        failed = true;
        store.log('relay', 'webhook handling failed: ' + String((e && e.message) || e).slice(0, 160));
      }
    }
    if (!evt.id) return; // an old relay: nothing to acknowledge
    const ids = evt.ids || [evt.id];
    if (!failed) {
      attempts.delete(evt.id);
      return ack(ids);
    }
    const n = (attempts.get(evt.id) || 0) + 1;
    attempts.set(evt.id, n);
    if (n >= MAX_ATTEMPTS) {
      store.log('relay', 'event ' + evt.id + ' failed ' + n + ' times - dropping it');
      attempts.delete(evt.id);
      return ack(ids);
    }
  };

  // Into the chat's own queue, after whatever it is already doing.
  const enqueue = (key, evt) => {
    const ids = (evt.ids || [evt.id]).filter(Boolean);
    for (const id of ids) inFlight.add(id);
    waiting.set(key, (waiting.get(key) || 0) + 1);
    const started = () => {
      const n = (waiting.get(key) || 1) - 1;
      if (n > 0) waiting.set(key, n);
      else waiting.delete(key);
    };
    // ONE MESSAGE THAT NEVER FINISHES DOES NOT HOLD THE CHAT (founder, 18 Nov; live: Prateek Sir's "Customer Group
    // Banana hai" at 15:24 IST never finished, and his Approve and "OK WA-MWLVXYJA" at 16:43 waited behind it). After
    // CHAT_TURN_MAX_MS the chat's next message goes ahead; the stuck one keeps its ids until it ends, so it is not
    // pulled and run a second time.
    let timedOut = false;
    let run = null;
    const next = (chains.get(key) || Promise.resolve())
      .then(() => {
        started();
        run = Promise.resolve().then(() => handle(evt));
        let timer = null;
        const cap = new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            store.log('relay', `${key}: a message has run ${Math.round(CHAT_TURN_MAX_MS / 60000)} min without finishing — the chat's next message goes ahead`);
            resolve();
          }, CHAT_TURN_MAX_MS);
          if (timer.unref) timer.unref();
        });
        return Promise.race([run.finally(() => clearTimeout(timer)), cap]);
      })
      .catch((e) => store.log('relay', 'event failed: ' + String((e && e.message) || e).slice(0, 120)))
      .finally(() => {
        const free = () => {
          for (const id of ids) inFlight.delete(id);
        };
        if (timedOut && run) run.catch(() => {}).finally(free);
        else free();
        if (chains.get(key) === next) chains.delete(key);
      });
    chains.set(key, next);
  };

  // A CUSTOMER'S BURST IS ONE MESSAGE (QA review Phase 3). "brake pad" /
  // "swift ka" / "2 set", typed in three goes, was three turns and three
  // replies. A plain typed message from a customer waits burstMs for the next;
  // each one that comes in time joins it (up to burstMaxMs from the first),
  // and the bot gets them as one message, its lines in order. Staff, photos,
  // voice, swipe-replies and groups are never held: they are commands, or
  // carry something a join would lose.
  const held = new Map(); // chat -> { events, first, timer }
  const holdable = (evt) => {
    if (!(config.relay.burstMs > 0)) return null;
    try {
      const msg = evt.body.entry[0].changes[0].value.messages[0];
      if (!msg || msg.type !== 'text' || !msg.text || typeof msg.text.body !== 'string') return null;
      if (msg.context || msg.group_id || msg.group) return null;
      if (require('../core/behavior').isStaff(msg.from)) return null;
      return msg;
    } catch (_) {
      return null;
    }
  };
  const merged = (events) => {
    if (events.length === 1) return events[0];
    // The LAST message's envelope (its id is the one typing and read receipts
    // go to, its time is when they finished), with every line in order.
    const last = events[events.length - 1];
    const body = JSON.parse(JSON.stringify(last.body));
    body.entry[0].changes[0].value.messages[0].text.body = events.map((e) => e.body.entry[0].changes[0].value.messages[0].text.body).join('\n');
    return { ...last, body, ids: events.map((e) => e.id).filter(Boolean) };
  };
  const flush = (key) => {
    const h = held.get(key);
    if (!h) return;
    clearTimeout(h.timer);
    held.delete(key);
    if (h.events.length > 1) store.log('relay', `${key}: ${h.events.length} quick messages answered as one`);
    enqueue(key, merged(h.events));
  };
  const hold = (key, evt) => {
    const now = Date.now();
    const h = held.get(key) || { events: [], first: now, timer: null };
    h.events.push(evt);
    for (const id of [evt.id].filter(Boolean)) inFlight.add(id);
    clearTimeout(h.timer);
    const wait = Math.max(0, Math.min(config.relay.burstMs, h.first + config.relay.burstMaxMs - now));
    h.timer = setTimeout(() => flush(key), wait);
    held.set(key, h);
  };

  // ONE WHAPI GROUP MESSAGE, answered on its group's own queue.
  const whapiRun = (w, m, done) => {
    const whapi = require('../integrations/whapi');
    const key = 'wag:' + w.group;
    const next = (chains.get(key) || Promise.resolve())
      .then(async () => {
        m.chatName = (await whapi.groupName(w.group).catch(() => '')) || 'WhatsApp group';
        if (w.kind) {
          const f = await whapi.fetchMedia(w.media);
          Object.assign(m, { mediaBase64: f.base64, mediaMime: f.mime, fileName: w.kind === 'document' ? f.fileName : '' });
          store.log('whapi', `group ${w.group}: ${w.kind} fetched (${Math.round(f.base64.length * 0.75 / 1024)} KB, ${f.mime})`);
        }
        // The answers quote the message they answer (integrations/whapi).
        whapi.replyTo(w.group, w.reaction ? w.reaction.messageId : w.id);
        return cloudTransports[0].injectIncoming(m);
      })
      .catch((e) => store.log('whapi', `group ${w.group}: answering failed: ` + String((e && e.message) || e).slice(0, 120)))
      .finally(() => {
        if (chains.get(key) === next) chains.delete(key);
        done();
      });
    chains.set(key, next);
  };
  // A GROUP BURST IS ONE REQUEST (founder, 28 Oct, "Test whapi 2" report: five
  // photos, a "1 pise" and a "?" became separate turns, and the bot asked
  // "kitne piece?" right after being told). One member's messages are held
  // until they go quiet for WHAPI_BURST_MS (20 s; at most WHAPI_BURST_MAX_MS,
  // 60 s), then answered together: the photos and files first, in order, then
  // every line they typed as one message.
  const whapiReactions = new Map(); // group~sender~message~emoji -> when: Whapi hands each over twice
  const whapiBursts = new Map(); // group~sender -> { items, first, timer }
  const BURST_MS = Math.max(0, Number(process.env.WHAPI_BURST_MS || 20000));
  const BURST_MAX_MS = Math.max(BURST_MS, Number(process.env.WHAPI_BURST_MAX_MS || 60000));
  const whapiFlush = (k) => {
    const h = whapiBursts.get(k);
    if (!h) return;
    clearTimeout(h.timer);
    whapiBursts.delete(k);
    const media = h.items.filter((x) => x.w.kind);
    const texts = h.items.filter((x) => !x.w.kind);
    // Counted until each is handed to the bot: its photo album waits for the last one (core/mediaPending).
    const pend = require('../core/mediaPending');
    for (const x of media) {
      const chat = x.m.chatId || `wag-${x.w.group}@whapi`;
      pend.add(chat);
      whapiRun(x.w, x.m, () => {
        pend.done(chat);
        x.done();
      });
    }
    if (texts.length) {
      const last = texts[texts.length - 1];
      // Whapi hands each message over twice, seconds apart (live, 2 Nov: "New Durga | New
      // Durga" reached the collection group): the same words count once.
      const m = { ...last.m, body: [...new Set(texts.map((x) => String(x.m.body || '').trim()).filter(Boolean))].join('\n') };
      if (texts.length > 1) store.log('whapi', `group ${last.w.group}: ${texts.length} quick messages from ${last.w.senderName || last.w.sender} answered as one`);
      whapiRun(last.w, m, () => texts.forEach((x) => x.done()));
    }
  };
  const whapiDeleted = new Map(); // message id -> when it was deleted: a copy Whapi hands over later is not answered
  const whapiBurst = (w, m, done) => {
    if (w.id && whapiDeleted.has(String(w.id))) {
      store.log('whapi', `group ${w.group}: a message deleted for everyone came again — not answered`);
      return done();
    }
    if (!BURST_MS) return whapiRun(w, m, done);
    const k = w.group + '~' + (w.sender || '');
    const now = Date.now();
    const h = whapiBursts.get(k) || { items: [], first: now, timer: null };
    h.items.push({ w, m, done });
    clearTimeout(h.timer);
    h.timer = setTimeout(() => whapiFlush(k), Math.max(0, Math.min(BURST_MS, h.first + BURST_MAX_MS - now)));
    whapiBursts.set(k, h);
  };

  const timer = setInterval(async () => {
    // Only the PULL is guarded now: answering happens on the chats' own queues.
    // A PULL THAT NEVER CAME BACK (30 Oct, live: during a server stall at 08:33
    // one pull hung past its own timeout, "busy" stayed set, and no message was
    // taken for 75 minutes — 248 waited on the relay until a restart). After a
    // minute the pull is given up on and the next one goes; the relay offers
    // anything leased by the lost pull again.
    if (busy) {
      if (Date.now() - busySince < 60000) return;
      store.log('relay', `a pull hung for ${Math.round((Date.now() - busySince) / 1000)} s — given up, pulling again`);
    }
    busy = true;
    busySince = Date.now();
    const mine = busySince;
    const hard = new AbortController();
    const hardTimer = setTimeout(() => hard.abort(new Error('pull took over 20 s')), 20000);
    try {
      const res = await fetch(`${config.relay.url}/pull?${q}&lease=1`, {
        headers: auth,
        signal: AbortSignal.any ? AbortSignal.any([AbortSignal.timeout(15000), hard.signal]) : hard.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const events = await res.json();
      failures = 0;
      const rejected = [];
      let taken = 0;
      for (const evt of events) {
        // Still being answered, offered again because its lease ran out.
        if (evt.id && inFlight.has(evt.id)) continue;
        // SENSIBOT'S WEBHOOK (26 Oct, founder: groups through SensiBot's
        // WhatsApp beta). For now only logged — what it sends for a group is
        // not known yet — and only when its secret_key is ours. Never a chat.
        // WHAPI'S WEBHOOK (28 Oct, founder: the group number moves from
        // SensiBot to Whapi). Only with our ?key=, only the groups in
        // WHAPI_GROUP_ID; each group answered as one shared chat, as before.
        if (evt.source === 'whapi') {
          const whapi = require('../integrations/whapi');
          const b = evt.body || {};
          const msgs = whapi.keyOk(b._relayKey) ? whapi.messagesOf(b) : [];
          if (!whapi.keyOk(b._relayKey)) store.log('whapi', `webhook refused — the ?key= is not ours (…${String(b._relayKey || '').slice(-4) || 'none'})`);
          // What the bot is not handed still goes in the dashboard's chat log.
          else
            for (const o of whapi.othersOf(b, msgs.map((w) => w.id))) {
              try {
                require('../core/chatLog').groupMessage({ ...o, admin: o.dir === 'out' ? 'group phone' : undefined });
              } catch (_) {
                /* the log is a record, never a gate */
              }
            }
          // A phone or GST number written in the field sales group: that customer's own group, linked or made
          // (core/autoGroup, 15 Dec). Not waited on.
          if (whapi.keyOk(b._relayKey)) {
            const ag = require('../core/autoGroup');
            for (const o of whapi.othersOf(b, [])) if (o.dir === 'in' && ag.isFieldSales(o.group)) ag.fromText(o.text).catch(() => {});
          }
          // KEPT UNTIL ANSWERED (founder, 28 Oct, "Test whapi 2": a "KRDO" that
          // came 7 s before a restart was lost). Acknowledged only once every
          // message in it is answered; a restart before that and the relay
          // offers it again.
          if (!msgs.length) {
            if (evt.id) rejected.push(evt.id);
            continue;
          }
          if (evt.id) inFlight.add(evt.id);
          let left = msgs.length;
          const evtDone = () => {
            if (--left > 0 || !evt.id) return;
            ack([evt.id]).finally(() => inFlight.delete(evt.id));
          };
          {
            for (const w of msgs) {
              // WHO WROTE IT (founder, 28 Oct: "in group it not recognize person
              // who is customer"). Whapi names the sender, so the message is a
              // GROUP message from that number: the bot gives the member their
              // own conversation, cart and account (core/groupChat) and posts
              // the reply in the group, addressed to them. No number: the
              // group as one shared customer, as before.
              const sender = String(w.sender || '').replace(/\D/g, '');
              const m = sender
                ? { from: store.normPhone(sender), chatId: `wag-${w.group}@whapi`, chatName: 'WhatsApp group', isGroup: true, whapiGroup: w.group, profileName: w.senderName || '', id: w.id, contextId: w.quotedId || null, body: w.text, buttonId: null, hasMedia: Boolean(w.kind), mediaType: w.kind || 'text', fileName: '', location: null, sentAt: Date.now() }
                : { from: w.group, chatId: `wag-${w.group}@whapi`, chatName: 'WhatsApp group', isGroup: false, sensibotGroup: w.group, whapiGroup: w.group, profileName: w.senderName || 'Group', id: w.id, contextId: null, body: w.text, buttonId: null, hasMedia: Boolean(w.kind), mediaType: w.kind || 'text', fileName: '', location: null, sentAt: Date.now() };
              store.log('whapi', `group ${w.group}: ${w.senderName || w.sender || 'someone'} — ${w.reaction ? 'reacted ' + w.reaction.emoji : (w.kind ? '(' + w.kind + ') ' : '') + w.text.slice(0, 100)}`);
              // A reaction: at once, never merged with their words, and once.
              if (w.reaction) {
                const k = [w.group, w.sender, w.reaction.messageId, w.reaction.emoji].join('~');
                const seen = whapiReactions.get(k);
                if (whapiReactions.size > 500) whapiReactions.clear();
                whapiReactions.set(k, Date.now());
                if (seen && Date.now() - seen < 120000) {
                  evtDone();
                  continue;
                }
                whapiRun(w, { ...m, reaction: w.reaction }, evtDone);
                continue;
              }
              // Deleted for everyone: out of the wait, never answered (dropFromBurst).
              if (w.deleted) {
                if (whapiDeleted.size > 500) whapiDeleted.clear();
                whapiDeleted.set(w.deleted, Date.now());
                const gone = dropFromBurst(whapiBursts, w.group + '~' + (w.sender || ''), w.deleted);
                store.log('whapi', `group ${w.group}: ${w.senderName || w.sender || 'someone'} deleted a message — ${gone ? 'taken out before it was answered' : 'it was not waiting'}`);
                if (gone) gone.done();
                evtDone();
                continue;
              }
              // A decision in the collection group: at once, never merged with other words.
              if (w.collection) {
                whapiRun(w, { ...m, from: store.normPhone(sender || w.group), isGroup: true, sensibotGroup: undefined, collectionGroup: true, tapped: Boolean(w.tapped) }, evtDone);
                continue;
              }
              // A short text swiped onto a photo: that photo with those words (core/swipedPhoto).
              if (w.quotedId && !w.kind) {
                require('../core/swipedPhoto')
                  .attach(w, m)
                  .catch(() => false)
                  .then(() => whapiBurst(w, m, evtDone));
                continue;
              }
              whapiBurst(w, m, evtDone);
            }
          }
          continue;
        }
        if (evt.source === 'sensibot') {
          // SensiBot posts form data (secret_key=…&wa_number=…), which the
          // relay passes on unparsed.
          let b = evt.body || {};
          if (b.unparsed !== undefined) b = Object.fromEntries(new URLSearchParams(String(b.unparsed)));
          const want = String(process.env.SENSIBOT_WEBHOOK_SECRET || '');
          // Logged either way (it is only logged); a key that is not ours is
          // marked, with its last 4 characters so the right one can be set.
          const { secret_key, ...rest } = b;
          const okKey = Boolean(want) && String(secret_key || '') === want;
          store.log('sensibot', `webhook${okKey ? '' : ` (secret_key not ours: …${String(secret_key || '').slice(-4) || 'none'})`}: ` + JSON.stringify(rest).slice(0, 2000));
          // THE GROUP AS ONE CUSTOMER (founder, 26 Oct: "apply 3 until they
          // add" — SensiBot does not say WHO in the group wrote, and customers
          // are in it). One shared chat per group, answered like a customer
          // with no account: parts, prices, stock, nothing internal. The reply
          // is posted back through SensiBot (cloudTransport, "sbg-" chats).
          const group = String(rest.recipient || '').replace(/\D/g, '');
          const text = String(rest.message || '').trim();
          // ONLY THE GROUPS NAMED IN SENSIBOT_GROUP_ID (comma-separated): the
          // linked phone is in many groups (26 Oct, live: the bot answered a
          // cart posted in another group, 120363426275074403).
          const allowed = String(process.env.SENSIBOT_GROUP_ID || '').split(',').map((g) => g.replace(/\D/g, '')).filter(Boolean);
          // A group Whapi answers is left to Whapi (founder, 28 Oct): never two replies.
          if (okKey && rest.from === 'user' && group && text && allowed.includes(group) && !require('../integrations/whapi').answers(group) && String(process.env.SENSIBOT_GROUP_REPLY || 'true') !== 'false') {
            // A PHOTO OR FILE COMES AS A LINK to SensiBot's storage (founder,
            // 26 Oct: read the group's photos). Fetched only from there, and
            // handed to the bot exactly as a WhatsApp photo or document is.
            const link = /^https:\/\/[a-z0-9.-]+\.amazonaws\.com\/\S+$/i.test(text) && /founderscartin/i.test(text) ? text : null;
            const kind = link ? (/\.(jpe?g|png|webp)(\?|$)/i.test(link) ? 'image' : /\.(pdf|xlsx?|csv|docx?)(\?|$)/i.test(link) ? 'document' : null) : null;
            const fetchMedia = async () => {
              const r = await fetch(link, { signal: AbortSignal.timeout(30000) });
              if (!r.ok) throw new Error('HTTP ' + r.status);
              const buf = Buffer.from(await r.arrayBuffer());
              if (buf.length > 15 * 1024 * 1024) throw new Error('file too large');
              const ext = (link.split('?')[0].match(/\.([a-z0-9]+)$/i) || [])[1] || '';
              const mime = r.headers.get('content-type') && !/octet-stream/.test(r.headers.get('content-type')) ? r.headers.get('content-type').split(';')[0] : ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', csv: 'text/csv' })[ext.toLowerCase()] || 'application/octet-stream';
              return { base64: buf.toString('base64'), mime, fileName: link.split('?')[0].split('/').pop() };
            };
            if (/^https?:\/\/\S+$/.test(text) && !kind) store.log('sensibot', `group ${group}: a link that is not a photo or file we read — not answered`);
            else if (/^\[(image|album|document|video|audio|sticker)\]$/i.test(text)) store.log('sensibot', `group ${group}: ${text} with no file in it — nothing to read`);
            else {
              const m = { from: group, chatId: `sbg-${group}@sensibot`, chatName: 'WhatsApp group', isGroup: false, sensibotGroup: group, profileName: 'Group', id: null, contextId: null, body: kind ? '' : text, buttonId: null, hasMedia: Boolean(kind), mediaType: kind || 'text', fileName: '', location: null, sentAt: Date.now() };
              require('../integrations/sensibot').noteGroup(group);
              const key = 'sbg:' + group;
              const next = (chains.get(key) || Promise.resolve())
                .then(async () => {
                  if (kind) {
                    const f = await fetchMedia();
                    Object.assign(m, { mediaBase64: f.base64, mediaMime: f.mime, fileName: kind === 'document' ? f.fileName : '' });
                    store.log('sensibot', `group ${group}: ${kind} fetched (${Math.round(f.base64.length * 0.75 / 1024)} KB, ${f.mime}) — read like a WhatsApp ${kind}`);
                  }
                  return cloudTransports[0].injectIncoming(m);
                })
                .catch((e) => store.log('sensibot', `group ${group}: answering failed: ` + String((e && e.message) || e).slice(0, 120)))
                .finally(() => {
                  if (chains.get(key) === next) chains.delete(key);
                });
              chains.set(key, next);
            }
          }
          if (evt.id) rejected.push(evt.id); // handled: acked with the rest
          continue;
        }
        const genuine = verify(evt);
        if (genuine === false) {
          store.log('relay', 'webhook REJECTED: signature does not match WA_APP_SECRET');
          if (evt.id) rejected.push(evt.id);
          continue;
        }
        if (genuine === null && !warnedUnverifiable) {
          warnedUnverifiable = true;
          store.log('relay', 'WA_APP_SECRET is set but the relay sends no raw body - signatures cannot be checked until Render runs the new relay');
        }
        taken++;
        const key = chatOf(evt);
        if (holdable(evt)) {
          hold(key, evt);
          continue;
        }
        // Anything else from this chat goes after the burst it follows.
        flush(key);
        enqueue(key, evt);
      }
      await ack(rejected);
      if (taken) store.log('relay', `${taken} webhook event(s) taken (${chains.size} chat queue(s) busy)`);
    } catch (e) {
      failures++;
      if (failures === 5 || failures % 100 === 0) {
        store.log('relay', `poll failing (${failures}x): ${String(e.message || e).slice(0, 80)} — Render service so raha hoga, jagane ki koshish jaari`);
      }
    } finally {
      clearTimeout(hardTimer);
      // A pull given up on that ends later does not free the one running now.
      if (busySince === mine) busy = false;
    }
  }, Math.max(2000, config.relay.pollMs));
  store.log('relay', `webhook relay poller on: ${config.relay.url} (har ${config.relay.pollMs}ms)`);
  return { stop: () => clearInterval(timer) };
}

// A MESSAGE DELETED WHILE IT WAITS IN A GROUP BURST (founder, 7 Dec, Anil Trading Impex review) leaves the burst, so it
// is never answered. -> the item taken out, or null (already answered, or never here).
function dropFromBurst(bursts, key, messageId) {
  const h = bursts.get(key);
  if (!h || !messageId) return null;
  const i = h.items.findIndex((x) => x.w && String(x.w.id) === String(messageId));
  if (i < 0) return null;
  const [gone] = h.items.splice(i, 1);
  if (!h.items.length) {
    clearTimeout(h.timer);
    bursts.delete(key);
  }
  return gone;
}

module.exports = { start, newerWaiting, _verify: verify, _dropFromBurst: dropFromBurst };
