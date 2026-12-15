'use strict';
// THE PERSON'S OWN WORDS ARE SEARCHED, WHOEVER WRITES (founder, 7 Dec: "make ai handle everyone equally";
// live, Amit Kumar: "8000 perfomax 5w40 3.5lt" was searched as "Motul 8000 X-cess 5W40 3.5L" — a product
// line he never wrote, the name of another Motul oil — and he was offered a 15W40, while Shubham's
// "5w40 3.5ltr motul" was searched as he wrote it and found the oil at once).
//
// A word the assistant put into a part search that nobody wrote in this chat is kept only when it is a
// common catalogue word: "blade", "inch", "Motul" — fifty names or more carry it, so it helps the search
// and names nothing new ("16 no cartrend wiper" -> "Cartrend wiper blade 16 inch" still works). A rare
// one ("X-cess": one name), a word the catalogue never uses, or a number nobody wrote is the assistant's
// guess, and it is dropped. Until the catalogue's words are loaded (or with no catalogue), the search goes
// as the assistant wrote it.
//
//   forSearch(description, { chatId, body }) -> the description, with the guessed words taken out
//   keep(description, theirText)             -> { text, dropped } (the rule itself, for tests)
const store = require('../store');

const COMMON = 50; // catalogue names a word must be in to be added unasked
const REFRESH_MS = 12 * 60 * 60 * 1000;
const RECENT_TURNS = 40;

let counts = null; // word -> how many catalogue names carry it
let loadedAt = 0;
let loading = null;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// Every word of the catalogue's names and brands, with how many parts carry it. One query, in the
// database (about 13 s on 270,000 parts), twice a day.
function load() {
  if (loading) return loading;
  const db = require('./kb/db');
  if (!db.configured()) return Promise.resolve(null);
  loading = db
    .query(
      "SELECT w, count(*)::int AS n FROM bot_parts, regexp_split_to_table(lower(coalesce(name, '') || ' ' || coalesce(brand, '')), '[^a-z0-9]+') AS w WHERE active AND length(w) >= 3 GROUP BY w",
      [],
      null,
    )
    .then((r) => {
      if (r && r.rows && r.rows.length) {
        counts = new Map(r.rows.map((x) => [x.w, Number(x.n) || 0]));
        loadedAt = Date.now();
        store.log('ownwords', `catalogue words loaded: ${counts.size}`);
      }
      return counts;
    })
    .catch(() => counts)
    .finally(() => {
      loading = null;
    });
  return loading;
}

function ready() {
  if (!counts || Date.now() - loadedAt > REFRESH_MS) load().catch(() => {});
  return Boolean(counts);
}

// What the people in this chat wrote: this message and the recent ones (ours left out).
function theirText(chatId, body) {
  const turns = chatId ? require('./conversation').turns(chatId).filter((t) => t.role !== 'us').slice(-RECENT_TURNS) : [];
  return [...turns.map((t) => t.text), String(body || '')].join(' ');
}

function keep(description, theirs, catalogue) {
  if (catalogue === undefined) {
    ready();
    catalogue = counts;
  }
  const text = String(description || '').trim();
  const written = norm(theirs);
  if (!text || !written || !catalogue) return { text, dropped: [] };
  const words = require('./partWords');
  const said = (w) => words.synonymsOf(w.toLowerCase()).some((s) => norm(s) && written.includes(norm(s)));
  const dropped = [];
  const all = text.split(/\s+/);
  let theirsFound = 0;
  const kept = all.filter((raw) => {
    const w = norm(raw);
    if (!w) return true;
    if (said(raw.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '')) || written.includes(w)) {
      theirsFound++;
      return true;
    }
    // Numbers, part numbers, sizes and short words (RH, LH, FR) are never taken out:
    // they may come from a photo, a voice note or a file the person sent.
    if (/\d/.test(w) || w.length < 3) return true;
    // A product name nobody wrote, and rare in the catalogue, is taken out.
    const common = (catalogue.get(w) || 0) >= COMMON;
    if (!common) dropped.push(raw);
    return common;
  });
  // Only when the search is plainly built from what they typed (two or more of its words,
  // and half or more): a list read off a photo or a file goes as it was.
  const plainlyTheirs = theirsFound >= 2 && theirsFound * 2 >= all.filter((w) => norm(w)).length;
  if (!dropped.length || !plainlyTheirs) return { text, dropped: [] };
  return { text: kept.join(' '), dropped };
}

function forSearch(description, { chatId, body } = {}) {
  if (!ready()) return String(description || '').trim();
  const r = keep(description, theirText(chatId, body));
  if (r.dropped.length) store.log('ownwords', `${chatId || '-'}: "${String(description).slice(0, 60)}" searched as "${r.text.slice(0, 60)}" — never written: ${r.dropped.join(', ')}`);
  return r.text;
}

module.exports = { forSearch, keep, theirText, load, _set: (m) => { counts = m; loadedAt = m ? Date.now() : 0; } };
