'use strict';
// OUR WEBSITE'S PRODUCT PHOTOS, kept on this machine.
//
// Founder, 3 Oct: "It should fetch the Products Photograph from website, so
// that Products are recognized Properly".
//
// cartrends.in is a Shopify store. Its /products.json stops at 25,000 products
// (page 101 answers 400) and, of those, 50 had a photo — but its SITEMAPS list
// every product, ~156 files of 1,000, and each entry carries the photo and a
// title that ends in our part number:
//
//   <loc>https://cartrends.in/products/shock-absorber-chevrolet-beat-…</loc>
//   <image:loc>https://cdn.shopify.com/…/chevrolet-beat-rear-shock-absorber-j95259950-….jpg</image:loc>
//   <image:title>SHOCK ABSORBER | CHEVROLET/BEAT | 1 | #J95259950</image:title>
//   <image:caption>CarTrends Chevrolet Beat rear shock absorber, spare part …</image:caption>
//
// The older products are photographed (sitemap 1: 998 of 1,001); the bulk
// imports are not (sitemaps 40 and 120: none). Only the photographed ones are
// kept — a product with no photo has nothing to recognise it by.
//
// Read-only and public: the same pages any shopper's browser fetches, one at
// a time with a pause between them, once a week.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const site = () => config.site || {};
const file = () => path.join(config.dataDir, 'site-catalog.json');
const photoDir = () => path.join(config.dataDir, 'site-photos');

// ---------------------------------------------------------------- parsing

const unxml = (s) =>
  String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
const tag = (block, name) => {
  const m = block.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
  return m ? unxml(m[1]) : '';
};

// "J95259950", "0603-BAB0015KT", "16510 M65L10" -> one comparable key.
function key(partNo) {
  return String(partNo || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

// "SHOCK ABSORBER | CHEVROLET/BEAT | 1 | #J95259950"
//   -> { partNo: 'J95259950', name: 'SHOCK ABSORBER', vehicle: 'CHEVROLET/BEAT' }
// The '#' segment is the part number; a bare count ("1") is the pack.
function readTitle(title) {
  const segs = String(title || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  let partNo = null;
  const rest = [];
  for (const s of segs) {
    const m = s.match(/^#\s*([A-Za-z0-9][A-Za-z0-9 ./-]{3,40})$/);
    if (m) partNo = m[1].replace(/\s+/g, '');
    else if (!/^\d{1,3}$/.test(s)) rest.push(s);
  }
  return { partNo, name: rest[0] || null, vehicle: rest.slice(1).join(' / ') || null };
}

// A product page's address ends in its part number more often than not:
// ".../filter-assembly-oil-chevrolet-enjoy-j9025229". Used only when the title
// has no '#'. Letters AND digits, six or more: "enjoy" or "2018" is not one.
function partFromHandle(loc) {
  const last = String(loc || '').split('/products/')[1] || '';
  const tok = last.split('?')[0].split('-').pop() || '';
  return /^(?=.*\d)(?=.*[a-z])[a-z0-9]{6,20}$/i.test(tok) ? tok.toUpperCase() : null;
}

// One sitemap file -> [{ partNo, name, vehicle, images[], caption, url }]
function parseSitemap(xml) {
  const out = [];
  for (const block of String(xml || '').split('<url>').slice(1)) {
    const url = tag(block, 'loc');
    const images = [];
    let title = '';
    let caption = '';
    for (const img of block.split('<image:image>').slice(1)) {
      const src = tag(img, 'image:loc');
      if (src && images.length < 3) images.push(src);
      if (!title) title = tag(img, 'image:title');
      if (!caption) caption = tag(img, 'image:caption');
    }
    const t = readTitle(title);
    out.push({
      partNo: t.partNo || partFromHandle(url),
      name: t.name,
      vehicle: t.vehicle,
      images,
      caption: caption.slice(0, 300) || null,
      url: url || null,
    });
  }
  return out;
}

// ---------------------------------------------------------------- the crawl

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getText(url, fetchImpl) {
  let last = null;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetchImpl(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'CartrendsAutoFlow/1.0 (+catalogue sync)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) {
      last = e;
      await sleep(2000);
    }
  }
  throw last;
}

let refreshing = null;

// ---- source 1: the public sitemaps ----
//
// A crawl that loses more than a fifth of its pages throws, and the copy we
// already have is kept rather than replaced with less.
async function fromSitemaps(fetchImpl, delayMs) {
  const base = site().baseUrl;
  const index = await getText(base + '/sitemap.xml', fetchImpl);
  const maps = [...index.matchAll(/<loc>([^<]*sitemap_products_[^<]*)<\/loc>/g)].map((m) => unxml(m[1]));
  if (!maps.length) throw new Error('the sitemap lists no product sitemaps');
  const items = [];
  const seen = new Set();
  let products = 0;
  let failed = 0;
  for (const u of maps) {
    let xml;
    try {
      xml = await getText(u, fetchImpl);
    } catch (e) {
      failed++;
      store.log('site', `catalogue: ${u.split('?')[0]} could not be read: ${String((e && e.message) || e).slice(0, 80)}`);
      continue;
    }
    for (const it of parseSitemap(xml)) {
      products++;
      if (!it.images.length || !it.partNo) continue;
      const k = key(it.partNo);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      items.push({ p: it.partNo, n: it.name, v: it.vehicle, i: it.images, c: it.caption, u: it.url });
    }
    if (delayMs) await sleep(delayMs);
  }
  if (failed > maps.length / 5) throw new Error(`${failed} of ${maps.length} sitemaps failed — the copy we have is kept`);
  return { source: 'sitemaps', pages: maps.length, failed, products, items };
}

// ---- source 2: the Shopify app (Admin API, scope read_products) ----
//
// One BULK operation, not 600 pages of 250: Shopify runs the query on its
// side and hands back a single JSONL file. In that file a product's variants
// and images are separate lines pointing at it with __parentId — a variant
// line has "sku", an image line has "url".
const BULK_QUERY = `{
  products {
    edges { node {
      id title handle
      variants { edges { node { sku } } }
      images { edges { node { url altText } } }
    } }
  }
}`;

// A fixed token, or the app's client ID and secret (a token is minted from
// them for the bulk read — integrations/shopify).
function shopifyReady() {
  return require('./shopify').ready();
}

async function adminGraphql(query, variables, fetchImpl, token) {
  const s = site();
  const r = await fetchImpl(`https://${s.shopifyStore}/admin/api/${s.shopifyApiVersion}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) {
    const hint = r.status === 401 || r.status === 403 ? ' — check SHOPIFY_ADMIN_TOKEN and that the app has the read_products scope' : '';
    throw new Error('Shopify Admin API HTTP ' + r.status + hint);
  }
  const j = await r.json();
  if (j.errors) throw new Error('Shopify Admin API: ' + JSON.stringify(j.errors).slice(0, 200));
  return j.data;
}

// The bulk file, ONE LINE AT A TIME. The real one is big (3 Oct: past
// 318,000 objects before it finished), so it is never held whole in memory —
// each line is folded into the products as it arrives. Shopify does not
// promise a child line comes after its parent, so a child that arrives first
// waits in `early` until its parent does.
function bulkAccumulator() {
  const products = new Map(); // id -> { title, handle, skus, images, alt }
  const early = new Map(); // parent id -> [child rows]
  const attach = (p, o) => {
    if (Object.prototype.hasOwnProperty.call(o, 'sku')) {
      if (o.sku) p.skus.push(String(o.sku).trim());
    } else if (o.url) {
      if (p.images.length < 3) p.images.push(o.url);
      if (!p.alt && o.altText) p.alt = String(o.altText).slice(0, 300);
    }
  };
  return {
    line(text) {
      if (!text || !text.trim()) return;
      let o;
      try {
        o = JSON.parse(text);
      } catch (_) {
        return; // a torn line is skipped, not fatal
      }
      if (!o.__parentId) {
        if (!o.id) return;
        const p = { title: o.title || '', handle: o.handle || '', skus: [], images: [], alt: null };
        products.set(o.id, p);
        for (const c of early.get(o.id) || []) attach(p, c);
        early.delete(o.id);
        return;
      }
      const p = products.get(o.__parentId);
      if (p) attach(p, o);
      else {
        // Only what attach() reads is kept for a child still waiting.
        const keep = Object.prototype.hasOwnProperty.call(o, 'sku') ? { sku: o.sku } : o.url ? { url: o.url, altText: o.altText } : null;
        if (!keep) return;
        if (!early.has(o.__parentId)) early.set(o.__parentId, []);
        early.get(o.__parentId).push(keep);
      }
    },
    finish() {
      const base = site().baseUrl;
      const items = [];
      const seen = new Set();
      for (const p of products.values()) {
        if (!p.images.length) continue;
        const t = readTitle(p.title);
        // Every SKU on it, and the "#PART" in its title: one photo, every
        // number it is sold under.
        for (const pn of [...new Set([...p.skus, t.partNo].filter(Boolean))]) {
          const k = key(pn);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          items.push({ p: pn, n: t.name || p.title || null, v: t.vehicle, i: p.images, c: p.alt, u: p.handle ? base + '/products/' + p.handle : null });
        }
      }
      return { products: products.size, items };
    },
  };
}

// A whole bulk file at once (tests, and small stores).
function readBulk(jsonl) {
  const acc = bulkAccumulator();
  for (const line of String(jsonl || '').split('\n')) acc.line(line);
  return acc.finish();
}

// The download, streamed line by line where the response can stream.
async function readBulkResponse(r) {
  const acc = bulkAccumulator();
  if (r.body && typeof r.body.getReader === 'function') {
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        acc.line(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    }
    acc.line(buf + dec.decode());
  } else {
    for (const line of String(await r.text()).split('\n')) acc.line(line);
  }
  return acc.finish();
}

// Shopify allows one bulk query per app at a time. A restart in the middle of
// one (a deploy, 3 Oct) used to ask for a second and be refused, leaving the
// catalogue empty until the next day: the one already running is taken over.
async function startOrAdoptBulk(fetchImpl, token) {
  const started = await adminGraphql(
    'mutation($q: String!) { bulkOperationRunQuery(query: $q) { bulkOperation { id status } userErrors { field message } } }',
    { q: BULK_QUERY },
    fetchImpl,
    token,
  );
  const run = started && started.bulkOperationRunQuery;
  const errors = ((run && run.userErrors) || []).map((e) => e.message).join('; ');
  if (run && run.bulkOperation && !errors) return run.bulkOperation.id;
  if (/already in progress/i.test(errors)) {
    const cur = await adminGraphql('{ currentBulkOperation { id status } }', {}, fetchImpl, token);
    const op = cur && cur.currentBulkOperation;
    if (op && op.id && ['CREATED', 'RUNNING'].includes(op.status)) {
      store.log('site', `a Shopify bulk read was already running (${op.id}) — waiting for that one`);
      return op.id;
    }
  }
  throw new Error('Shopify refused the bulk query: ' + (errors || 'no reason given'));
}

async function fromShopify(fetchImpl, { pollMs = 15000, maxWaitMs = 3 * 60 * 60 * 1000 } = {}) {
  // One token for the whole bulk read: it lives 24 hours, the read far less.
  const token = await require('./shopify').mintToken(fetchImpl);
  const id = await startOrAdoptBulk(fetchImpl, token);
  const t0 = Date.now();
  let op = null;
  for (;;) {
    await sleep(pollMs);
    const d = await adminGraphql('query($id: ID!) { node(id: $id) { ... on BulkOperation { id status errorCode objectCount url } } }', { id }, fetchImpl, token);
    op = d && d.node;
    if (!op) throw new Error('the Shopify bulk operation could not be found');
    if (op.status === 'COMPLETED') break;
    if (['FAILED', 'CANCELED', 'EXPIRED'].includes(op.status)) throw new Error(`the Shopify bulk operation ${op.status}${op.errorCode ? ' (' + op.errorCode + ')' : ''}`);
    if (Date.now() - t0 > maxWaitMs) throw new Error('the Shopify bulk operation was still running after ' + Math.round(maxWaitMs / 60000) + ' minutes');
  }
  if (!op.url) return { source: 'shopify', pages: 1, failed: 0, products: 0, items: [] }; // an empty store gives no file
  const r = await fetchImpl(op.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!r.ok) throw new Error('the Shopify bulk file could not be downloaded: HTTP ' + r.status);
  const got = await readBulkResponse(r);
  store.log('site', `Shopify bulk file read: ${op.objectCount || '?'} objects, ${got.products} products, ${got.items.length} part numbers with a photo`);
  return { source: 'shopify', pages: 1, failed: 0, ...got };
}

// Read the catalogue (the Shopify app when it is configured, else the public
// sitemaps), keep the photographed products, write them to disk.
// -> { source, pages, failed, products, photographed }
function refresh({ fetchImpl = fetch, delayMs = 300, pollMs } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const started = Date.now();
    const got = shopifyReady() ? await fromShopify(fetchImpl, pollMs != null ? { pollMs } : {}) : await fromSitemaps(fetchImpl, delayMs);
    if (!got.items.length) throw new Error('no photographed products found — the copy we have is kept');
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const body = JSON.stringify({ at: new Date().toISOString(), source: got.source, pages: got.pages, failed: got.failed, products: got.products, items: got.items });
    fs.writeFileSync(file() + '.tmp', body);
    fs.renameSync(file() + '.tmp', file());
    loaded = null;
    const res = { source: got.source, pages: got.pages, failed: got.failed, products: got.products, photographed: got.items.length };
    store.log('site', `catalogue refreshed from ${got.source === 'shopify' ? 'the Shopify app' : site().baseUrl + ' sitemaps'} in ${Math.round((Date.now() - started) / 1000)}s: ${got.products} products, ${got.items.length} part numbers with a photo${got.failed ? `, ${got.failed} sitemap(s) unread` : ''}`);
    return res;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// At boot and once a day after: refresh when the copy is missing or older
// than SITE_CATALOG_REFRESH_HOURS. In the background — nothing waits on it.
function ensureFresh() {
  if (!site().enabled) return;
  const check = () => {
    let age = Infinity;
    try {
      age = Date.now() - fs.statSync(file()).mtimeMs;
    } catch (_) {
      /* no copy yet */
    }
    if (age > (site().refreshHours || 168) * 3600 * 1000) {
      refresh().catch((e) => store.log('site', 'catalogue refresh failed: ' + String((e && e.message) || e).slice(0, 140)));
    }
  };
  check();
  const timer = setInterval(check, 24 * 3600 * 1000);
  if (timer.unref) timer.unref();
}

// ---------------------------------------------------------------- lookups

let loaded = null; // { items, byKey: Map, index: Map token -> Set(item idx) }

// Words that say nothing about WHICH part: the brand on every listing, the
// filler in every caption.
const STOP = new Set(['cartrends', 'spare', 'part', 'parts', 'for', 'and', 'the', 'with', 'of', 'image', 'shows', 'vehicle', 'car', 'cars', 'system', 'component', 'genuine', 'default', 'title', 'all', 'models', 'model', 'set', 'assy', 'assembly', 'a', 'an', 'in', 'to']);
// The words a mechanic says for the words a catalogue prints.
const SAME = {
  shocker: ['shock', 'absorber'],
  shockers: ['shock', 'absorber'],
  absorber: ['shock', 'absorber'],
  lh: ['left'],
  rh: ['right'],
  lhs: ['left'],
  rhs: ['right'],
  headlight: ['head', 'lamp'],
  headlamp: ['head', 'lamp'],
  taillight: ['tail', 'lamp'],
  taillamp: ['tail', 'lamp'],
  foglight: ['fog', 'lamp'],
  foglamp: ['fog', 'lamp'],
  light: ['lamp'],
  mirror: ['mirror'],
  bonnet: ['hood', 'bonnet'],
  dikki: ['boot', 'trunk', 'tailgate'],
  wiper: ['wiper', 'blade'],
  silencer: ['muffler', 'silencer'],
  bush: ['bush', 'bushing'],
};
function tokens(text) {
  const out = [];
  for (const w of String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')) {
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w);
    for (const s of SAME[w] || []) out.push(s);
  }
  return [...new Set(out)];
}

function load() {
  if (loaded) return loaded;
  let items = [];
  let at = null;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    items = Array.isArray(j.items) ? j.items : [];
    at = j.at || null;
  } catch (_) {
    /* no copy yet: every lookup answers nothing */
  }
  return use(items, at);
}
// Tests hand in a catalogue directly.
function use(items, at = null) {
  const byKey = new Map();
  const index = new Map();
  items.forEach((it, i) => {
    byKey.set(key(it.p), it);
    for (const w of tokens([it.n, it.v, it.c].join(' '))) {
      if (!index.has(w)) index.set(w, new Set());
      index.get(w).add(i);
    }
  });
  loaded = { items, byKey, index, at };
  return loaded;
}

const view = (it) => (it ? { partNo: it.p, name: it.n || null, vehicle: it.v || null, image: (it.i || [])[0] || null, images: it.i || [], caption: it.c || null, url: it.u || null } : null);

function byPart(partNo) {
  return view(load().byKey.get(key(partNo)));
}
function stats() {
  const c = load();
  return { photographed: c.items.length, at: c.at };
}

// Products whose photo listing matches what a part IS and what it FITS.
// { words: 'rear shock absorber', vehicle: 'beat' } -> best first. A vehicle
// that is named and matched counts for much more than a word of the name:
// a Beat shocker is not a Swift shocker, however alike the photos look.
function search({ words, vehicle, limit = 6 } = {}) {
  const c = load();
  const want = tokens(words);
  const car = tokens(vehicle);
  if (!want.length && !car.length) return [];
  const score = new Map();
  const add = (w, pts, field) => {
    for (const i of c.index.get(w) || []) {
      const it = c.items[i];
      const hay = String(field(it) || '').toLowerCase();
      score.set(i, (score.get(i) || 0) + (hay.includes(w) ? pts : pts / 3));
    }
  };
  for (const w of want) add(w, 3, (it) => it.n);
  for (const w of car) add(w, 5, (it) => [it.v, it.n, it.c].join(' '));
  let rows = [...score.entries()].map(([i, s]) => ({ i, s }));
  // A vehicle was named and some listings fit it: only those.
  if (car.length) {
    const fits = rows.filter(({ i }) => car.some((w) => [c.items[i].v, c.items[i].n, c.items[i].c].join(' ').toLowerCase().includes(w)));
    if (fits.length) rows = fits;
  }
  // ...and they must also be the KIND of part asked about, when one was said.
  if (want.length) rows = rows.filter(({ i }) => want.some((w) => [c.items[i].n, c.items[i].c].join(' ').toLowerCase().includes(w)));
  return rows
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ i }) => view(c.items[i]));
}

// ---------------------------------------------------------------- the photo

// The website photo of a part, small enough to send or compare (Shopify's CDN
// resizes on request), cached on disk. -> { buffer, mime } or null.
async function photo(partNo, { fetchImpl = fetch, width = 512 } = {}) {
  const p = byPart(partNo);
  if (!p || !p.image) return null;
  const k = key(p.partNo);
  const cached = path.join(photoDir(), k + '.jpg');
  try {
    const buffer = fs.readFileSync(cached);
    if (buffer.length) return { buffer, mime: 'image/jpeg' };
  } catch (_) {
    /* not fetched yet */
  }
  try {
    const src = p.image + (p.image.includes('?') ? '&' : '?') + 'width=' + width;
    const r = await fetchImpl(src, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const mime = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (!/^image\//.test(mime)) throw new Error('not an image: ' + mime);
    const buffer = Buffer.from(await r.arrayBuffer());
    // WhatsApp and the model both take jpeg/png/webp; anything else is sent
    // as it came, and not cached under a .jpg name it does not have.
    if (mime === 'image/jpeg') {
      fs.mkdirSync(photoDir(), { recursive: true });
      fs.writeFileSync(cached, buffer);
    }
    return { buffer, mime };
  } catch (e) {
    store.log('site', `photo of ${p.partNo} could not be fetched: ${String((e && e.message) || e).slice(0, 80)}`);
    return null;
  }
}

// EVERY website photo of a part (founder, 3 Oct: "all images of that part"):
// the first from the disk cache like photo(), the rest fetched as they are.
// -> [{ buffer, mime }]
async function photos(partNo, { fetchImpl = fetch, width = 512 } = {}) {
  const p = byPart(partNo);
  if (!p || !p.images.length) return [];
  const first = await photo(partNo, { fetchImpl, width });
  const rest = await Promise.all(
    p.images.slice(1).map(async (src) => {
      try {
        const r = await fetchImpl(src + (src.includes('?') ? '&' : '?') + 'width=' + width, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) return null;
        const mime = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0];
        return /^image\//.test(mime) ? { buffer: Buffer.from(await r.arrayBuffer()), mime } : null;
      } catch (_) {
        return null;
      }
    }),
  );
  return [first, ...rest].filter(Boolean);
}

module.exports = { refresh, ensureFresh, byPart, search, photo, photos, stats, key, parseSitemap, readTitle, readBulk, tokens, shopifyReady, BULK_QUERY, _use: use, _file: file };
