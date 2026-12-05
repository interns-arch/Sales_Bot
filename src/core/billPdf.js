'use strict';
// THE PARTS ON A BILL PDF, KEPT UNTIL SOMEONE ASKS (founder, 28 Nov: "bot not search bill which has part but when
// anyone send this and say to check that part about availablity then only bot check that pdf"; live, Shubham
// Maurya's "MGP 27-11.pdf" — an invoice of 117 part lines — was read in full, called our own paperwork, and the lines
// thrown away; his "is pdf ko padho … order karna hai" then got 4 and 6 part numbers the model made up).
//
// A bill, invoice or SO is never searched by itself. Its lines are kept per chat; the agent's parts_from_pdf tool
// runs them as a list only when the person asks about them. A plain parts list PDF is searched at once, as before.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_CHATS = 500;

function file() {
  return path.join(config.dataDir, 'bill-pdfs.json');
}

let cache = null;
function all() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(file(), 'utf8')) || {};
  } catch (_) {
    cache = {};
  }
  return cache;
}

function save() {
  try {
    const now = Date.now();
    const keys = Object.keys(cache).filter((k) => now - (cache[k].at || 0) < KEEP_MS).sort((a, b) => cache[b].at - cache[a].at).slice(0, MAX_CHATS);
    cache = Object.fromEntries(keys.map((k) => [k, cache[k]]));
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(cache));
  } catch (_) {}
}

// lines: [{ item, qty, description }]
function remember(chatId, { fileName, lines, kind }) {
  if (!chatId || !Array.isArray(lines) || !lines.length) return;
  all()[chatId] = {
    at: Date.now(),
    fileName: fileName || null,
    kind: kind || null,
    lines: lines.map((l) => ({ item: String(l.item || '').trim(), qty: Math.max(1, Math.floor(Number(l.qty)) || 1), description: l.description || null })).filter((l) => l.item),
  };
  save();
}

// The last bill PDF of this chat, within KEEP_MS, or null.
function get(chatId) {
  const h = all()[chatId];
  return h && Date.now() - (h.at || 0) < KEEP_MS && h.lines && h.lines.length ? h : null;
}

// The lines as a typed list, one "PARTNO xQTY" per line: listJob reads it like any list.
function asListText(h) {
  return (h ? h.lines : []).map((l) => `${l.item} x${l.qty}`).join('\n');
}


// The config with the chat's kept bill PDF as the message: take_list then reads its real lines, never the model's copy.
function configWithPdf(config, h) {
  const cf = (config && config.configurable) || {};
  const msg = cf.message || {};
  return { ...config, configurable: { ...cf, message: { ...msg, body: h.lines.length >= 3 ? asListText(h) : '', id: String(msg.id || msg.body || '') + ':pdf', _photoLines: undefined, _followUp: false } } };
}

module.exports = { remember, get, asListText, configWithPdf, _reset: () => { cache = null; } };
