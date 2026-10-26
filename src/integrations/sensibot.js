'use strict';
// THE GROUP, THROUGH SENSIBOT (founder, 26 Oct: "the bot should only post
// updates/alerts into the group (no replies)"). Meta's API cannot post to a
// group for our numbers (131215), so a group post goes through SensiBot's
// WhatsApp beta — the phone linked there (+91 92170 30421), which is in the
// group. Posting only: what the group writes reaches the bot as a SensiBot
// webhook (wa/relayPoller) and is logged, never answered.
//
//   SENSIBOT_API_TOKEN   SensiBot API token (Authorization: Bearer)
//   SENSIBOT_WA_NUMBER   the linked phone, e.g. +919217030421
//   SENSIBOT_GROUP_ID    the group, as SensiBot names it (120363…)
const store = require('../store');

const URL = 'https://api.sensibot.io/whatsappbeta/send';

function settings() {
  return {
    token: String(process.env.SENSIBOT_API_TOKEN || '').trim(),
    from: String(process.env.SENSIBOT_WA_NUMBER || '').trim(),
    group: String(process.env.SENSIBOT_GROUP_ID || '').trim(),
  };
}

const enabled = () => {
  const s = settings();
  return Boolean(s.token && s.from && s.group);
};

// -> true when SensiBot took it. Never throws: an alert that cannot go to the
// group must not stop what raised it.
async function postToGroup(text, { group } = {}) {
  const s = settings();
  const to = group || s.group;
  const message = String(text || '').trim();
  if (!s.token || !s.from || !to || !message) return false;
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify({ wa_number: s.from, recipient: to, is_group: true, type: 'text', message }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.text().catch(() => '');
    if (!res.ok) {
      store.log('sensibot', `group post refused (HTTP ${res.status}): ${body.slice(0, 200)}`);
      return false;
    }
    store.log('sensibot', `posted to group ${to}: ${message.split('\n')[0].slice(0, 80)}`);
    return true;
  } catch (e) {
    store.log('sensibot', 'group post failed: ' + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}

module.exports = { postToGroup, enabled, _settings: settings };
