'use strict';
// OUR SHOPIFY STORE — the product photo of a part, looked up live.
//
// Founder, 3 Oct: "when we are displaying the product by the bot it should
// search the shopify for the image of that product (create a tool
// shopify_image) ... you have to create a token (it will expire in 24 hour)
// generate new token for each call".
//
// The store is musclerag.myshopify.com (cartrends.in). The app signs in with
// Shopify's client-credentials grant: its client ID and secret buy an Admin
// API access token that lives 24 hours. As asked, a NEW token is minted for
// every lookup — nothing is cached between calls, so a revoked or rotated
// app secret takes effect on the very next photo.
//
// Read-only: the app needs the read_products scope and nothing else.
const config = require('../config');
const store = require('../store');

const site = () => config.site || {};

function ready() {
  const s = site();
  return Boolean(s.shopifyStore && ((s.shopifyClientId && s.shopifyClientSecret) || s.shopifyToken));
}

// "J95259950", "0603-BAB0015KT" -> one comparable key.
const key = (v) =>
  String(v || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

// A fresh Admin API token. A fixed SHOPIFY_ADMIN_TOKEN, where one is set
// instead of a client ID and secret, is used as it is.
async function mintToken(fetchImpl = fetch) {
  const s = site();
  if (s.shopifyClientId && s.shopifyClientSecret) {
    const r = await fetchImpl(`https://${s.shopifyStore}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: s.shopifyClientId, client_secret: s.shopifyClientSecret }).toString(),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      const why = r.status === 400 || r.status === 401 ? ' — check SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET and that the app is installed on the store' : '';
      throw new Error('Shopify token request HTTP ' + r.status + why);
    }
    const j = await r.json();
    if (!j || !j.access_token) throw new Error('Shopify gave no access token');
    return j.access_token;
  }
  if (s.shopifyToken) return s.shopifyToken;
  throw new Error('Shopify is not configured');
}

async function graphql(token, query, variables, fetchImpl = fetch) {
  const s = site();
  const r = await fetchImpl(`https://${s.shopifyStore}/admin/api/${s.shopifyApiVersion || '2025-07'}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) {
    const why = r.status === 401 || r.status === 403 ? ' — the app needs the read_products scope' : '';
    throw new Error('Shopify Admin API HTTP ' + r.status + why);
  }
  const j = await r.json();
  if (j.errors) throw new Error('Shopify Admin API: ' + JSON.stringify(j.errors).slice(0, 200));
  return j.data;
}

// EVERY photo of a product (founder, 3 Oct: "it should give all image in the
// shopify image tool"): the featured one first, then the rest of its images,
// in the order the store shows them. Videos and 3D models are not photos.
// "All images of that part" (founder, 3 Oct) — fifty is every photo any of
// our listings has; it is only a guard against a listing gone wrong.
const MAX_PER_PART = 50;
const PRODUCT_FIELDS = `title handle
  featuredMedia { preview { image { url altText } } }
  media(first: ${MAX_PER_PART}) { nodes { ... on MediaImage { image { url altText } } } }`;

const BY_SKU = `query($q: String!) {
  productVariants(first: 10, query: $q) { nodes { sku product { ${PRODUCT_FIELDS} } } }
}`;
// Our listing titles end in "#PARTNO": the fallback when no variant carries
// the part number as its SKU.
const BY_TEXT = `query($q: String!) {
  products(first: 10, query: $q) { nodes { ${PRODUCT_FIELDS} variants(first: 5) { nodes { sku } } } }
}`;

// -> [{ url, alt }], featured first, each once, at most MAX_PER_PART.
function imagesOf(product) {
  if (!product) return [];
  const out = [];
  const add = (img) => {
    if (img && img.url && !out.some((o) => o.url.split('?')[0] === img.url.split('?')[0])) out.push({ url: img.url, alt: img.altText || null });
  };
  add(product.featuredMedia && product.featuredMedia.preview && product.featuredMedia.preview.image);
  for (const n of (product.media && product.media.nodes) || []) add(n && n.image);
  return out.slice(0, MAX_PER_PART);
}
const imageOf = (product) => imagesOf(product)[0] || null;

// Shopify search is loose ("sku:J95259950" also finds J95259950A): only a
// product whose SKU — or the "#PART" in its title — is this part counts.
async function findProduct(token, partNo, fetchImpl) {
  const want = key(partNo);
  const bySku = await graphql(token, BY_SKU, { q: 'sku:' + String(partNo).trim() }, fetchImpl);
  for (const v of (bySku && bySku.productVariants && bySku.productVariants.nodes) || []) {
    if (key(v.sku) === want && imageOf(v.product)) return v.product;
  }
  const byText = await graphql(token, BY_TEXT, { q: String(partNo).trim() }, fetchImpl);
  for (const p of (byText && byText.products && byText.products.nodes) || []) {
    const skus = ((p.variants && p.variants.nodes) || []).map((v) => key(v.sku));
    const inTitle = (String(p.title || '').match(/#\s*([A-Za-z0-9 ./-]{4,40})\s*$/) || [])[1];
    if ((skus.includes(want) || key(inTitle) === want) && imageOf(p)) return p;
  }
  return null;
}

// Every photo of each part number, from the store, with ONE token minted for
// this call. -> [{ partNo, found, title, photos: [{ buffer, mime, url, alt }], why }]
async function images(partNumbers, { fetchImpl = fetch, width = 640 } = {}) {
  const list = [...new Set((partNumbers || []).map((p) => String(p || '').trim()).filter(Boolean))].slice(0, 3);
  if (!list.length) return [];
  if (!ready()) return list.map((partNo) => ({ partNo, found: false, why: 'Shopify is not configured' }));
  const token = await mintToken(fetchImpl);
  const out = [];
  for (const partNo of list) {
    try {
      const product = await findProduct(token, partNo, fetchImpl);
      const wanted = imagesOf(product);
      if (!wanted.length) {
        out.push({ partNo, found: false, why: 'no photo of this part on our store' });
        continue;
      }
      // All of them at once; one that will not download is left out, not fatal.
      const got = await Promise.all(
        wanted.map(async (img) => {
          try {
            const r = await fetchImpl(img.url + (img.url.includes('?') ? '&' : '?') + 'width=' + width, { signal: AbortSignal.timeout(20000) });
            if (!r.ok) return null;
            const mime = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0];
            if (!/^image\//.test(mime)) return null;
            return { buffer: Buffer.from(await r.arrayBuffer()), mime, url: img.url, alt: img.alt };
          } catch (_) {
            return null;
          }
        }),
      );
      const photos = got.filter(Boolean);
      if (!photos.length) {
        out.push({ partNo, found: false, why: 'its photos could not be downloaded' });
        continue;
      }
      out.push({ partNo, found: true, title: product.title || null, photos });
    } catch (e) {
      out.push({ partNo, found: false, why: String((e && e.message) || e).slice(0, 120) });
    }
  }
  store.log('shopify', `image lookup (fresh token) for ${list.join(', ')}: ${out.filter((o) => o.found).map((o) => o.partNo + ' x' + o.photos.length).join(', ') || 'none found'}`);
  return out;
}

module.exports = { ready, mintToken, images, key, MAX_PER_PART, _imageOf: imageOf, _imagesOf: imagesOf };
