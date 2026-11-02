'use strict';
// The catalogue, searchable by meaning — and nothing else.
//
// This module answers ONE question: which part is the customer talking about?
// It never answers what it costs or whether we have it. Those come from the
// portal every time, because a cached price is a wrong price.
//
//   customer words -> [vector search here] -> part number -> portal -> reply
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const config = require('../../config');
const store = require('../../store');
const db = require('../kb/db');
const embeddings = require('../kb/embeddings');
const parse = require('./parse');

function enabled() {
  return db.configured();
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ------------------------------------------------------------------ import
//
// Idempotent on the part number, not on the file: a later export of the same
// catalogue UPDATES the rows it carries rather than duplicating them, which is
// what makes re-importing after a catalogue change safe.
async function importFile(filePath, opts = {}) {
  if (!enabled()) throw new Error('DATABASE_URL is not set - nowhere to put the catalogue');

  const fileName = path.basename(filePath);
  const stats = {
    rowsRead: 0,
    skipped: 0,
    inserted: 0,
    updated: 0,
    embedded: 0,
    embedFailed: 0,
    header: [],
  };

  // READ IN PIECES, NOT ALL AT ONCE.
  //
  // This used to slurp the file into a string and parse every row into memory
  // before storing anything. A real export is 272,000 rows and 56 MB, and it
  // died with "JavaScript heap out of memory" inside a 512 MB container,
  // having imported nothing. Rows now go to the database as they are read, and
  // memory stays flat however big the catalogue gets.
  const hash = crypto.createHash('sha256');
  const reader = parse.rowReader();
  const seen = new Set();
  let col = null;

  const store_ = async (r) => {
    if (!col) {
      // The first row is the header. A file whose columns cannot be read is
      // refused HERE, before a quarter of a million rows go in against the
      // wrong ones.
      const h = parse.readHeader(r);
      if (h.error) throw new Error(h.error);
      col = h.col;
      stats.header = h.header;
      return;
    }
    const p = parse.rowToPart(r, col);
    if (!p || seen.has(p.normPartNo)) {
      stats.skipped++; // unusable, or the same part listed twice in one export
      return;
    }
    seen.add(p.normPartNo);
    stats.rowsRead++;
    await upsertPart(p, fileName, stats);
    if (opts.onRow && stats.rowsRead % 5000 === 0) opts.onRow(stats.rowsRead);
  };

  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });
  for await (const chunk of stream) {
    hash.update(chunk, 'utf8');
    for (const r of reader.push(chunk)) await store_(r);
  }
  for (const r of reader.end()) await store_(r);

  if (!col) throw new Error('the file is empty');
  if (!stats.rowsRead) throw new Error('no usable rows. Columns seen: ' + stats.header.join(', '));

  // The import record is written AFTER the rows, because the row count is not
  // known until the file has been read.
  const res = await db.query(
    'INSERT INTO bot_parts_imports (file_name, file_hash, rows_read) VALUES ($1,$2,$3) RETURNING id',
    [fileName, hash.digest('hex'), stats.rowsRead],
    null,
  );
  const importId = res && res.rows[0] ? res.rows[0].id : null;

  // Rows first, embeddings after. A catalogue of a quarter of a million parts
  // is hours of embedding calls, and the rows are useful immediately: an exact
  // part-number lookup needs no vector at all.
  if (opts.embed !== false) {
    stats.embedded = await embedPending(opts.embedLimit || Infinity, (n) => {
      if (opts.onProgress) opts.onProgress(n);
    });
  }

  if (importId) {
    await db.query(
      'UPDATE bot_parts_imports SET inserted=$2, updated=$3, skipped=$4, embedded=$5, stats=$6 WHERE id=$1',
      [importId, stats.inserted, stats.updated, stats.skipped, stats.embedded, JSON.stringify(stats)],
    );
  }
  store.log('parts', `catalogue import ${fileName}: +${stats.inserted} new, ${stats.updated} updated`);
  return stats;
}

// ONE PART, WRITTEN OR UPDATED.
//
// Keyed on the normalised part number, so a later export of the same catalogue
// updates what it carries instead of duplicating it. A row whose words changed
// loses its vector on purpose — whatever was embedded describes the old text.
async function upsertPart(p, fileName, stats) {
  const searchable = parse.searchableText(p);
  const r = await db.query(
    `INSERT INTO bot_parts (part_no, norm_part_no, name, brand, fitment, category, searchable, source_file, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
     ON CONFLICT (norm_part_no) DO UPDATE
       SET part_no = EXCLUDED.part_no,
           name = EXCLUDED.name,
           brand = COALESCE(EXCLUDED.brand, bot_parts.brand),
           fitment = COALESCE(EXCLUDED.fitment, bot_parts.fitment),
           category = COALESCE(EXCLUDED.category, bot_parts.category),
           -- the text changed, so whatever was embedded is stale
           embedding = CASE WHEN bot_parts.searchable IS DISTINCT FROM EXCLUDED.searchable
                            THEN NULL ELSE bot_parts.embedding END,
           searchable = EXCLUDED.searchable,
           source_file = EXCLUDED.source_file,
           active = true,
           updated_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [p.partNo, p.normPartNo, p.name, p.brand, p.fitment, p.category, searchable, fileName],
    null,
  );
  if (!r || !r.rows[0]) return;
  if (r.rows[0].inserted) stats.inserted++;
  else stats.updated++;
}

// Embed whatever has no vector yet. Safe to stop and re-run — it picks up
// where it left off, which matters when the catalogue is large.
async function embedPending(limit = 500, onProgress) {
  if (!enabled() || !embeddings.available()) return 0;
  let done = 0;
  const BATCH = 100;
  while (done < limit) {
    const res = await db.query(
      'SELECT id, searchable FROM bot_parts WHERE embedding IS NULL AND active ORDER BY id LIMIT $1',
      [Math.min(BATCH, limit - done)],
      { rows: [] },
    );
    const rows = (res && res.rows) || [];
    if (!rows.length) break;

    // A hundred at a time. One call per part would be days for a catalogue
    // this size; measured, a batch of 100 takes under two seconds.
    const vectors = await embeddings.embedBatch(rows.map((r) => r.searchable));

    // ONE round trip for the whole batch, not one per part. Writing them
    // individually meant 100,000 statements for a catalogue this size, and
    // the database round trip — not the embedding API — became the slow part.
    const ids = [];
    const vecs = [];
    for (let i = 0; i < rows.length; i++) {
      if (!vectors[i]) continue; // left for the next run rather than lost
      ids.push(rows[i].id);
      vecs.push(embeddings.toSqlVector(vectors[i]));
    }
    let stored = 0;
    if (ids.length) {
      const w = await db.query(
        `UPDATE bot_parts SET embedding = v.emb::vector
           FROM (SELECT unnest($1::bigint[]) AS id, unnest($2::text[]) AS emb) v
          WHERE bot_parts.id = v.id`,
        [ids, vecs],
        null,
      );
      stored = (w && w.rowCount) || 0;
      done += stored;
    }
    if (onProgress) onProgress(done);
    // Nothing came back at all: the service is down or the quota is spent, and
    // hammering it will not help. Stop and let the run be resumed.
    if (!stored) {
      store.log('parts', 'embedding stopped after ' + done + ' — nothing came back for the last batch');
      break;
    }
  }
  return done;
}

// ------------------------------------------------------------------ lookup
//
// -> { partNo, name, similarity, exact } | null
//
// An EXACT part number wins outright and costs no embedding call: a customer
// who typed the number does not need to be guessed at.
async function find(text, opts = {}) {
  if (!enabled()) return null;
  const asked = String(text || '').trim();
  if (!asked) return null;

  const exactKey = parse.normPartNo(asked);
  if (exactKey.length >= 5) {
    const r = await db.query(
      'SELECT part_no, name, brand, fitment FROM bot_parts WHERE norm_part_no = $1 AND active LIMIT 1',
      [exactKey],
      { rows: [] },
    );
    if (r && r.rows[0]) {
      await noteUsed(r.rows[0].part_no);
      return { partNo: r.rows[0].part_no, name: r.rows[0].name, similarity: 1, exact: true };
    }
  }

  const vec = await embeddings.embed(asked);
  if (!vec) return null;

  const k = opts.topK || config.parts.topK;
  const res = await db.query(
    `SELECT part_no, name, brand, fitment, 1 - (embedding <=> $1::vector) AS similarity
       FROM bot_parts
      WHERE active AND embedding IS NOT NULL
      ORDER BY embedding <=> $1::vector
      LIMIT $2`,
    [embeddings.toSqlVector(vec), k],
    { rows: [] },
  );
  const rows = (res && res.rows) || [];
  if (!rows.length) return null;

  const best = rows[0];
  const second = rows[1];
  const sim = Number(best.similarity);
  const threshold = opts.threshold || config.parts.threshold;
  if (sim < threshold) return { candidates: rows, similarity: sim, partNo: null };

  // TOO CLOSE TO CALL. Two parts within a whisker of each other is the wiper
  // case again: the right size in the wrong brand sits next to the right one.
  // A near-tie is shown, not chosen.
  if (second && sim - Number(second.similarity) < config.parts.margin) {
    return { candidates: rows, similarity: sim, partNo: null, tooClose: true };
  }

  // A CLOSE MATCH IS STILL NOT PERMISSION TO IGNORE THE BRAND.
  //
  // Nearest-neighbour will happily return a Fortuner blade for "Cartend wiper
  // blade 17 number" when no Cartrends 17 exists — it is the nearest thing in
  // the catalogue, and being nearest is not being right. So the same rule the
  // keyword path uses applies here: every distinctive word the customer said
  // has to appear somewhere in the part's name, number, brand or fitment.
  //
  // This is why the export wants a brand column. Without one, "Cartrends" is
  // nowhere in "Wiper Blade | 16 Inches | All Cars" and the customer is shown
  // the options instead — safe, but one question more than necessary.
  const availability = require('../availability');
  const trusted = availability.matchTrustworthy(asked, {
    partNo: best.part_no,
    name: [best.name, best.brand, best.fitment].filter(Boolean).join(' '),
  });
  if (!trusted) {
    store.log('parts', `"${asked.slice(0, 40)}" nearest is ${best.part_no} but it contradicts the question - showing options`);
    return { candidates: rows, similarity: sim, partNo: null, contradicts: true };
  }

  await noteUsed(best.part_no);
  return { partNo: best.part_no, name: best.name, similarity: sim, exact: false, candidates: rows };
}

// ------------------------------------------------------------------ by model code
//
// "68p ka radiator" (QA review, 7 Oct): the code names the car the way the
// trade does, and the part word names the family — one query, no vectors.
// Every part word has to be in the name (in the catalogue's words or theirs:
// "shocker" finds "Absorber"); the code has to sit right after the 5-digit
// family (17700 M68P 00). -> [{ partNo, name, brand, fitment }] (maybe empty),
// or null when there is nothing to ask with.
async function byModelCode(phrase, opts = {}) {
  if (!enabled()) return null;
  const words = require('../partWords');
  const code = words.modelCodeIn(phrase);
  if (!code) return null;
  const partish = require('../partish');
  // In the catalogue's own words first: "disc plate" is its "clutch plate".
  const partWords = require('../availability')
    .distinctiveWords(words.inCatalogueWords(phrase))
    .filter((w) => !words.modelCodeIn(w) && !partish.isCarWord(w) && !partish.isFiller(w) && !partish.isYear(w));
  if (!partWords.length) return null; // a car with no part named: "which part?"
  const params = ['^[0-9]{5}' + code];
  const conds = partWords.map((w) => {
    params.push(words.synonymsOf(w).map((s) => '%' + s + '%'));
    return `name ILIKE ANY($${params.length}::text[])`;
  });
  params.push(40);
  ensureTrigram().catch(() => false); // the regex uses the trigram index once it exists
  const r = await db.query(
    `SELECT part_no, name, brand, fitment FROM bot_parts
      WHERE active AND norm_part_no ~ $1 AND ${conds.join(' AND ')}
      ORDER BY usage_count DESC, part_no
      LIMIT $${params.length}`,
    params,
    null,
  );
  if (!r) return null;
  // BY MEANING WHEN THE WORDS DO NOT MATCH (8 Oct: the trade's names — "disc
  // plate" for the catalogue's "Clutch Plate" — kept failing one word at a
  // time). Among the parts with this model code, the nearest in meaning; only
  // a close one, and never one of another code.
  if (!r.rows.length) return byCodeMeaning(code, words.inCatalogueWords(phrase), opts);
  // THE PART ITSELF FIRST (live, 7 Oct: "68p radiator" found the catalogue's
  // "Radiator / Cooling / Belt" rows before "Radiator", 17700M68P00). A name
  // whose first section IS what they asked ranks above one that merely
  // contains the words; when such rows exist, only they are offered.
  // Where on the car is matched anywhere in the name (the SQL already did);
  // the part's own words are what the first section has to be.
  const isPos = (w) => partish.isPositionWord(w) || ['left', 'right', 'front', 'rear'].some((p) => words.synonymsOf(p).includes(w));
  const groups = partWords.filter((w) => !isPos(w)).map((w) => words.synonymsOf(w).map((s) => s.toLowerCase()));
  const named = new Set(groups.flat());
  const GENERIC = /^(assembly|assy|asm|comp|complete|set|kit|unit|sub|a|s|and|with)$/;
  const head = (name) => ' ' + String(name || '').split('|')[0].toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const score = (name) => {
    let h = head(name);
    if (!groups.every((syn) => syn.some((s) => h.includes(' ' + s + ' ')))) return 1;
    for (const s of [...named].sort((a, b) => b.length - a.length)) h = h.split(' ' + s + ' ').join(' ');
    const left = h.split(' ').filter((w) => w && !GENERIC.test(w) && !isPos(w) && !named.has(w));
    return left.length ? 2 : 3; // 3: "Radiator", "Oil Filter", "Absorber Assembly Rear Shock"
  };
  const rows = r.rows.map((x) => ({ partNo: x.part_no, name: x.name, brand: x.brand || null, fitment: x.fitment || null, score: score(x.name) }));
  const best = Math.max(0, ...rows.map((x) => x.score));
  return rows
    .filter((x) => x.score === best)
    .slice(0, opts.limit || 8)
    .map(({ score: _s, ...x }) => x);
}

async function byCodeMeaning(code, phrase, opts = {}) {
  const vec = await embeddings.embed(phrase).catch(() => null);
  if (!vec) return [];
  const r = await db.query(
    `SELECT part_no, name, brand, fitment, 1 - (embedding <=> $2::vector) AS similarity
       FROM bot_parts
      WHERE active AND embedding IS NOT NULL AND norm_part_no ~ $1
      ORDER BY embedding <=> $2::vector
      LIMIT 5`,
    ['^[0-9]{5}' + code, embeddings.toSqlVector(vec)],
    null,
  );
  const rows = ((r && r.rows) || []).filter((x) => Number(x.similarity) >= (opts.meaningThreshold || config.parts.codeMeaningThreshold));
  if (!rows.length) return [];
  // The best, and any that are as good (sizes of the same part).
  const best = Number(rows[0].similarity);
  store.log('parts', `"${phrase.slice(0, 40)}" by meaning within ${code}: ${rows[0].part_no} (${best.toFixed(2)})`);
  return rows
    .filter((x) => best - Number(x.similarity) < 0.02 && String(x.name || '').split('|')[0].trim() === String(rows[0].name || '').split('|')[0].trim())
    .map((x) => ({ partNo: x.part_no, name: x.name, brand: x.brand || null, fitment: x.fitment || null, byMeaning: true }));
}

// ------------------------------------------------------------------ near numbers
//
// A part number with a typo ANYWHERE in it (QA review, 7 Oct: the portal
// search only ever caught one in the last characters). Trigram similarity on
// the stored numbers (pg_trgm); the extension and its index are set up once,
// in the background — until the index exists the query is only slower.
let trgm = null; // null = not tried, true / false = known
async function ensureTrigram() {
  if (trgm !== null) return trgm;
  const r = await db.query('CREATE EXTENSION IF NOT EXISTS pg_trgm', undefined, null);
  trgm = Boolean(r);
  if (trgm) {
    db.query('CREATE INDEX IF NOT EXISTS bot_parts_norm_trgm_idx ON bot_parts USING gin (norm_part_no gin_trgm_ops)', undefined, null).then(
      (x) => store.log('parts', x ? 'trigram index on part numbers ready' : 'trigram index could not be built — near-number search stays slow'),
    );
  } else {
    store.log('parts', 'pg_trgm is not available — near part numbers come from the portal only');
  }
  return trgm;
}
// -> [{ partNo, name, similarity }] closest first, or [] / null.
async function nearNumbers(text, limit = 8) {
  if (!enabled()) return null;
  const want = parse.normPartNo(text);
  if (want.length < 6 || !(await ensureTrigram())) return null;
  const r = await db.query(
    `SELECT part_no, name, similarity(norm_part_no, $1) AS sim FROM bot_parts
      WHERE active AND norm_part_no % $1
      ORDER BY sim DESC, part_no LIMIT $2`,
    [want, limit],
    null,
  );
  return r ? r.rows.map((x) => ({ partNo: x.part_no, name: x.name, similarity: Number(x.sim) })) : null;
}

// PART NUMBERS CONTAINING A PIECE OF ONE ("C7000 ARM" — 8 Oct, live, a
// handwritten list: the end of a Hyundai number, 54500-C7000, and the part's
// name). -> [{ partNo, name }] or null when the index is off. Capped: a piece
// that is in hundreds of numbers says nothing on its own.
// CATALOGUE NUMBERS WRITTEN WITH A SPACE OR A DASH ("CT001 GREEN"): -> Map of
// the number run together ("CT001GREEN") -> the catalogue's own spelling, for
// the ones that are a whole catalogue number. null when the index is off.
async function exactNumbers(texts) {
  if (!enabled()) return null;
  const want = [...new Set((texts || []).map((x) => parse.normPartNo(x)).filter((x) => x.length >= 5))].slice(0, 200);
  if (!want.length) return new Map();
  const r = await db.query('SELECT part_no, norm_part_no FROM bot_parts WHERE active AND norm_part_no = ANY($1)', [want], null);
  return new Map(((r && r.rows) || []).map((x) => [x.norm_part_no, x.part_no]));
}

// The catalogue's NAME for each part number -> Map(normalised number -> name).
// The portal's order lines carry no names, and a bare "0102EZ101350NA" does
// not say it is a Mahindra Scorpio N hood (31 Oct, live).
async function namesOf(partNos) {
  if (!enabled()) return new Map();
  const want = [...new Set((partNos || []).map((x) => parse.normPartNo(x)).filter((x) => x.length >= 4))].slice(0, 200);
  if (!want.length) return new Map();
  const r = await db.query('SELECT norm_part_no, name FROM bot_parts WHERE active AND norm_part_no = ANY($1)', [want], null);
  return new Map(((r && r.rows) || []).filter((x) => x.name).map((x) => [x.norm_part_no, x.name]));
}

// The catalogue's BRAND for each part number -> Map(normalised number -> brand),
// for a priced line the portal sent without one (founder, 31 Oct: brand on the
// draft SO and on every part search result).
async function brandsOf(partNos) {
  if (!enabled()) return new Map();
  const want = [...new Set((partNos || []).map((x) => parse.normPartNo(x)).filter((x) => x.length >= 4))].slice(0, 200);
  if (!want.length) return new Map();
  const r = await db.query('SELECT norm_part_no, brand FROM bot_parts WHERE active AND norm_part_no = ANY($1)', [want], null);
  return new Map(((r && r.rows) || []).filter((x) => x.brand).map((x) => [x.norm_part_no, x.brand]));
}

async function containing(fragment, limit = 400) {
  if (!enabled()) return null;
  const want = parse.normPartNo(fragment);
  if (want.length < 4) return null;
  const r = await db.query(
    `SELECT part_no, name FROM bot_parts WHERE active AND norm_part_no LIKE '%' || $1 || '%' ORDER BY length(norm_part_no), part_no LIMIT $2`,
    [want, limit],
    null,
  );
  return r ? r.rows.map((x) => ({ partNo: x.part_no, name: x.name })) : null;
}

// Every part whose number starts with this stem (core/partFamily). -> [{ partNo, name, brand }] | null
async function family(stem, limit = 40) {
  if (!enabled()) return null;
  const want = parse.normPartNo(stem);
  if (want.length < 6) return null;
  const r = await db.query(`SELECT part_no, name, brand FROM bot_parts WHERE active AND norm_part_no LIKE $1 || '%' ORDER BY part_no LIMIT $2`, [want, limit], null);
  return r ? r.rows.map((x) => ({ partNo: x.part_no, name: x.name, brand: x.brand })) : null;
}

// REMEMBER A PART THE BOT JUST WORKED OUT.
//
// The catalogue export fills this table in one go, but the bot also resolves
// parts the hard way every day — a portal search that came back with one row,
// a size out of a learned range, a number a person gave. Each of those cost
// something to find, and none of it was kept: the next customer to ask paid
// the same cost again.
//
// So every part the bot successfully identifies is written here with whatever
// the portal calls it, and embedded. The next question like it is a vector
// lookup instead of a search, a guess, or a message to a person.
//
// PRICE AND STOCK ARE STILL NOT STORED. Only which part it is.
//
// Never throws and never blocks a reply: the customer already has their
// answer by the time this runs.
async function remember(part) {
  if (!enabled()) return false;
  const partNo = String((part && part.partNo) || '').trim();
  if (!partNo) return false;
  const normed = parse.normPartNo(partNo);
  if (normed.length < 3) return false;

  try {
    const row = {
      partNo,
      name: String((part && part.name) || '').trim() || partNo,
      brand: (part && part.brand) || null,
      fitment: (part && part.fitment) || null,
      category: (part && part.category) || null,
    };
    const searchable = parse.searchableText(row);

    // Only embed when it is new or the words changed — a part seen fifty times
    // a day must not cost fifty embedding calls.
    const existing = await db.query(
      'SELECT id, searchable, embedding IS NOT NULL AS has_vec FROM bot_parts WHERE norm_part_no = $1',
      [normed],
      { rows: [] },
    );
    const prev = existing && existing.rows[0];
    if (prev && prev.searchable === searchable && prev.has_vec) return false;

    const vec = await embeddings.embed(searchable);
    await db.query(
      `INSERT INTO bot_parts (part_no, norm_part_no, name, brand, fitment, category, searchable, embedding, source, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::vector,'learned',true)
       ON CONFLICT (norm_part_no) DO UPDATE
         SET name = EXCLUDED.name,
             brand = COALESCE(EXCLUDED.brand, bot_parts.brand),
             fitment = COALESCE(EXCLUDED.fitment, bot_parts.fitment),
             searchable = EXCLUDED.searchable,
             embedding = COALESCE(EXCLUDED.embedding, bot_parts.embedding),
             active = true,
             updated_at = now()`,
      [partNo, normed, row.name, row.brand, row.fitment, row.category, searchable, vec ? embeddings.toSqlVector(vec) : null],
      null,
    );
    store.log('parts', 'remembered ' + partNo + (prev ? ' (updated)' : ' (new)'));
    return true;
  } catch (e) {
    store.log('parts', 'could not remember ' + partNo + ': ' + String((e && e.message) || e).slice(0, 80));
    return false;
  }
}

async function noteUsed(partNo) {
  await db.query(
    'UPDATE bot_parts SET usage_count = usage_count + 1, last_used_at = now() WHERE part_no = $1',
    [partNo],
  );
}

async function stats() {
  const r = await db.query(
    `SELECT count(*)::int AS total,
            count(embedding)::int AS embedded,
            count(*) FILTER (WHERE usage_count > 0)::int AS used
       FROM bot_parts WHERE active`,
    [],
    { rows: [] },
  );
  return (r && r.rows[0]) || { total: 0, embedded: 0, used: 0 };
}

// The phrases customers use for a part, remembered by meaning (./aliases).
// Re-exported here so callers have one door into "which part is this?":
//
//   find(text)          the catalogue, by meaning
//   recall(text)        a phrase a person already answered, by meaning
//   rememberPhrase(...)  keep one, so nobody is asked it twice
const aliases = require('./aliases');

module.exports = {
  family,
  enabled,
  importFile,
  embedPending,
  find,
  byModelCode,
  nearNumbers,
  containing,
  exactNumbers,
  namesOf,
  brandsOf,
  _resetTrigram: () => {
    trgm = null;
  },
  remember,
  stats,
  searchableText: parse.searchableText,
  recall: aliases.recall,
  rememberPhrase: aliases.remember,
  aliases,
};
