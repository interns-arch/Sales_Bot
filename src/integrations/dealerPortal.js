'use strict';
// Dealer Portal client — the ONLY source of stock and the ONLY place a sales
// order is punched. This process holds no stock of its own.
//
//   login    POST /auth/login                       -> access_token   [VERIFIED]
//   analyze  POST /api/v1/PUSH_ORDER/analyze        -> availability   [VERIFIED]
//   confirm  POST /api/v1/purchase-orders/confirm   -> order punched  [VERIFIED]
//
// Paths and request shapes were read off the live OpenAPI spec at
// vagmine.vagminetech.com/openapi.json (1 Sep 2026). The analyze RESPONSE
// body is declared free-form in that spec, so readAnalyzeResponse below stays
// tolerant AND keeps the raw row (`_raw`) to echo back on confirm.
//
// STILL BLOCKED: analyze returns 400 "Token user is not linked to any dealer"
// for the current credentials. A dealer-linked account is required — this is
// an account issue, not a code issue.
//
// ---------------------------------------------------------------------------
// !! THE ONE PLACE TO EDIT IF THE WIRE FORMAT TURNS OUT DIFFERENT
//
// Only `buildAnalyzeRequest` / `readAnalyzeResponse` / `buildConfirmRequest` /
// `readConfirmResponse` below know the wire format. Everything else in the
// codebase talks through the normalised shapes:
//
//   analyze(lines) -> [{ item, partNo, qty, available, vendors:[{name, qty,
//                        price, mrp, tatDays}], mrp, price, source, eta }]
//   confirm(order) -> { soNumber }
//
// The endpoint PATHS are already env-configurable (see config.dealerPortal),
// so a path change needs no code edit at all.
// ---------------------------------------------------------------------------
//
// With no DEALER_PORTAL_BASE_URL set the module runs in MOCK mode: analyze
// answers from data/mock-stock.json (if present) and confirm issues local
// SO- numbers, so the whole sales flow still runs end-to-end offline.
const config = require('../config');
const store = require('../store');

const dp = config.dealerPortal;

// ---- Token lifecycle constants ----
// The portal's access_token expires; these control proactive refresh so no
// customer request ever hits an expired token.
const TOKEN_LIFETIME_MS = dp.tokenLifetimeMs || 8 * 60 * 60 * 1000; // default 8h
const REFRESH_BEFORE_MS = dp.refreshBeforeMs || 5 * 60 * 1000;       // default 5 min

// ---- Response cache: survive token refreshes without data loss ----
// Keyed by method + path + body; entries expire after CACHE_TTL_MS.
const responseCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min — well beyond the refresh window

function cacheKey(method, urlPath, body) {
  return `${method}:${urlPath}:${body ? JSON.stringify(body) : ''}`;
}
function cacheGet(key) {
  const entry = responseCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > CACHE_TTL_MS) { responseCache.delete(key); return undefined; }
  return entry.data;
}
function cacheSet(key, data) {
  responseCache.set(key, { data, at: Date.now() });
}
// Periodic cleanup so the Map does not grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of responseCache) {
    if (now - v.at > CACHE_TTL_MS) responseCache.delete(k);
  }
}, CACHE_TTL_MS).unref();

// A customer name the portal HAS comes back in ~0.4 s; one it does not have
// takes ~40 s to 404 (measured 13 Sep). Four seconds is ten times the real
// answer and a tenth of the wait for "not found".
const ACCOUNT_SEARCH_MS = parseInt(process.env.DEALER_PORTAL_ACCOUNT_SEARCH_MS || '4000', 10);

function enabled() {
  return Boolean(dp.baseUrl && (dp.token || (dp.username && dp.password)));
}
const isMock = () => !enabled();
const mockEta = new Map(); // partNo -> eta-mapping rows (tests)
const mockAdvance = []; // advance-order bodies sent in mock mode (tests)

// ---------------------------------------------------------------- transport

// TWO IDENTITIES, on purpose.
//
//   'sales' — the dealer-role account the bot runs as all day. It can read
//             stock and punch orders, and that is ALL it can do.
//   'admin' — an admin-role account used only by the data-entry script, which
//             creates customers, vendors and parts.
//
// They are separate because the sales bot handles messages from outside the
// company around the clock; it has no business holding the right to create
// users or move product prices. No single portal role covers both anyway:
// `admin` has product.create/user.create but no order:create, and `dealer` has
// order:create but only product.view.own. Verified from two real logins.
//
// Each identity keeps its OWN token: the portal allows one session per user,
// so sharing a cache between them would have each login silently evict the
// other.
const sessions = {
  sales: {
    token: null,
    refresh: null,      // the rotating refresh token, so the password is sent once
    expiresAt: 0,       // Date.now() at which token becomes invalid
    refreshTimer: null, // setTimeout handle for proactive refresh
    renewing: null,     // in-flight renewal, so two callers never race
    creds: () => ({ user: dp.username, pass: dp.password, fixed: dp.token }),
  },
  admin: {
    token: null,
    refresh: null,
    expiresAt: 0,
    refreshTimer: null,
    renewing: null,
    // Falls back to the sales credentials so a deployment with only one
    // account still works — it will simply fail on create with a permission
    // error, which is far clearer than silently doing nothing.
    creds: () => ({ user: dp.adminUsername || dp.username, pass: dp.adminPassword || dp.password, fixed: dp.adminToken }),
  },
  // Approves the discount rules the admin login wrote: the portal will not
  // let one user approve its own rule (config.dealerPortal.approverUsername).
  approver: {
    token: null,
    refresh: null,
    expiresAt: 0,
    refreshTimer: null,
    renewing: null,
    creds: () =>
      dp.approverUsername || dp.approverToken
        ? { user: dp.approverUsername, pass: dp.approverPassword, fixed: dp.approverToken }
        : sessions.admin.creds(),
  },
};
const hasApprover = () => Boolean(dp.approverUsername || dp.approverToken);

// ---- AND ONE IDENTITY PER AGENT WHO HAS HIS OWN PORTAL LOGIN ----
//
// Founder, 30 Sep: "when agent ronak punch order then access his account and
// punch order only for order request come from his number". Until now every
// order went in on the bot's one sales account, with the agent named only in
// `actor_user_id`. An agent listed in DEALER_PORTAL_STAFF_LOGINS gets a
// session of his own here, built the first time he punches, and his order is
// created by his own user on the portal.
//
// A session per agent, never one shared: the portal allows one session per
// user, so two agents on one cache would evict each other's token.
const staffSessions = new Map(); // 'staff:ronak_sales' -> session

// The login configured for the mobile a message came from, or null.
function staffLoginFor(phone) {
  const p = String(phone == null ? '' : phone).replace(/\D/g, '').slice(-10);
  if (p.length !== 10) return null;
  return (dp.staffLogins || {})[p] || null;
}

// THE AGENT'S PORTAL LOGIN, for a new account's sales representative (founder,
// 12 Oct: "add all agents login on server"). In order:
//   1. the login the bot holds for the number he wrote from
//      (DEALER_PORTAL_STAFF_LOGINS) — exact;
//   2. his name against the portal's own list of valid sales agents
//      (GET /users/customer/sales-agent-options, 63 logins on 12 Oct): the
//      login that is his name exactly ("Shubham Kumar" -> shubham_kumar),
//      else the ONE login holding every word of it ("NK Jain" -> nk_jain,
//      "Nirmal" -> nirmal_sales, "Alam" -> ALAM123); two such, no guess;
//   3. null — the field is left off rather than refused.
// The list is read once per 6 hours (it answers slowly, ~60 s).
let repOptions = { at: 0, list: null, loading: null };
async function salesAgentOptions() {
  if (repOptions.list && Date.now() - repOptions.at < 6 * 60 * 60 * 1000) return repOptions.list;
  if (repOptions.loading) return repOptions.loading;
  repOptions.loading = (async () => {
    try {
      const d = await api('GET', '/users/customer/sales-agent-options', null, true, 'admin', 120000);
      const list = (Array.isArray(d) ? d : (d && (d.items || d.data || d.options)) || []).map((x) => String(typeof x === 'object' && x ? x.username || x.login || '' : x || '').trim()).filter(Boolean);
      repOptions = { at: Date.now(), list, loading: null };
      return list;
    } catch (e) {
      store.log('portal', 'sales-agent options not read: ' + String((e && e.message) || e).slice(0, 100));
      repOptions.loading = null;
      return repOptions.list || [];
    }
  })();
  return repOptions.loading;
}
const repWords = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/).filter(Boolean);
function matchRepLogin(name, options) {
  const want = repWords(name).filter((w) => !/^(sir|ji|mr)$/.test(w));
  if (!want.length) return null;
  const exact = options.filter((u) => repWords(u).join(' ') === want.join(' '));
  if (exact.length === 1) return exact[0];
  const all = options.filter((u) => {
    const have = new Set(repWords(u));
    return want.every((w) => have.has(w));
  });
  return all.length === 1 ? all[0] : null;
}
async function salesRepLogin(phone, name) {
  if (!phone && !name) return null;
  const own = staffLoginFor(phone);
  if (own && own.username) return own.username;
  if (!name || isMock()) return null;
  const hit = matchRepLogin(name, await salesAgentOptions());
  store.log('portal', `sales representative for "${name}": ${hit || 'no single portal login matches — left off'}`);
  return hit;
}

// The identity an order from this number is punched on: that agent's own
// login when he has one, else 'sales' — the shared account, as before.
function punchAs(phone) {
  const login = staffLoginFor(phone);
  if (!login) return 'sales';
  const as = 'staff:' + login.username;
  if (!staffSessions.has(as)) {
    staffSessions.set(as, {
      token: null,
      refresh: null,
      expiresAt: 0,
      refreshTimer: null,
      renewing: null,
      // No fixed token for an agent: his password is what we were given.
      creds: () => ({ user: login.username, pass: login.password, fixed: '' }),
    });
  }
  return as;
}

// An agent's login changed or removed on the dashboard (core/salesAgents):
// his cached session holds the old password, so it goes.
function forgetStaffLogin(username) {
  const s = staffSessions.get('staff:' + username);
  if (s && s.refreshTimer) clearTimeout(s.refreshTimer);
  staffSessions.delete('staff:' + username);
}

// Every function below reads its session through this, so an agent identity
// works everywhere the three fixed ones do.
const sessionFor = (as) => sessions[as] || staffSessions.get(as) || sessions.sales;

// Login and refresh answer in the same shape, and the portal sends it both at
// the top level and nested under `data`. `expires_at` is authoritative when
// present; `expires_in` (seconds) is the fallback.
function readAuth(data) {
  const d = (data && data.data) || {};
  const token = d.access_token || d.token || data.access_token || data.token || null;
  const refresh = d.refresh_token || data.refresh_token || null;
  const at = d.expires_at || data.expires_at || null;
  const inSec = Number(d.expires_in || data.expires_in) || 0;
  let expiresAt = at ? Date.parse(at) : 0;
  if (!Number.isFinite(expiresAt) || !expiresAt) expiresAt = inSec ? Date.now() + inSec * 1000 : 0;
  return { token, refresh, expiresAt };
}

async function login(as = 'sales') {
  const s = sessionFor(as);
  const { user, pass, fixed } = s.creds();
  // A permanent / refresh token skips the interactive login entirely.
  if (fixed) {
    s.token = fixed;
    s.expiresAt = Infinity; // permanent tokens do not expire
    return s.token;
  }
  require('../wa/pyTrace').noteMemory('portal.login', as, credSource(user, pass));
  const res = await require('../wa/pyTrace').withStep('login', () => fetch(dp.baseUrl + dp.loginPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cfHeaders() },
    // NO device_id ON PURPOSE. Sending one makes the portal reject the
    // login with 409 SESSION_ALREADY_ACTIVE whenever that user is signed in
    // anywhere else. Omitting it logs in cleanly and does not disturb them.
    body: JSON.stringify({ username: user, password: pass }),
    signal: AbortSignal.timeout(dp.timeoutMs),
  }));
  if (!res.ok) throw new Error(`Dealer Portal login failed (${as}): HTTP ` + res.status);
  const auth = readAuth(await res.json());
  s.token = auth.token;
  if (!s.token) throw new Error('Dealer Portal login returned no access_token');
  // Kept so every later renewal can use this instead of the password.
  s.refresh = auth.refresh;

  // ---- Token lifetime tracking ----
  // The portal's own expires_at / expires_in, else the configured default.
  s.expiresAt = auth.expiresAt || Date.now() + TOKEN_LIFETIME_MS;
  const lifetimeMs = Math.max(0, s.expiresAt - Date.now());

  // Schedule proactive refresh BEFORE the token dies.
  scheduleRefresh(as, lifetimeMs);

  const expiresInMin = Math.round(lifetimeMs / 60000);
  store.log('portal', `Dealer Portal login OK as ${user} (${as}), token valid ${expiresInMin} min, refresh in ${expiresInMin - Math.round(REFRESH_BEFORE_MS / 60000)} min`);
  return s.token;
}

// Schedule a proactive token refresh REFRESH_BEFORE_MS before expiry.
function scheduleRefresh(as, lifetimeMs) {
  const s = sessionFor(as);
  if (s.refreshTimer) clearTimeout(s.refreshTimer);
  const delay = Math.max(0, lifetimeMs - REFRESH_BEFORE_MS);
  s.refreshTimer = setTimeout(() => require('../wa/pyTrace').withStep('timer', () => refreshSession(as)), delay);
  // Don't keep the process alive just for a token timer.
  if (s.refreshTimer.unref) s.refreshTimer.unref();
}

// Trade the refresh token for a new access token — WITHOUT the password.
//
// Two things the live portal taught us on 21 Sep, both of which this depends
// on getting right:
//   * NO Authorization header. Sending one answers 401; the refresh token in
//     the body is the whole credential.
//   * The refresh token ROTATES. The reply carries a NEW one and the old one
//     dies the moment it is used — replaying it answers 401
//     AUTH_TOKEN_INVALID. So the new one must be stored, or it is the NEXT
//     renewal that fails, hours later and for no visible reason.
//
// Returns true when the session now holds a good token. Never throws: a
// refresh that cannot be done falls back to a full login, which is exactly
// what this code did before refreshing existed.
async function renewWithRefreshToken(as) {
  const s = sessionFor(as);
  if (!s.refresh) return false;
  try {
    const res = await require('../wa/pyTrace').withStep('refresh', () => fetch(dp.baseUrl + dp.refreshPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cfHeaders() },
      body: JSON.stringify({ refresh_token: s.refresh }),
      signal: AbortSignal.timeout(dp.timeoutMs),
    }));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const auth = readAuth(await res.json());
    if (!auth.token) throw new Error('no access_token in the refresh reply');
    s.token = auth.token;
    if (auth.refresh) s.refresh = auth.refresh;
    s.expiresAt = auth.expiresAt || Date.now() + TOKEN_LIFETIME_MS;
    scheduleRefresh(as, Math.max(0, s.expiresAt - Date.now()));
    store.log('portal', `token refreshed (${as}) without a login, good for another ${Math.round((s.expiresAt - Date.now()) / 60000)} min`);
    return true;
  } catch (e) {
    // A spent or rejected refresh token is worse than none: keeping it would
    // have every later renewal try the same dead credential.
    s.refresh = null;
    store.log('portal', `token refresh failed (${as}): ${String((e && e.message) || e).slice(0, 120)} — falling back to login`);
    return false;
  }
}

// Proactive refresh: renew before the current token expires so no API call
// ever sees an expired one. The refresh token is tried first; only if that
// fails does the password come out.
async function refreshSession(as) {
  const s = sessionFor(as);
  const { fixed } = s.creds();
  if (fixed) return; // permanent tokens don't refresh
  try {
    store.log('portal', `proactive token refresh for ${as} — expires in ${Math.round(Math.max(0, s.expiresAt - Date.now()) / 1000)}s`);
    if (await renewWithRefreshToken(as)) return;
    s.token = null; // force login() to fetch a fresh token
    await login(as);
  } catch (e) {
    // Refresh failure is not fatal: the safety-net in api() will re-try on
    // the next actual request. Log it so the ops team sees it.
    store.log('portal', `proactive token refresh FAILED for ${as}: ${String(e.message || e).slice(0, 150)}`);
  }
}

// Everything that needs a token comes through here.
//
// Single-flight per identity: two customer messages arriving together used to
// mean two logins, and the portal allows one session per user — so they could
// evict each other. With a rotating refresh token it is worse still: the
// second renewal would be spending one the first had already used.
function ensureToken(as) {
  const s = sessionFor(as);
  const { user, fixed } = s.creds();
  // The session as it stands, for the Python port (wa/pyTrace; no values).
  const trace = require('../wa/pyTrace');
  trace.noteMemory('portal.session', as, { ...sessionShape(s), fixed: Boolean(fixed), user: Boolean(user), renewing: Boolean(s.renewing) });
  if (fixed) {
    s.token = fixed;
    s.expiresAt = Infinity;
    return Promise.resolve(s.token);
  }
  const usable = s.token && s.expiresAt && Date.now() < s.expiresAt - REFRESH_BEFORE_MS;
  if (usable) return Promise.resolve(s.token);
  if (!s.renewing) {
    s.renewing = (async () => {
      if (s.token && s.refresh && (await renewWithRefreshToken(as))) return s.token;
      s.token = null;
      return login(as);
    })().finally(() => {
      s.renewing = null;
      // What the renewal left, for Python to compare with its own (feature 4 review #1).
      trace.noteMemory('portal.session.after', as, sessionShape(s));
    });
    return s.renewing;
  }
  // Another caller's renewal: how it ended is what this one gets (review #8).
  return s.renewing.then(
    (v) => {
      trace.noteMemory('portal.session.waited', as, { ok: true });
      return v;
    },
    (e) => {
      trace.noteMemory('portal.session.waited', as, { ok: false, message: String((e && e.message) || e) });
      throw e;
    }
  );
}

// A session for the recording: whether it holds a token and a refresh token, until
// when, and the clock it was read at - never the values.
function sessionShape(s) {
  const e = s.expiresAt;
  return { token: Boolean(s.token), refresh: Boolean(s.refresh), expiresAt: Number.isFinite(e) ? e : e === Infinity ? 'Infinity' : null, now: Date.now() };
}

// Which settings a login's name and password come from (review #2): Python checks
// it logs in as the same identity. Names of settings, never their values.
function credSource(user, pass) {
  const from = (v, keys) => keys.filter((k) => v && dp[k] === v);
  // ("nameFrom" / "wordFrom": a key called pass… would be blanked by the recorder)
  return { nameFrom: from(user, ['username', 'adminUsername', 'approverUsername']), wordFrom: from(pass, ['password', 'adminPassword', 'approverPassword']) };
}

// CLOUDFLARE ACCESS IN FRONT OF THE PORTAL (portal team, 29 Oct): every
// request carries the service token — DEALER_PORTAL_CF_CLIENT_ID and
// DEALER_PORTAL_CF_CLIENT_SECRET, set in the server's .env only — beside the
// portal's own JWT; neither replaces the other. Never logged (wa/pyTrace
// records no header and scrubs every secret value from the environment).
function cfHeaders() {
  const id = dp.cfClientId;
  const secret = dp.cfClientSecret;
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {};
}
// A refusal from Cloudflare Access, not from the portal: its own login page
// or a 403 with no JSON. Not retried (portal team's rule) — named plainly.
function cfRefused(res, text) {
  return (res.status === 401 || res.status === 403) && (/cloudflare|cf-access|access denied/i.test(String(text || '')) || /text\/html/i.test(String(res.headers.get('content-type') || '')));
}

// PRICES REUSED FOR 5 MINUTES (31 Oct, live: 96 pricing calls timed out at
// 13:06-13:10 IST — after a restart the waiting messages came in together and
// every message re-priced its whole cart: a 35-line cart five times in a
// minute). The same lines for the same account within 5 minutes get the
// answer already in hand, and the same call already on its way is shared, not
// sent again. Only analyze / commercial-analyze; never a write.
const PRICE_REUSE_MS = 5 * 60 * 1000;
const priceInFlight = new Map();
const PRICING_MAX = Math.max(1, parseInt(process.env.PORTAL_PRICING_MAX_CONCURRENT || '4', 10) || 4);
function isPricing(method, urlPath) {
  return method === 'POST' && /\/(?:PUSH_ORDER\/)?(?:commercial-)?analyze\b/i.test(String(urlPath));
}

async function api(method, urlPath, body, retry = true, as = 'sales', timeoutMs = 0) {
  if (!isPricing(method, urlPath)) return apiCall(method, urlPath, body, retry, as, timeoutMs);
  const ck = as + '|' + cacheKey(method, urlPath, body);
  const hit = responseCache.get(ck);
  // Each caller gets its own copy: the rows are written on afterwards (the
  // discount rules go onto them), and the kept answer must stay as it came.
  if (hit && Date.now() - hit.at < PRICE_REUSE_MS) return structuredClone(hit.data);
  if (priceInFlight.has(ck)) return structuredClone(await priceInFlight.get(ck));
  // A FEW AT A TIME (founder, 31 Oct: "what happen when multiple people(50-100
  // people) try to search large list of part … can bot handle at once?"). Eight
  // 35-line lists at 13:06 IST put every pricing call on the portal at once
  // and all of them timed out. Now at most PORTAL_PRICING_MAX_CONCURRENT go
  // (default 4); the rest wait their turn in arrival order, and a call's own
  // timeout only starts once it goes.
  const limiter = require('../core/limiter');
  // Read here: a call that waits its turn is started from another call's finish.
  const wait = timeoutMs || require('../core/patience').timeoutMs();
  const queued = limiter.stats('portal-pricing').waiting;
  if (queued && queued % 10 === 0) store.log('portal', `pricing: ${queued} call(s) waiting their turn`);
  const p = limiter
    .run('portal-pricing', PRICING_MAX, () => slotDeadline(apiCall(method, urlPath, body, retry, as, wait), 'pricing ' + urlPath, wait), { maxWaitMs: require('../core/patience').on() ? 0 : dp.timeoutMs + SLOT_MARGIN_MS, what: 'pricing' })
    .finally(() => priceInFlight.delete(ck));
  priceInFlight.set(ck, p);
  return structuredClone(await p);
}

async function apiCall(method, urlPath, body, retry = true, as = 'sales', timeoutMs = 0) {
  const s = sessionFor(as);

  // ---- Safety-net expiry check ----
  // If the timer was missed (laptop sleep, event-loop stall), this catches it
  // BEFORE the fetch, not after a 401 — and renews with the refresh token
  // rather than the password.
  await ensureToken(as);

  // ONLY READS ARE CACHED (QA review, 7 Oct): every answer was kept and
  // replayed when the portal could not be reached — an order confirm, an
  // account create, a discount rule included — so a write that never happened
  // could come back as "done". Reads: GET, and the POSTs that only look
  // (analyze, commercial-analyze, searches). Keyed by who asked, too.
  const readOnly = method === 'GET' || /\/(?:PUSH_ORDER\/)?(?:commercial-)?analyze|\/search/i.test(urlPath);
  const ck = readOnly ? as + '|' + cacheKey(method, urlPath, body) : null;

  let res;
  const t0 = Date.now();
  const measure = (ok, status) => require('../core/metrics').record('portal', { method, path: String(urlPath).split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id').slice(0, 80), ms: Date.now() - t0, ok, status });
  try {
    // A full URL is used as it is: a few portal routes sit outside /api/v1
    // (GET /api/orders/track/{id}).
    // A REDIRECT KEEPS THE LOGIN (15 Dec, live: POST /finance/approval-requests answered 307 to http://…/ — fetch follows
    // it as another origin and drops Authorization, so the portal said "Bearer token is required."). Followed here, once,
    // on the same host and always over https, with the same headers and body.
    const go = (url) =>
      fetch(url, {
        method,
        redirect: 'manual',
        headers: {
          ...cfHeaders(),
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + s.token,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs || dp.timeoutMs),
      });
    const first = /^https?:\/\//.test(urlPath) ? urlPath : dp.baseUrl + urlPath;
    res = await require('../wa/pyTrace').withStep('api', async () => {
      const r = await go(first);
      const loc = [301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location');
      if (!loc) return r;
      const to = new URL(loc, first);
      const from = new URL(first);
      if (to.host !== from.host) return r;
      to.protocol = from.protocol;
      return go(to.toString());
    });
  } catch (fetchErr) {
    measure(false, /abort|timeout/i.test(String(fetchErr && fetchErr.message)) ? 'timeout' : 'network');
    // Network error during a token refresh window — serve from cache if warm.
    const cached = ck ? cacheGet(ck) : undefined;
    if (ck) require('../wa/pyTrace').noteMemory('portal.cache', ck, cached);
    if (cached !== undefined) {
      store.log('portal', `api ${method} ${urlPath} fetch failed, serving from cache: ${String(fetchErr.message || fetchErr).slice(0, 100)}`);
      return cached;
    }
    // Could not reach it at all (not a timeout — that one may have gone
    // through): the portal is down, and a queued request may wait for it.
    if (!/abort|timeout/i.test(String(fetchErr && fetchErr.message))) fetchErr.portalDown = true;
    throw fetchErr;
  }

  // A 401 is usually this identity's session being evicted by another login,
  // not a bad password — so re-login once before giving up.
  // Not when Cloudflare Access is the one refusing (its HTML page): never retried.
  if (res.status === 401 && retry && !/text\/html/i.test(String(res.headers.get('content-type') || '')) && !s.creds().fixed && s.creds().user) {
    // The clock said the token was still good and the portal disagreed, so
    // do not trust the refresh token either — start clean with a login.
    s.token = null;
    s.refresh = null;
    s.expiresAt = 0;
    return apiCall(method, urlPath, body, false, as, timeoutMs);
  }
  measure(res.ok, res.status);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    // A gateway's error page (502/503/504) is the portal being down, not an
    // answer: it is never carried in the message (core/safeText).
    if (cfRefused(res, text)) {
      const err = new Error(`Dealer Portal ${method} ${urlPath} -> HTTP ${res.status}: refused by Cloudflare Access — the CF service token (DEALER_PORTAL_CF_CLIENT_ID / _SECRET) is missing, wrong or revoked`);
      err.status = res.status;
      err.cfAccess = true;
      store.log('portal', err.message);
      throw err;
    }
    const page = /^\s*</.test(text);
    const err = new Error(`Dealer Portal ${method} ${urlPath} -> HTTP ${res.status} ${page ? '(portal down)' : text.slice(0, 200)}`);
    err.status = res.status;
    err.portalDown = page || [502, 503, 504].includes(res.status);
    err.body = parsed;
    // The portal nests it: {"detail":{"error_code":"LOSS_BILLING_DETECTED",…}}.
    // Read only at the top, LOSS_BILLING_DETECTED was never seen, and every loss
    // went to Prateek Sir on WhatsApp instead of the portal (17 Oct, ORD-1270).
    err.code = parsed && (parsed.error_code || (parsed.detail && typeof parsed.detail === 'object' ? parsed.detail.error_code : undefined));
    throw err;
  }

  const data = await res.json();
  // ---- Cache the successful response (reads only) ----
  if (ck) cacheSet(ck, data);
  return data;
}

// The same door for a PDF: bytes, not JSON. Anything that is not a PDF (an
// error page, a JSON "detail") is an error, never a file sent to someone.
// AN ODOO PRINT WITHOUT ITS LAYOUT: Odoo's styled print sets its text in Lato (with the logo and the company header);
// when its styling does not load it falls back to the plain NimbusSans / Helvetica, with no header (5 Dec). Only a
// PDF that names fonts and none of them Lato is called plain; anything unsure is taken as fine.
function unstyledPdf(buffer) {
  const s = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : '';
  if (!/\/BaseFont/.test(s)) return false;
  return !/\/BaseFont\s*\/(?:[A-Z]{6}\+)?Lato/.test(s) && /\/BaseFont\s*\/(?:[A-Z]{6}\+)?(?:NimbusSans|Helvetica|Arial)/.test(s);
}
let SO_RESTYLE_WAITS_MS = [20 * 1000, 60 * 1000];

async function apiPdf(urlPath, retry = true, as = 'sales') {
  const s = sessionFor(as);
  // Safety-net expiry check (same as api()).
  await ensureToken(as);
  const res = await fetch(dp.baseUrl + urlPath, {
    headers: { Authorization: 'Bearer ' + s.token, ...cfHeaders() },
    signal: AbortSignal.timeout(Math.max(dp.timeoutMs, 60000)),
  });
  // Not when Cloudflare Access is the one refusing (its HTML page): never retried.
  if (res.status === 401 && retry && !/text\/html/i.test(String(res.headers.get('content-type') || '')) && !s.creds().fixed && s.creds().user) {
    s.token = null;
    s.refresh = null;
    s.expiresAt = 0;
    return apiPdf(urlPath, false, as);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.slice(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error(`Dealer Portal GET ${urlPath} -> HTTP ${res.status} ${buf.toString('utf8', 0, 200)}`);
  }
  return buf;
}

// ------------------------------------------------------- wire format (EDIT ME)

// Per Aneeq sir: "part number aur quantity, do item ke saath analyze API call
// karega ... output yahi batayega ki kis vendor ke paas kitna stock available
// hai" — plus MRP and quantity per the same description.
// VERIFIED against the live OpenAPI spec:
//   POST /api/v1/PUSH_ORDER/analyze
//   required: items[] of { part_no: string, quantity: int }
//   optional: order_reference_no, order_for_user_id,
//             source_branch_dealer_id, bypass_threshold
// The portal's catalog is CASE-SENSITIVE: "43401M68P01" resolves, the same
// part in lowercase does not. Customers type lowercase constantly, so every
// part number is upper-cased on the way out.
// Tests only: what a mock order holds, so the draft-SO flow can be walked
// end to end offline.
const mockOrderLines = new Map();
let mockCredit = null;
// Rows the duplicate check pretends the portal already holds, for tests.
let mockDuplicates = [];

// EVERY GSTIN THE PORTAL ALREADY HOLDS, kept in memory.
//
// There is no "is this GSTIN taken" route. The only way to know is
// /users/customers/list, which on 22 Sep returned 7551 rows and 3.2 MB in
// 84 seconds. Nobody waits 84 seconds in the middle of a WhatsApp form, so
// the list is pulled in the background and answered from memory.
//
// Deliberately NOT persisted: a stale file read at boot would answer a
// duplicate question with yesterday's truth and we would never know which.
// A restart simply rebuilds it, and until it is built the answer is
// "could not check", which is the honest one.
const GST_INDEX_TTL_MS = 6 * 60 * 60 * 1000;
// THE LAST GOOD LIST, ON DISK (founder, 19 Nov: "if the gst already on dealer portal then why shubham maurya add the
// same gst on different mobile number bot not flagged him"; live: a restart at 13:58 IST while the portal answered 502
// left the index empty, and RUDRANSH AUTOMOTIVE's GSTIN was "not checked" twice). Used only to say YES, this GSTIN is
// already a customer's: a GSTIN missing from an old list is still "could not check", never "free".
const gstIndexFile = () => require('path').join(config.dataDir, 'gst-index.json');
const gstIndex = {
  map: null, // GSTIN -> customer name (or, for a vendor's GSTIN, the vendor's name)
  // OUR VENDORS' GSTINs (founder, 19 Dec: PARNAMI ENTERPRISES, WA-MXPTO9LG — its GSTIN is our supplier's, vendor CT_PE,
  // and the portal refused the customer five times with "GST Number already exists" while the bot, reading only the
  // customer list, found nobody). A vendor's GSTIN cannot be opened as a customer until the portal team marks that
  // vendor a customer too.
  vendors: new Set(),
  at: 0,
  building: null,
  saved: undefined, // the list on disk: Map | null

  // The index if it is fresh, else null. Never blocks.
  ready() {
    if (this.map && Date.now() - this.at < GST_INDEX_TTL_MS) return this.map;
    return null;
  },
  // The last list that was built, from memory or disk, however old: { map, at } | null.
  lastGood() {
    if (this.map) return { map: this.map, at: this.at };
    if (this.saved === undefined) {
      try {
        const j = JSON.parse(require('fs').readFileSync(gstIndexFile(), 'utf8'));
        this.saved = { map: new Map(j.entries || []), at: Number(j.at) || 0, vendors: new Set(j.vendors || []) };
      } catch (_) {
        this.saved = null;
      }
    }
    return this.saved;
  },

  // Kick off a rebuild. Returns the promise so a caller that CAN wait
  // (the boot warm-up) may; callers inside a conversation must not.
  refresh() {
    if (this.building) return this.building;
    this.building = (async () => {
      const t0 = Date.now();
      try {
        const data = await api('GET', '/users/customers/list', null, true, 'sales', 180000);
        const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || [];
        const map = new Map();
        for (const r of rows) {
          const g = String((r && r.gst_no) || '').trim().toUpperCase();
          if (g && g !== 'NULL') map.set(g, r.name || null);
        }
        // The vendors (847 rows, one quick read): a GSTIN that is a vendor's and not a customer's.
        const vendors = new Set();
        try {
          const vd = await api('GET', '/users/vendors/list', null, true, 'admin', 120000);
          const vrows = Array.isArray(vd) ? vd : (vd && (vd.items || vd.data || vd.results)) || [];
          for (const r of vrows) {
            const g = String((r && r.gst_no) || '').trim().toUpperCase();
            if (!g || g === 'NULL' || map.has(g)) continue;
            map.set(g, r.name || null);
            vendors.add(g);
          }
        } catch (e) {
          // Without it a vendor's GSTIN is only missed, as before: the customer GSTINs still answer.
          store.log('portal', 'vendor GSTINs not read: ' + String((e && e.message) || e).slice(0, 100));
        }
        this.vendors = vendors;
        this.map = map;
        this.at = Date.now();
        try {
          const fs = require('fs');
          fs.mkdirSync(require('path').dirname(gstIndexFile()), { recursive: true });
          fs.writeFileSync(gstIndexFile() + '.tmp', JSON.stringify({ at: this.at, entries: [...map.entries()], vendors: [...vendors] }));
          fs.renameSync(gstIndexFile() + '.tmp', gstIndexFile());
          this.saved = { map, at: this.at, vendors };
        } catch (e) {
          store.log('portal', 'GSTIN index not saved to disk: ' + String((e && e.message) || e).slice(0, 80));
        }
        store.log('portal', `GSTIN index built: ${map.size} GSTIN(s) from ${rows.length} customer(s) and ${vendors.size} vendor GSTIN(s) in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
        // The same 85-second read gives every customer's AGENT (group_name,
        // "Agent Jagdish- 8700390286"): kept for the agent-wise reports
        // (core/agentMap) instead of reading the list a second time.
        try {
          require('../core/agentMap').fromRows(rows);
        } catch (e) {
          store.log('portal', 'agent map not updated: ' + String((e && e.message) || e).slice(0, 100));
        }
        return map;
      } catch (e) {
        store.log('portal', 'GSTIN index build failed: ' + String((e && e.message) || e).slice(0, 120));
        return null;
      } finally {
        this.building = null;
      }
    })();
    return this.building;
  },
};

// The portal has no box for the contact person's phone, and a number the
// customer was asked for must not be thrown away. Anything else the form
// collected that the schema cannot hold joins it here.
function remarksWith(fields) {
  const bits = [];
  if (fields.remarks) bits.push(String(fields.remarks));
  if (fields.contactPhone && String(fields.contactPhone) !== String(fields.phone)) {
    bits.push('Contact phone: ' + fields.contactPhone);
  }
  // No portal field for these: they travel here (core/customerCreate).
  if (fields.dob) bits.push('Owner DOB: ' + fields.dob);
  if (fields.bankDetails) bits.push('Bank: ' + fields.bankDetails);
  if (fields.gstVerified === false) bits.push('GST NOT verified' + (fields.gstWaiver ? ' (waived on ' + fields.gstWaiver + ')' : ''));
  return bits.join(' | ') || null;
}
let mockHistory = null;
const mockDiscountRules = [];
let mockBrands = ['CARTRENDS', 'MARUTI SUZUKI', 'BOSCH', 'MINDA'];
// tests: { track: {id: obj}, dispatches: [], invoiceStatus: {id: obj}, challans: {id: true}, shortages: [], partStatus: {part: obj}, incoming: [] }
let mockLookups = {};
// The warehouse dispatch list as podFor() last read it.
const podDispatches = { rows: null, at: 0 };
const mockUsers = new Map(); // tests: mobile -> portal user
const userCache = new Map(); // mobile -> { at, value }
const USER_TTL_MS = 6 * 60 * 60 * 1000;

// Upper-cased: the catalogue is case-sensitive and customers type "16510m65l10".
// Not a number with a SPACE in it: that is the portal's own spelling, learned
// from its catalogue ("CTWBSI26P-16 Inch"), and upper-casing it made it a part
// the portal has never heard of.
function portalPartNo(v) {
  const s = String(v == null ? '' : v).trim();
  return /\s/.test(s) ? s : s.toUpperCase();
}

// What create-part is sent for an Inventory Creation request. The house-style
// name (core/partNaming), not the mail's bare "windshield", goes into
// part_name AND attribute_desc: every part the team made by hand carries the
// two identical (41800M79G00 and the rest, read 11 Sep). Quantity 1 and
// country India are the team's fixed values.
function partBody(fields) {
  const name = fields.standardName || fields.partName;
  return {
    part_no: portalPartNo(fields.partNo),
    part_name: name,
    brand: fields.brand,
    attribute_desc: name,
    attribute_quantity: '1',
    attribute_country_origin: 'India',
    ...(fields.hsnCode ? { hsn_code: String(fields.hsnCode) } : {}),
    ...(fields.gstPercent != null ? { gst_percent: fields.gstPercent } : {}),
    ...(fields.mrpValue != null ? { mrp: fields.mrpValue } : {}),
  };
}

// ARCHIVED ACCOUNTS ARE SHOWN TO NO ONE (founder, 28 Oct: "customer who
// archived on dealer portal not show to anyone"). The account searches return
// them unmarked; the portal's customer list leaves them out (core/agentMap
// listed). Every search drops them here, so no caller can offer one.
function liveAccounts(rows) {
  const agentMap = require('../core/agentMap');
  const keep = (rows || []).filter((r) => agentMap.listed(r && r.id) !== false);
  if (keep.length < (rows || []).length) store.log('portal', `archived / inactive accounts left out: ${(rows || []).filter((r) => !keep.includes(r)).map((r) => r.id + ' ' + r.name).join(', ').slice(0, 200)}`);
  return keep;
}

// THE PORTAL WANTS A CUSTOMER NAME ON EVERY STOCK AND PRICE CHECK (live, from 4 Nov 20:54 IST: both calls
// answered 422 "customer_name is required", every line read as "checking", and no order could be made).
// The customer's own name; with none (a number with no account, a salesman with no customer chosen) the name
// of the account being priced against. Read once per account: an account's name need not be asked every line.
const accountNames = new Map();
async function nameForCheck(ctx) {
  const own = ctx && (ctx.name || ctx.customerName || ctx.customer_name);
  if (own) return String(own);
  const id = Number((ctx && (ctx.accountId || ctx.buyerId)) || dp.listPriceAccountId) || 0;
  if (!id) return 'Cartrends';
  if (accountNames.has(id)) return accountNames.get(id);
  let name = null;
  try {
    const a = await module.exports.account(id);
    name = a && (a.name || a.customer_name || a.dealer_name);
  } catch (e) {
    store.log('portal', `account ${id} name not read: ${String((e && e.message) || e).slice(0, 100)}`);
  }
  if (!name) return 'Cartrends';
  accountNames.set(id, String(name));
  return String(name);
}

function buildAnalyzeRequest(lines, ctx, customerName = null) {
  const body = {
    items: lines.map((l) => ({
      part_no: portalPartNo(l.partNo || l.item),
      quantity: Number(l.qty) || 1,
    })),
  };
  if (customerName) body.customer_name = customerName;
  // Scope availability to the CUSTOMER's own home branch. Verified live:
  // sending source_branch_dealer_id=23 resolves to "BIJWASAN WAREHOUSE".
  const branch = (ctx && ctx.branchId) || dp.sourceBranchDealerId;
  if (branch) body.source_branch_dealer_id = branch;

  // NOTE: `order_for_user_id` wants a USER id, NOT the customer/dealer id.
  // The mobile lookup returns `selected_buyer_id` (a DEALER id) — passing
  // that here returns 401 "User not found for token". Verified the hard way.
  // The customer's identity belongs on CONFIRM, as `selected_buyer_id`.
  // Only send this when a real portal user id was configured.
  if (dp.userId) body.order_for_user_id = dp.userId;
  return body;
}

// REAL response, captured from the live API 2 Sep 2026:
//
//   { status: "READY", can_push_order: true, blocking_errors: [],
//     order_for_user_id: 1434, buyer_dealer_id: 8510,
//     branch_resolution_source: "ACCOUNT_HOME_BRANCH",
//     lines: [ { part_no: "17521M68PA0", requested_qty: 2, shortfall: 0,
//                allocations: [ { dealer_id: 23, qty: 2,
//                                 is_interbranch_transfer: false } ] } ] }
//
// Notes that shaped this reader:
//   * availability = requested_qty - shortfall (allocations sum to the same)
//   * `allocations[].dealer_id` is WHICH branch/vendor supplies it
//   * the response carries NO price or MRP — the bot cannot quote a rate from
//     analyze alone, so price stays null and the reply omits it
// THE CUSTOMER'S HOME BRANCH ONLY (founder, 13 Oct: "bot only show stock of
// product according to customer home branch, dont show other branch stock,
// if customer home branch has stock not available then bot show not
// available"; asked what an order should do then: "treat as not available").
// The portal allocates from the home branch AND transfers from other
// branches; only the home branch's allocations are kept — for what is shown
// and for what is punched, so the two always match. Home branch unknown: the
// portal's own non-transfer allocations stand for it.
function homeAllocations(allocations, branch) {
  const list = Array.isArray(allocations) ? allocations : [];
  return list.filter((a) => (branch ? Number(a.dealer_id) === Number(branch) : !a.is_interbranch_transfer));
}

// A commercial-analyze row cut down to the home branch: allocations, the
// shortfall and the status follow, so the punch echoes only home stock.
function toHomeBranch(row, branch, requested) {
  const all = Array.isArray(row.allocations) ? row.allocations : [];
  const home = homeAllocations(all, branch);
  if (home.length === all.length) return row;
  const have = home.reduce((s, a) => s + (Number(a.qty) || 0), 0);
  const want = Number(requested) || Number(row.requested_qty) || have;
  row.other_branch_qty = all.filter((a) => !home.includes(a)).reduce((s, a) => s + (Number(a.qty) || 0), 0);
  row.other_branches = all
    .filter((a) => !home.includes(a) && Number(a.qty) > 0)
    .map((a) => ({ name: a.dealer_name || 'Dealer ' + a.dealer_id, qty: Number(a.qty) || 0, tatDays: a.tat_days != null ? Number(a.tat_days) : null }));
  row.allocations = home;
  row.shortfall = Math.max(0, want - have);
  if (row.status !== 'Invalid Part No') row.status = have <= 0 ? 'Not Available' : have < want ? 'Partially Available' : 'Available';
  if (row.available_billing_amount != null && row.price != null) row.available_billing_amount = Math.round(Number(row.price) * have * 100) / 100;
  return row;
}

function readAnalyzeResponse(data, lines, branch = null) {
  const rows = Array.isArray(data.lines) ? data.lines : [];
  return lines.map((line, i) => {
    const match =
      rows.find((r) => same(r.part_no, line.partNo || line.item)) || rows[i] || null;
    const row = match || {};
    const requested = num(row.requested_qty) || Number(line.qty) || 1;
    if (match) toHomeBranch(row, branch, requested);
    const shortfall = num(row.shortfall);
    const allocations = Array.isArray(row.allocations) ? row.allocations : [];
    const vendors = allocations
      .map((a) => ({
        name: 'Dealer ' + (a.dealer_id ?? '?'),
        dealerId: a.dealer_id ?? null,
        qty: num(a.qty),
        interbranch: Boolean(a.is_interbranch_transfer),
        price: null,
        mrp: null,
        tatDays: null,
      }))
      .filter((v) => v.qty > 0)
      .sort((a, b) => b.qty - a.qty);
    const available = vendors.length
      ? vendors.reduce((s, v) => s + v.qty, 0)
      : Math.max(0, requested - shortfall);
    return normaliseLine(line, {
      // reaching here at all means the portal accepted the part number —
      // an unknown part comes back as a 400 INVALID_PART_NO instead (see
      // `analyze` below), never as a row in this list
      known: true,
      available,
      vendors,
      mrp: null,
      price: null,
      partNo: row.part_no || line.partNo || line.item,
      name: null,
      raw: match, // echoed back verbatim on confirm
    });
  });
}

// The portal names the parts it did not recognise in the 400 body:
//   { error_code: "INVALID_PART_NO",
//     details: [ { part_no: "ZZZ...", action: "..." } ] }
function invalidPartsFrom(err) {
  if (!err || err.code !== 'INVALID_PART_NO') return [];
  const details = (err.body && err.body.details) || [];
  return details.map((d) => String(d.part_no || '')).filter(Boolean);
}

// THE BRAKE ON THE STOCK CHECKS (founder, 14 Nov: the portal team saw "more than 50 concurrent analysis requests
// from the same integration host"; live, 14 Nov: 1,266 analyze calls, 1,093 failed — 502 "portal down", 500, 819
// past 20 s — and each failure was asked again another way). Only for POST /PUSH_ORDER/analyze and
// /PUSH_ORDER/commercial-analyze:
//   - A failure is the portal being down: HTTP 502 only (founder, 14 Nov). A 500, a 429 or a slow answer is retried as
//     before and does not count; an answer — in stock or not, a part number refused (400) — clears the count.
//   - After 5 failures in a row the checks pause, stepping up while the portal keeps failing ("add brake gradually
//     like for 2 min then 5 then 10 min and after that hit in every 10 min"): 2 minutes; then one try, and if it
//     fails 5 minutes; then 10; then every 10 minutes. The first answer ends it all.
//   - While paused, nothing goes to the portal: the line reads "checking", as it does when the portal fails.
//   - At most 2 of these checks run at once, always.
const BRAKE_AFTER = 5;
const BRAKE_STEPS_MS = [2, 5, 10].map((m) => m * 60 * 1000);
const brake = { fails: 0, step: -1, until: 0 };
const ANALYZE_AT_ONCE = 2;
let analyzeRunning = 0;
let analyzeApi = (urlPath, body, as) => api('POST', urlPath, body, true, as || 'sales'); // tests hand in their own
const analyzeWaiting = [];
function portalFault(e) {
  if (!e) return false;
  if (e.code === 'INVALID_PART_NO') return false;
  // ONLY "PORTAL DOWN" (founder, 14 Nov: "for this error internal error (500), too busy (429) bot don't add brake for
  // this error bot retry likw before. only add brake on error 502"). A 500, a 429 or a slow answer is retried as before.
  return /HTTP 502|portal down/i.test(String(e.message || e));
}
function brakeOn(now = Date.now()) {
  return now < brake.until;
}
function brakeAnswer() {
  if (brake.step >= 0 || brake.fails) store.log('portal', `stock checks: the portal answered — ${brake.step >= 0 ? 'brake off' : 'failure count cleared'}`);
  brake.fails = 0;
  brake.step = -1;
  brake.until = 0;
}
function brakeFault(e, now = Date.now()) {
  if (brake.step >= 0) {
    // A try after a pause failed: the next, longer pause (10 minutes from then on).
    brake.step = Math.min(brake.step + 1, BRAKE_STEPS_MS.length - 1);
  } else {
    brake.fails += 1;
    if (brake.fails < BRAKE_AFTER) return;
    brake.step = 0;
  }
  brake.until = now + BRAKE_STEPS_MS[brake.step];
  brake.fails = 0;
  store.log('portal', `⏸ stock checks (analyze) paused ${BRAKE_STEPS_MS[brake.step] / 60000} min — the portal is failing: ${String((e && e.message) || e).slice(0, 90)}`);
}
// A SLOT IS NEVER HELD FOREVER (founder, 21 Nov; live: from 14:53 IST two stock checks never came back, both
// places stayed taken, and for three hours no stock check reached the portal — every part question from
// Shubham Maurya and the other agents waited 90 seconds and got "dobara bhej dijiye"). However the call hangs,
// after its own wait plus a margin the slot is given back and the call fails as a timeout.
function slotDeadline(p, what, waitMs = 0) {
  const ms = (waitMs || require('../core/patience').timeoutMs() || dp.timeoutMs) + SLOT_MARGIN_MS;
  let timer;
  const cut = new Promise((_, no) => {
    timer = setTimeout(() => {
      store.log('portal', `${what}: no answer in ${Math.round(ms / 1000)} s — its place in the queue given back`);
      no(new Error(`${what}: the operation was aborted due to timeout (slot deadline)`));
    }, ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([p, cut]).finally(() => clearTimeout(timer));
}
// THE LINE HAS A LIMIT TOO (founder, 21 Nov): a check waits for its place at most its own wait plus the margin, and
// never past its chat turn's end (core/turnDeadline) — a turn that already said "dobara bhej dijiye" takes its check
// out of the line instead of leaving it to run for nobody. A long list in the background waits as long as it needs.
function waitForPlace(line, what) {
  const own = require('../core/patience').on() ? Infinity : dp.timeoutMs + SLOT_MARGIN_MS;
  const ms = Math.min(own, require('../core/turnDeadline').left());
  if (ms === Infinity) return new Promise((r) => line.push(r));
  return new Promise((ok, no) => {
    let timer = null;
    const go = () => {
      clearTimeout(timer);
      ok();
    };
    line.push(go);
    timer = setTimeout(() => {
      const i = line.indexOf(go);
      if (i >= 0) line.splice(i, 1);
      store.log('portal', `${what}: waited ${Math.round(ms / 1000)} s for a place — left the line`);
      no(new Error(`${what}: waited for a place — the operation was aborted due to timeout`));
    }, ms);
    if (timer.unref) timer.unref();
  });
}
const SLOT_MARGIN_MS = parseInt(process.env.PORTAL_SLOT_MARGIN_MS || '25000', 10);
// ON THE ACTING AGENT'S OWN LOGIN (founder, 4 Dec: "anything happen from any agent bot always use his login … part
// enq, everything"; core/portalActor): fn(as) runs on the login of the number whose message is being handled, when
// the bot holds one; refused there (401/403), or nobody with a login acting, on `fallback` as before.
async function asActor(fallback, fn) {
  const phone = require('../core/portalActor').phone();
  const as = phone && staffLoginFor(phone) ? punchAs(phone) : null;
  if (!as || as === fallback) return fn(fallback);
  try {
    return await fn(as);
  } catch (e) {
    if (!(e && (e.status === 401 || e.status === 403 || /HTTP 40[13]/.test(String(e.message || ''))))) throw e;
    store.log('portal', `${as} may not do this (${e.status || 'refused'}) — done on the ${fallback} login`);
    return fn(fallback);
  }
}

// One analyze / commercial-analyze call, through the brake and the 2-at-a-time gate.
async function analyzeCall(urlPath, body, as = 'sales') {
  if (brakeOn()) {
    const e = new Error(`stock checks paused until ${new Date(brake.until).toISOString().slice(11, 19)} UTC — the portal failed ${BRAKE_AFTER} times in a row`);
    e.paused = true;
    throw e;
  }
  while (analyzeRunning >= ANALYZE_AT_ONCE) await waitForPlace(analyzeWaiting, 'stock check');
  analyzeRunning++;
  try {
    // Paused while it waited its turn: not sent.
    if (brakeOn()) {
      const e = new Error('stock checks paused — the portal is failing');
      e.paused = true;
      throw e;
    }
    const data = await slotDeadline(analyzeApi(urlPath, body, as), 'stock check ' + urlPath);
    brakeAnswer();
    return data;
  } catch (e) {
    if (e && e.paused) throw e;
    // A failure counts; any other answer — a refused part, a 4xx — is the portal answering.
    if (portalFault(e)) brakeFault(e);
    else brakeAnswer();
    throw e;
  } finally {
    analyzeRunning--;
    const next = analyzeWaiting.shift();
    if (next) next();
  }
}

// THE CUSTOMER'S DISCOUNT, on the price. commercial-analyze answers at MRP
// with discount_percent 0 even where the customer has an approved rule
// (core/discountSetup.ruleFor says which rule counts). The row is rewritten
// the way the portal writes a discounted one — discount_percent, the price
// after it, and the same on every allocation — so the quote, the cart and the
// order the portal is sent (buildConfirmRequest echoes the row) all carry it.
// MRP includes GST (18% on these rows), so the discounted price does too.
const RULES_TTL_MS = 5 * 60 * 1000;
let rulesCache = { at: 0, rows: null };
async function discountRules() {
  if (rulesCache.rows && Date.now() - rulesCache.at < RULES_TTL_MS) return rulesCache.rows;
  const rows = await module.exports.listDiscountRules();
  rulesCache = { at: Date.now(), rows };
  return rows;
}
function forgetDiscountRules() {
  rulesCache = { at: 0, rows: null };
}
// ACCOUNT -> DEALER (integrations/portalContracts). A discount rule names a
// DEALER; everything the bot finds a customer by gives an ACCOUNT. The one
// link is the Odoo partner both carry. Exactly one active dealer with the
// account's odoo_partner_id, or no answer at all - never a guess.
// -> { dealerId, dealerName, odooPartnerId, accountId, accountName } | { dealerId: null, why }
const DEALER_INDEX_MS = 6 * 60 * 60 * 1000;
let dealerIndex = { at: 0, byPartner: null, byId: null };
const acctDealer = new Map(); // accountId -> { at, result }
const mockDealerOf = new Map(); // tests: accountId -> result
async function dealersByPartner(fresh = false) {
  if (!fresh && dealerIndex.byPartner && Date.now() - dealerIndex.at < DEALER_INDEX_MS) return dealerIndex.byPartner;
  const data = await api('GET', '/dealers/', null, true, 'admin', 120000);
  const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || [];
  const byPartner = new Map();
  const byId = new Map();
  for (const d of rows) {
    if (d.dealer_id != null) byId.set(Number(d.dealer_id), d);
    const p = Number(d.odoo_partner_id);
    if (!p) continue;
    if (!byPartner.has(p)) byPartner.set(p, []);
    byPartner.get(p).push(d);
  }
  dealerIndex = { at: Date.now(), byPartner, byId };
  store.log('portal', `dealer index: ${rows.length} dealer(s), ${byPartner.size} with an Odoo partner`);
  return byPartner;
}
// Several dealer records that are ONE shop — the same phone or the same
// address — -> the one named exactly as the account is. null when none or
// several are, or when they are different shops: records on one phone can be
// different firms ("Jainam Enterprises Ct" / "M/S Adinath Traders", 61 of 130
// on the live portal, 8 Oct), and a discount must never be guessed onto one.
function oneShop(list, accountName) {
  const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const words = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const sameShop =
    list.every((d) => digits(d.dealer_contact) && digits(d.dealer_contact) === digits(list[0].dealer_contact)) ||
    list.every((d) => words(d.dealer_address) && words(d.dealer_address) === words(list[0].dealer_address));
  if (!sameShop) return null;
  const named = list.filter((d) => words(d.dealer_name) === words(accountName));
  return named.length === 1 ? named[0] : null;
}

// DEALER -> ACCOUNT, the other way (founder, 19 Nov: "check jain car accessories group, the bot has sent the bhimra motor
// so in that group"; live: an order punched on the portal names its buyer by DEALER id, and the bot used it as an
// ACCOUNT id — Bhimra Motors' bill went to M/S JAIN CAR ACCESSORIES' group, and 116 updates to 26 wrong numbers).
// The one link is the Odoo partner: the dealer's, carried by exactly one account in the portal's customer list
// (core/agentMap). Anything else -> null — no guess. -> accountId | null
async function accountIdForDealer(dealerId) {
  const id = Number(dealerId);
  if (!id) return null;
  if (isMock()) return mockAccountOfDealer.has(id) ? mockAccountOfDealer.get(id) : null;
  let d = dealerIndex.byId && Date.now() - dealerIndex.at < DEALER_INDEX_MS ? dealerIndex.byId.get(id) : null;
  if (!d) {
    // A dealer not on the list read a moment ago is not read for again, list after list (19 Nov: each unknown buyer
    // of the daily report re-read all 8,900 dealers) — at most once in ten minutes.
    const recent = dealerIndex.byId && Date.now() - dealerIndex.at < 10 * 60 * 1000;
    await dealersByPartner(!recent && (!dealerIndex.byId || !dealerIndex.byId.has(id)));
    d = dealerIndex.byId ? dealerIndex.byId.get(id) : null;
  }
  const partner = Number(d && d.odoo_partner_id);
  if (!partner) return null;
  const accounts = Object.values((require('../core/agentMap').load() || {}).byAccount || {}).filter((e) => e && Number(e.odoo) === partner);
  return accounts.length === 1 ? Number(accounts[0].id) : null;
}
const mockAccountOfDealer = new Map(); // tests: dealerId -> accountId

async function dealerIdForAccount(accountId, known = null) {
  const id = Number(accountId);
  if (!id) return { dealerId: null, why: 'no account id' };
  if (isMock()) return mockDealerOf.get(id) || { dealerId: id, dealerName: null, odooPartnerId: null, accountId: id, accountName: null };
  const hit = acctDealer.get(id);
  if (hit && Date.now() - hit.at < DEALER_INDEX_MS) return hit.result;
  // The account as the portal has it: its Odoo partner. A row already in hand
  // is used only when it IS that account and carries the partner.
  let acct = known && Number(known.id) === id && known.odoo_partner_id ? known : null;
  if (!acct) acct = await api('GET', '/accounts/' + id, null, true, 'admin');
  const partner = Number(acct && acct.odoo_partner_id);
  let result;
  if (!partner) {
    result = { dealerId: null, accountId: id, accountName: (acct && acct.name) || null, why: 'the account has no Odoo partner, so its dealer record cannot be told' };
  } else {
    let list = (await dealersByPartner()).get(partner) || [];
    if (!list.length) list = (await dealersByPartner(true)).get(partner) || []; // a dealer made since the last read
    const active = list.filter((d) => d.is_active !== false);
    let pick = active.length ? active : list;
    // THE SAME SHOP TWICE (8 Oct, live, Surendra: Suraj Mal Hanuman Sahai,
    // account 646 — dealers 7441 "Suraj Mal Hanuman Sahai" and 7442
    // "Surajmal Hanumansahay", one address, one phone, one Odoo partner; every
    // discount for them was refused). Records that are one shop — the same
    // phone or the same address — are one customer: the record named as the
    // account is named is used, else the oldest. Different shops on one
    // partner are still refused.
    if (pick.length > 1) {
      const one = oneShop(pick, acct && acct.name);
      if (one) {
        store.log('portal', `account ${id}: dealers ${pick.map((d) => d.dealer_id).join(', ')} are one shop — using ${one.dealer_id}; the duplicate should be merged on the portal`);
        pick = [one];
      }
    }
    result =
      pick.length === 1
        ? { dealerId: Number(pick[0].dealer_id), dealerName: pick[0].dealer_name || null, odooPartnerId: partner, accountId: id, accountName: acct.name || null }
        : {
            dealerId: null,
            odooPartnerId: partner,
            accountId: id,
            accountName: acct.name || null,
            why: pick.length ? `${pick.length} dealer records share Odoo partner ${partner} (${pick.map((d) => d.dealer_id).join(', ')})` : `no dealer record carries Odoo partner ${partner}`,
          };
  }
  acctDealer.set(id, { at: Date.now(), result });
  if (!result.dealerId) store.log('portal', `account ${id} -> no dealer: ${result.why}`);
  return result;
}

// A rule about to be written must name the dealer of the customer it was
// meant for: the dealer is read back, and its Odoo partner must be the one
// dealerIdForAccount found. Anything else is refused before it is sent.
async function assertRuleDealer(body) {
  const meta = body.rule_metadata || {};
  if (!meta.odoo_partner_id) throw new Error('refused: rule has no verified customer (rule_metadata.odoo_partner_id) - dealer_id ' + body.dealer_id + ' was not resolved from an account');
  const d = await api('GET', '/dealers/' + encodeURIComponent(body.dealer_id), null, true, 'admin');
  if (Number(d && d.odoo_partner_id) !== Number(meta.odoo_partner_id)) {
    throw new Error(`refused: dealer ${body.dealer_id} is "${(d && d.dealer_name) || '?'}" (Odoo partner ${(d && d.odoo_partner_id) || '-'}), not the customer's Odoo partner ${meta.odoo_partner_id}`);
  }
}

async function withDiscountRules(rows, accountId, lines) {
  let rules;
  try {
    rules = await discountRules();
  } catch (e) {
    store.log('portal', 'discount rules could not be read — prices left as the portal gave them: ' + String((e && e.message) || e).slice(0, 80));
    return rows;
  }
  // Rules name DEALERS; this customer is an ACCOUNT.
  let dealerId = null;
  try {
    dealerId = (await dealerIdForAccount(accountId)).dealerId;
  } catch (e) {
    store.log('portal', `account ${accountId}: dealer not resolved — no discount applied: ` + String((e && e.message) || e).slice(0, 80));
  }
  if (!dealerId) return rows;
  const { ruleFor } = require('../core/discountSetup');
  const round2 = (v) => Math.round(v * 100) / 100;
  for (const row of rows) {
    const mrp = Number(row.mrp);
    if (!(mrp > 0) || Number(row.discount_percent) > 0) continue; // the portal already priced it
    const line = (lines || []).find((l) => norm(l.partNo || l.item) === norm(row.part_no));
    const rule = ruleFor(rules, { dealerId, partNo: row.part_no, brand: row.brand, qty: Number(row.requested_qty) || (line && Number(line.qty)) || 1 });
    if (!rule) {
      // A customer WITH rules whose line still prices at 0%: say why it
      // missed, so "the discount did not come" can be read off the log.
      const theirs = rules.filter((r) => Number(r.dealer_id) === Number(dealerId));
      if (theirs.length) {
        store.log('portal', `dealer ${dealerId}: no discount on ${row.part_no} (brand "${row.brand || '-'}") — their rules: ${theirs.map((r) => `#${r.rule_id || r.id} ${r.rule_type} ${r.brand || r.part_no || 'all'} ${r.discount_value}% ${r.approval_status || '?'} ${String(r.valid_from || '').slice(0, 10)}..${String(r.valid_to || '').slice(0, 10)}`).join('; ').slice(0, 300)}`);
      }
      continue;
    }
    const pct = Number(rule.discount_value);
    const price = round2(mrp * (1 - pct / 100));
    row.discount_percent = pct;
    row.discount_amount = round2(mrp - price);
    row.price = price;
    row.discount_rule = { id: rule.rule_id || rule.id || null, name: rule.rule_name || null };
    const qty = Number(row.requested_qty) || 1;
    if (row.requested_billing_amount != null) row.requested_billing_amount = round2(price * qty);
    if (row.available_billing_amount != null) {
      const got = (row.allocations || []).reduce((s, a) => s + (Number(a.qty) || 0), 0);
      row.available_billing_amount = round2(price * got);
    }
    for (const a of row.allocations || []) {
      const am = Number(a.mrp) || mrp;
      a.discount_percent = pct;
      a.price = round2(am * (1 - pct / 100));
      a.discount_amount = round2(am - a.price);
    }
  }
  return rows;
}

// VERIFIED against the live OpenAPI spec:
//   POST /api/v1/purchase-orders/confirm
//   required: user_id (int), lines[]
//   lines[] mirrors the ANALYZE output — each line carries the dealers[]
//   allocation the portal itself worked out, so we echo analyze's own row
//   back rather than inventing one. `_raw` is the untouched analyze row,
//   stashed on the line by readAnalyzeResponse.
// THE DISCOUNT, IN THE WORDS AN ORDER LINE USES. withDiscountRules writes it
// the commercial-analyze way (discount_percent, price); a portal order line
// keeps it as item_discount_per / discounted_unit_price / discount_rule_id
// (Kalra's order 486, core/rates). Sent only the first way, orders punched at
// 0% (28 Sep, founder: "discount not set when customer punch any order"), so
// every line and allocation carries both. Nothing is added to a line with no
// discount.
function withOrderDiscount(line, l) {
  const pct = Number(line.discount_percent) || Number(l && l.discountPercent) || 0;
  if (!(pct > 0)) return line;
  const mrp = Number(line.mrp) || Number(l && l.mrp) || 0;
  const round2 = (v) => Math.round(v * 100) / 100;
  const unit = Number(line.price) > 0 && mrp && Number(line.price) < mrp ? Number(line.price) : mrp ? round2(mrp * (1 - pct / 100)) : null;
  const ruleId = (line.discount_rule && line.discount_rule.id) || line.discount_rule_id || null;
  const out = { ...line, discount_percent: pct, item_discount_per: pct };
  if (unit) {
    out.price = unit;
    out.discounted_unit_price = unit;
  }
  if (ruleId) out.discount_rule_id = ruleId;
  out.dealers = (line.dealers || []).map((a) => {
    const am = Number(a.mrp) || mrp;
    const ap = am ? round2(am * (1 - pct / 100)) : a.price;
    return { ...a, discount_percent: pct, item_discount_per: pct, price: ap, discounted_unit_price: ap, ...(ruleId ? { discount_rule_id: ruleId } : {}) };
  });
  return out;
}

// The order about to be punched, each line priced by the customer's discount
// rule as the admin panel has it NOW. Returns a copy; the order is untouched.
// A line with no rule keeps what it had. Any failure reading the rules leaves
// the order as it was - an order is never held back for a discount lookup.
async function discountForPunch(order) {
  const ctx = order.portalCustomer || null;
  const accountId = ctx && (ctx.buyerId || ctx.accountId);
  if (!accountId || !Array.isArray(order.lines) || !order.lines.length) return order;
  let rules;
  let dealerId;
  try {
    forgetDiscountRules();
    rules = await discountRules(); // GET /discount-rules/ as admin
    dealerId = (await dealerIdForAccount(accountId)).dealerId;
  } catch (e) {
    store.log('portal', `${order.id}: discount rules not read at punch — lines go as quoted: ` + String((e && e.message) || e).slice(0, 100));
    return order;
  }
  if (!dealerId) {
    store.log('portal', `${order.id}: account ${accountId} has no single dealer — no discount at punch`);
    return order;
  }
  const { ruleFor } = require('../core/discountSetup');
  const round2 = (v) => Math.round(v * 100) / 100;
  const lines = order.lines.map((l) => {
    const raw = l._raw && typeof l._raw === 'object' ? { ...l._raw } : {};
    const partNo = raw.part_no || l.partNo || l.item;
    const rule = ruleFor(rules, { dealerId, partNo, brand: raw.brand || l.brand, qty: Number(l.qty) || 1 });
    if (!rule) {
      const theirs = rules.filter((r) => Number(r.dealer_id) === Number(dealerId));
      if (theirs.length) store.log('portal', `${order.id}: no discount at punch on ${partNo} (brand "${raw.brand || l.brand || '-'}") — dealer ${dealerId} has ${theirs.length} rule(s)`);
      if (l.discountCap == null) return l;
    }
    // THE AGENT'S LOWER % (founder, 10 Oct: "agent can reduce the discount on
    // part while punching order"; agent/tools/staffOrders reduce_discount).
    // Only ever lower than the rule — a higher % goes through request_discount
    // and its approval — and the portal is told it is an override, not the
    // rule's own figure.
    const rulePct = rule ? Number(rule.discount_value) : Number(raw.discount_percent) || Number(l.discountPercent) || 0;
    const cap = l.discountCap != null && Number.isFinite(Number(l.discountCap)) ? Number(l.discountCap) : null;
    // The portal takes 2 decimals only (24 Nov, ORD-2037: 49.45652173913044% → HTTP 422 decimal_max_places);
    // the agent's figure is rounded DOWN, so the discount is never more than the agent allowed.
    const floor2 = (v) => Math.floor(v * 100 + 1e-9) / 100;
    const pct = cap !== null && cap < rulePct ? floor2(cap) : rulePct;
    // No rule, and the agent's figure is not lower: the line goes as it was.
    if (!rule && pct === rulePct) return l;
    const mrp = Number(raw.mrp) || Number(l.mrp) || 0;
    raw.part_no = partNo;
    raw.discount_percent = pct;
    if (rule && pct === rulePct) raw.discount_rule = { id: rule.rule_id || rule.id || null, name: rule.rule_name || null };
    else {
      delete raw.discount_rule;
      delete raw.discount_rule_id;
      raw.admin_discount_override_percent = pct;
      store.log('portal', `${order.id}: ${partNo} at ${pct}% — the agent reduced it from ${rulePct}%`);
    }
    if (mrp) {
      raw.mrp = mrp;
      raw.price = round2(mrp * (1 - pct / 100));
      raw.discount_amount = round2(mrp - raw.price);
    }
    const allocs = Array.isArray(raw.dealers) ? 'dealers' : Array.isArray(raw.allocations) ? 'allocations' : null;
    if (allocs) {
      raw[allocs] = raw[allocs].map((a) => {
        const am = Number(a.mrp) || mrp;
        return am ? { ...a, discount_percent: pct, price: round2(am * (1 - pct / 100)), discount_amount: round2(am * pct / 100) } : { ...a, discount_percent: pct };
      });
    }
    return { ...l, _raw: raw, discountPercent: pct, rate: raw.price || l.rate };
  });
  const got = lines.filter((l) => l.discountPercent > 0).length;
  store.log('portal', `${order.id}: discount at punch from the admin rules (dealer ${dealerId}) on ${got}/${lines.length} line(s)`);
  return { ...order, lines };
}

// WHOSE LOGIN THIS ORDER GOES IN ON.
//
// `order.punchedBy` is the mobile the order came from (set where the actor is
// looked up, so a held or approved order still carries it hours later). An
// agent configured in DEALER_PORTAL_STAFF_LOGINS is punched as himself; anyone
// else — every customer, every agent without a login of his own — goes in on
// the shared sales account exactly as before.
//
// The portal wants the user id too, and checks it against the token: his
// login with the bot's user_id is refused. The id comes from his config entry,
// else from the mobile→user map the portal keeps. With no id to be had we fall
// back to the sales account: an order that goes in under the wrong name is a
// bookkeeping fix, an order that does not go in at all is a lost sale.
// THE PORTAL'S USERS, by username and by mobile (GET /users/, read once per
// 6 hours) — so an order is put on the agent's OWN user and tagged with him
// (founder, 13 Oct: "when agent punch order through bot then why it no show on
// order history on dealer portal" — orders 2166/2168/2187 went on the shared
// sales user 1838, and 2199 on "Customer_Testing" 1891: the id was looked up
// by the agent's MOBILE, which a customer account also carried).
let portalUsers = { at: 0, rows: null, loading: null };
// THE LOGINS' EMAILS, ON DISK (founder, 19 Nov: Himanshu's abc@gmail.com was not flagged — a restart a minute before
// left the list empty and the portal's read timed out). Used only to say YES, this email is already a login's: an
// email missing from an old list is still "not checked", never "free". Emails and login names only, no passwords.
const userEmailsFile = () => require('path').join(config.dataDir, 'portal-emails.json');
let savedEmails;
function saveUserEmails(rows) {
  try {
    const fs = require('fs');
    const list = rows.filter((u) => u.email).map((u) => [u.email, u.username]);
    fs.mkdirSync(require('path').dirname(userEmailsFile()), { recursive: true });
    fs.writeFileSync(userEmailsFile() + '.tmp', JSON.stringify({ at: Date.now(), list }));
    fs.renameSync(userEmailsFile() + '.tmp', userEmailsFile());
    savedEmails = { at: Date.now(), map: new Map(list) };
  } catch (e) {
    store.log('portal', 'login emails not saved to disk: ' + String((e && e.message) || e).slice(0, 80));
  }
}
function lastGoodEmails() {
  if (savedEmails === undefined) {
    try {
      const j = JSON.parse(require('fs').readFileSync(userEmailsFile(), 'utf8'));
      savedEmails = { at: Number(j.at) || 0, map: new Map(j.list || []) };
    } catch (_) {
      savedEmails = null;
    }
  }
  return savedEmails;
}
async function allUsers({ maxAgeMs = 6 * 60 * 60 * 1000 } = {}) {
  if (portalUsers.rows && Date.now() - portalUsers.at < maxAgeMs) return portalUsers.rows;
  if (portalUsers.loading) return portalUsers.loading;
  portalUsers.loading = (async () => {
    try {
      const d = await api('GET', '/users/?limit=5000', null, true, 'admin', 120000);
      const rows = (Array.isArray(d) ? d : (d && (d.items || d.data || d.users)) || []).map((u) => ({ id: Number(u.user_id || u.id) || null, username: String(u.username || ''), type: String(u.user_type || u.role || ''), phone: String(u.phone || u.mobile || '').replace(/\D/g, '').slice(-10), email: String(u.email || '').trim().toLowerCase(), displayName: String(u.display_name || '').trim(), active: !/inactive|disabled|blocked/i.test(String(u.status || '')) })).filter((u) => u.id);
      if (!rows.length) throw new Error('no users came back');
      portalUsers = { at: Date.now(), rows, loading: null };
      saveUserEmails(rows);
      return rows;
    } catch (e) {
      store.log('portal', 'portal users not read: ' + String((e && e.message) || e).slice(0, 100));
      portalUsers.loading = null;
      return portalUsers.rows || [];
    }
  })();
  return portalUsers.loading;
}
// A login's own user id, by its username.
async function userIdForLogin(username) {
  const u = (await allUsers()).find((x) => x.username.toLowerCase() === String(username || '').toLowerCase());
  return u ? u.id : null;
}
// The STAFF user on the portal for an agent's mobile — sales / admin roles
// only, never a customer or dealer account. One clear match, else null.
const STAFF_TYPES = /sales|admin|manager/i;
async function staffUserForMobile(phone) {
  const p = String(phone || '').replace(/\D/g, '').slice(-10);
  if (p.length !== 10) return null;
  const mine = (await allUsers()).filter((u) => u.phone === p && u.active && STAFF_TYPES.test(u.type));
  const sales = mine.filter((u) => /sales/i.test(u.type));
  const pick = sales.length === 1 ? sales[0] : mine.length === 1 ? mine[0] : null;
  return pick ? pick.id : null;
}

async function punchIdentity(order) {
  const phone = order.punchedBy || null;
  const login = staffLoginFor(phone);
  // Prateek Sir's number (config.dealerPortal.superAdminPunchers): on the Super Admin login, as him — only an order
  // HE started (startedBy, kept once by salesAgents.stampOrder). An agent's or another admin's order he only answers
  // or edits stays on its own login (founder, 30 Nov: "never use super admin login for other agent admin order punch").
  const p10 = String(phone || '').replace(/\D/g, '').slice(-10);
  const started = String(order.startedBy || '').replace(/\D/g, '').slice(-10);
  if (p10 && started === p10 && (dp.superAdminPunchers || []).includes(p10) && dp.approverUsername) {
    const userId = await userIdForLogin(dp.approverUsername).catch(() => null);
    if (userId) return { as: 'approver', userId, actorUserId: userId };
    store.log('portal', `${order.id}: the Super Admin login is not among the portal's users — punching on the sales account`);
  }
  // Who punched it, for the portal's "by" (actor_user_id): his own login's
  // user, or his staff user on the portal when the bot holds no login.
  if (!login) {
    const actor = phone ? await staffUserForMobile(phone).catch(() => null) : null;
    return { as: 'sales', userId: null, actorUserId: actor };
  }
  const userId = login.userId || (await userIdForLogin(login.username).catch(() => null));
  if (!userId) {
    store.log('portal', `${order.id}: ${login.username} is not among the portal's users — punching on the sales account`);
    return { as: 'sales', userId: null, actorUserId: null };
  }
  return { as: punchAs(phone), userId, actorUserId: userId };
}

function buildConfirmRequest(order) {
  const sellable = order.lines.filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  const ctx = order.portalCustomer || null;
  const body = {
    // The acting account: the bot's portal user, or — when this order is being
    // punched on the agent's own login (confirm() below) — HIS user, because
    // the portal reads user_id against the token it came with.
    user_id: order.punchUserId || dp.userId,
    // WHO the order is for — the customer resolved from their WhatsApp number
    ...(ctx && ctx.buyerId ? { selected_buyer_id: ctx.buyerId } : {}),
    // BLANK, AS AN ORDER PUNCHED BY HAND (founder, 6 Nov: "send order punch request with blank
    // external_order_reference so that when he give so pdf it has dealer portal order id"). With our
    // ORD-… here the SO PDF carried that instead of the portal's own order number.
    external_order_reference: '',
    // Every line names its part and the quantity being punched. 14 Sep, live,
    // SO 687: on-order lines went as `{"allocations":[]}` with no part number.
    // Founder, same day: "punch avl item ka hi hoga abhi" - core/orders sends
    // only what is in stock, at the quantity in stock, so the portal is asked
    // for exactly what it can allocate. No unallocated order is requested.
    lines: sellable.map((l) => {
      const raw = l._raw && typeof l._raw === 'object' ? l._raw : {};
      const allocations = Array.isArray(raw.dealers) ? raw.dealers : Array.isArray(raw.allocations) ? raw.allocations : null;
      const line = {
        ...raw,
        part_no: raw.part_no || l.partNo || l.item,
        requested_qty: l.qty,
        shortfall: 0,
        dealers: allocations
          ? allocations
          : (l.vendors || []).map((v) => ({
              dealer_name: v.name,
              dealer_id: v.dealerId,
              qty: v.qty,
              price: v.price,
              mrp: v.mrp,
            })),
      };
      return withOrderDiscount(line, l);
    }),
  };
  const branch = (ctx && ctx.branchId) || dp.sourceBranchDealerId;
  if (branch) body.source_branch_dealer_id = branch;
  // WHO punched it. The portal has a field for exactly this — actor_user_id —
  // and it is how "which agent sold what" can be read later; the user_id above
  // stays the acting account. Only set when the portal knows a user for that
  // mobile (GET /PUSH_ORDER/order-for-user?mobile=).
  if (order.actorUserId) body.actor_user_id = Number(order.actorUserId);
  // So bot orders can be told apart from ones typed on the portal.
  body.client_source = 'whatsapp-bot';
  return body;
}

// The order number lives at primary_order.order_id — the shape the portal's
// own OpenAPI declares (OrderConfirmResponse -> OrderResponse). We were looking
// only at top-level so_number/order_number/id, found none, and threw. The order
// had in fact been created: the customer was told "our system did not accept
// it" for an order that exists in the portal. Guessing a field name here is the
// most expensive kind of guess, so the documented path is tried first.
const soNames = new Map(); // portal order id -> Odoo SO number (odooSoOf)
// AN ADVANCE BOOKING THE PORTAL SPLIT IN TWO (live, 1 Dec, Ronak, BALAJI EXTRUSION MACHINES: three parts became
// order 4771 / SO 238862 for two and 4772 / SO 238863 for one; the bot said "4772 · SO 238862" with all three).
// Told number -> [{ orderNo, parts: [{ partNo, qty }] }], one per order (advanceOrders.bookedText / sendPdf).
const splits = new Map();
function recordSplit(result) {
  const no = String(result.unallocatedOrderId || result.soNumber || '');
  const lines = result.portalLines || [];
  const parts = (onOrder) => lines.filter((l) => Boolean(l.onOrder) === onOrder && l.partNo).map((l) => ({ partNo: l.partNo, qty: l.qty }));
  const both = [{ orderNo: String(result.soNumber), parts: parts(false) }, { orderNo: no, parts: parts(true) }].filter((x) => x.parts.length);
  if (both.length < 2) return null;
  splits.set(no, both);
  store.log('portal', `advance order split by the portal: ${both.map((x) => `${x.orderNo} (${x.parts.map((p) => p.partNo).join(', ')})`).join(' + ')}`);
  return both;
}
function readConfirmResponse(data) {
  const primary = data.primary_order || data.unallocated_order || null;
  const soNumber =
    (primary && (primary.order_id || primary.so_number || primary.id)) ||
    data.so_number ||
    data.soNumber ||
    data.order_number ||
    data.orderNumber ||
    data.id ||
    null;
  if (!soNumber) {
    // Say what actually came back, so the next surprise takes minutes and not
    // a week of customers being told their orders failed.
    throw new Error(
      'Dealer Portal confirm returned no order number; response keys: ' + Object.keys(data || {}).join(',')
    );
  }
  const extra = data.unallocated_order && primary !== data.unallocated_order ? data.unallocated_order.order_id : null;
  // What the portal actually took, part by part, across both orders - so the
  // customer is never told a part is ordered when it is not. null when the
  // response carries no lines (then nothing is claimed either way).
  const orderLines = (o) => (o && Array.isArray(o.lines) ? o.lines : null);
  const took = [orderLines(data.primary_order), orderLines(data.unallocated_order && data.unallocated_order !== data.primary_order ? data.unallocated_order : null)];
  let portalLines = null;
  if (took.some(Boolean)) {
    portalLines = [];
    for (const [i, ls] of took.entries()) {
      for (const l of ls || []) {
        const disc = l.item_discount_per != null ? l.item_discount_per : l.discount_percent;
        portalLines.push({
          partNo: String(l.part_no || ''),
          qty: Number(l.final_quantity) || Number(l.quantity) || Number(l.requested_qty) || 0,
          onOrder: i === 1,
          // What the portal KEPT, so a discount it dropped is seen (confirm()).
          discountPercent: disc != null && disc !== '' ? Number(disc) : null,
        });
      }
    }
  }
  return {
    soNumber: String(soNumber),
    unallocatedOrderId: extra || null,
    portalLines,
    odooSyncStatus: data.odoo_sync_status || null,
    // Odoo's own SO number (portal 570 -> Odoo 235917) - what the ERP SO PDF
    // is fetched by. Often not there yet at punch time; soPdf() looks it up.
    odooSoName: (primary && primary.odoo_so_name) || data.odoo_so_name || null,
    unallocatedSoName: (extra && data.unallocated_order.odoo_so_name) || null,
  };
}

// ------------------------------------------------------------------ helpers

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function same(a, b) {
  return norm(a) && norm(a) === norm(b);
}
function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function norm(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

// One requested line + DP's answer -> the shape the rest of the app uses.
function normaliseLine(line, info) {
  const qty = Number(line.qty) || 1;
  const available = info.available || 0;
  const best = (info.vendors || [])[0] || null;
  const price = info.price || (best && best.price) || null;
  const mrp = info.mrp || (best && best.mrp) || null;

  if (available <= 0) {
    // CRITICAL DISTINCTION:
    //   known: false -> the portal does not know this part at all. A human
    //                   must identify it, and we learn the answer forever.
    //   known: true  -> the part exists, stock is zero. No human needed;
    //                   founder's answer is "on order, ETA = 7 days".
    return {
      item: info.name || line.item,
      partNo: info.partNo,
      qty,
      source: info.known ? 'unavailable' : 'unidentified',
      available: 0,
      vendors: [],
      price,
      mrp,
      // Founder's line: "ye order pe laga hua hai, abhi nahi hai, but aa
      // jayega 1 hafte mein. Aap confirm karo to aapke liye rok deta hun."
      eta: `on order — ETA = ${config.onOrderEtaDays} days`,
    };
  }
  const partial = available < qty;
  return {
    _raw: info.raw || null,
    item: info.name || line.item,
    partNo: info.partNo,
    qty,
    source: 'portal',
    available,
    partial,
    vendors: info.vendors || [],
    vendorName: best ? best.name : null,
    price,
    mrp,
    eta: partial ? `only ${available} available` : 'available',
  };
}

// --------------------------------------------------------------- mock mode

// data/mock-stock.json: [{ part_no, name, quantity, price, mrp }]
let mockCache = null;
function mockStock() {
  if (mockCache) return mockCache;
  try {
    const fs = require('fs');
    const path = require('path');
    mockCache = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'mock-stock.json'), 'utf-8'));
  } catch {
    mockCache = [];
  }
  return mockCache;
}
function setMockStock(rows) {
  mockCache = Array.isArray(rows) ? rows : [];
  return mockCache.length;
}

// Customers for the salesman flow in tests: the mock has no customer list.
let mockCustomers = [];
// Cheques for tests: { balance: { <accountId>: pdc-balance row }, cheques: [pdc-management items] }.
let mockPdc = { balance: {}, cheques: [] };
function setMockPdc(v) {
  mockPdc = { balance: (v && v.balance) || {}, cheques: (v && v.cheques) || [] };
}
function setMockCustomers(rows) {
  mockCustomers = Array.isArray(rows) ? rows : [];
  return mockCustomers.length;
}

// The mock's version of commercial-analyze: the same four statuses and the
// same money fields, so the tests exercise the real mapping. A flat 12% is
// what Kalra Motors actually carries on the live portal.
function mockCommercial(lines) {
  const MOCK_DISCOUNT = 12;
  const MOCK_TAX = 18;
  return lines.map((line) => {
    const want = norm(line.partNo || line.item);
    const row = mockStock().find((r) => norm(r.part_no) === want || norm(r.name) === want) || null;
    const qty = Number(line.qty) || 1;
    const have = row ? Number(row.quantity) || 0 : 0;
    const allocated = Math.min(have, qty);
    const mrp = row ? Number(row.mrp) || Number(row.price) || 0 : 0;
    const rate = Math.round(mrp * (1 - MOCK_DISCOUNT / 100) * 100) / 100;
    const out = normaliseLine(line, {
      name: null,
      partNo: row ? row.part_no : line.partNo || line.item,
      available: allocated,
      known: Boolean(row),
      vendors: allocated
        ? [{ name: row.vendor || 'Dealer 23', dealerId: 23, qty: allocated, price: rate, mrp, tatDays: 1, interbranch: false }]
        : [],
      price: rate || null,
      mrp: mrp || null,
      // A mock row with a `cost` carries it the way the portal does: as the
      // allocation's base_price (core/lossBilling).
      raw: row && row.cost && allocated ? { part_no: row.part_no, mrp, price: rate, allocations: [{ dealer_id: 23, dealer_name: row.vendor || 'Dealer 23', qty: allocated, price: rate, mrp, base_price: Number(row.cost) }] } : null,
    });
    out.rate = rate || null;
    out.mrp = mrp || null;
    out.discountPercent = row ? MOCK_DISCOUNT : null;
    out.taxPercent = row ? MOCK_TAX : null;
    out.hsn = row ? '84212300' : null;
    out.partName = row ? row.name || null : null;
    out.portalStatus = !row ? 'Invalid Part No' : allocated >= qty ? 'Available' : allocated ? 'Partially Available' : 'Not Available';
    out.shortfall = Math.max(0, qty - allocated);
    out.tatDays = allocated ? 1 : null;
    out.commercial = true;
    return out;
  });
}

function mockAnalyze(lines) {
  return lines.map((line) => {
    const key = line.partNo || line.item;
    const row =
      mockStock().find((r) => same(r.part_no, key)) ||
      mockStock().find((r) => {
        const a = String(r.name || '').toLowerCase();
        const b = String(key).toLowerCase();
        return a && b && (a === b || a.includes(b) || b.includes(a));
      });
    if (!row) return normaliseLine(line, { known: false, available: 0, vendors: [], partNo: key });
    const qty = num(row.quantity);
    // The catalogue's name, carried the way the live portal's part_name is.
    return { partName: row.part_name || row.name || null, ...normaliseLine(line, {
      known: true,
      available: qty,
      vendors: qty > 0 ? [{ name: row.vendor || 'Portal', qty, price: num(row.price), mrp: num(row.mrp), tatDays: 0 }] : [],
      price: num(row.price),
      mrp: num(row.mrp),
      partNo: row.part_no || key,
      name: row.name || line.item,
    }) };
  });
}

// ------------------------------------------------------------------- public

// A WAREHOUSE STOCK FILE named in the warehouse's stock mail (core/stockLists; founder, 28 Nov): the row's
// "Integration API" link, read with the admin login and the Cloudflare service token. Only that one path on the
// portal's own host is read — never a link to anywhere else. -> the file's text
async function stockFile(url) {
  const u = new URL(String(url || ''));
  let home = null;
  try { home = new URL(dp.baseUrl).origin; } catch (_) { /* no portal set: nothing is read */ }
  if (!home || u.origin !== home || !u.pathname.startsWith('/api/v1/stock/warehouse-stocks/download/')) throw new Error('not a portal stock file link');
  await ensureToken('admin');
  const res = await fetch(u.href, { headers: { Authorization: 'Bearer ' + sessions.admin.token, ...cfHeaders() }, signal: AbortSignal.timeout(Math.max(dp.timeoutMs, 120000)) });
  if (!res.ok) throw new Error('stock file: HTTP ' + res.status);
  const text = await res.text();
  if (/^\s*</.test(text)) throw new Error('stock file: a page, not the file');
  return text;
}

module.exports = {
  stockFile,
  enabled,
  get isMock() {
    return isMock();
  },
  // Whose portal login an order from this number is punched on:
  // { username } for an agent who has his own, null for everyone else.
  loginFor: (phone) => {
    const l = staffLoginFor(phone);
    return l ? { username: l.username, userId: l.userId || null } : null;
  },
  _punchIdentity: (order) => punchIdentity(order),
  _brake: brake,
  _api: (...a) => api(...a),
  // THE PORTAL IS BACK: stock checks go again at once (core/portalQueue, on its down -> up; founder, 5 Dec).
  liftBrake: () => {
    if (brake.step >= 0 || brake.fails) brakeAnswer();
  },
  brakeOn: () => brakeOn(),
  _analyzeCall: (urlPath, body) => analyzeCall(urlPath, body),
  _setAnalyzeApi: (fn) => { analyzeApi = fn || ((urlPath, body, as) => api('POST', urlPath, body, true, as || 'sales')); },
  _asActor: (fallback, fn) => asActor(fallback, fn),
  setMockStock,
  setMockCustomers,
  setMockPdc,
  // The portal's ETA record for a part (GET /eta-mapping): the rows of the
  // purchase orders it is coming in on, newest first. [] when none.
  async etaMapping(partNo) {
    if (isMock()) return mockEta.get(String(partNo).toUpperCase()) || [];
    const rows = await api('GET', `/eta-mapping?partNo=${encodeURIComponent(partNo)}&limit=20`);
    return Array.isArray(rows) ? rows : (rows && (rows.items || rows.data)) || [];
  },
  _setMockEta: (partNo, rows) => mockEta.set(String(partNo).toUpperCase(), rows || []),
  _setMockDuplicates: (rows) => { mockDuplicates = rows || []; },
  // Pulled at boot so the first customer who types a GSTIN is not the
  // one who finds out it takes 84 seconds.
  forgetStaffLogin,
  _punchIdentity: punchIdentity,
  _unstyledPdf: unstyledPdf,
  _setSoRestyleWaits: (ms) => { SO_RESTYLE_WAITS_MS = ms; },
  _setUsers: (rows) => { portalUsers = { at: Date.now(), rows, loading: null }; },
  _homeAllocations: homeAllocations,
  _toHomeBranch: toHomeBranch,
  // The portal's valid sales-agent logins as last read (null before the
  // first read, which this starts) — to warn about a mistyped username.
  // The portal's users ({ id, username, type, phone, active }); `fresh` reads them again now (the agents' Sync button).
  portalUsers: async ({ fresh = false } = {}) => {
    if (fresh && !portalUsers.loading) portalUsers.at = 0;
    return allUsers();
  },
  salesAgentLogins: () => {
    if (!repOptions.list && !isMock()) salesAgentOptions().catch(() => {});
    return repOptions.list;
  },
  warmGstIndex: () => (isMock() ? Promise.resolve(null) : gstIndex.refresh()),
  accountIdForDealer,
  _setMockAccountOfDealer: (pairs) => { mockAccountOfDealer.clear(); for (const [d, a] of pairs || []) mockAccountOfDealer.set(Number(d), a == null ? null : Number(a)); },
  // At an approval: the GSTIN asked about the portal itself — the index rebuilt now when it is not fresh (the portal
  // answers in seconds), else the list as it is. -> { dup, name } | { dup: null } (could not check)
  async gstTakenNow(gstNo) {
    const g = String(gstNo || '').toUpperCase();
    if (!g) return { dup: false };
    if (isMock()) {
      const d = mockDuplicates.find((x) => String(x.gstNo || '').toUpperCase() === g);
      return d ? { dup: true, name: d.name || null, vendor: !!d.vendor } : { dup: false };
    }
    let idx = gstIndex.ready();
    if (!idx) idx = await Promise.race([gstIndex.refresh(), new Promise((r) => setTimeout(() => r(null), 60000))]).catch(() => null);
    if (!idx) {
      const old = gstIndex.lastGood();
      const hit = old && old.map.get(g);
      return hit ? { dup: true, name: hit, fromSavedList: old.at, vendor: !!(old.vendors && old.vendors.has(g)) } : { dup: null };
    }
    const hit = idx.get(g);
    return hit ? { dup: true, name: hit, vendor: gstIndex.vendors.has(g) } : { dup: false };
  },
  // Is this GSTIN one of our vendors' (not a customer's), as the last list read says? Never waits: false when unknown.
  gstIsVendor(gstNo) {
    const g = String(gstNo || '').toUpperCase();
    if (!g) return false;
    if (isMock()) return !!mockDuplicates.find((d) => d.vendor && String(d.gstNo || '').toUpperCase() === g);
    if (gstIndex.map) return gstIndex.vendors.has(g);
    const old = gstIndex.lastGood();
    return !!(old && old.vendors && old.vendors.has(g));
  },
  _setGstIndex: (pairs) => { gstIndex.map = new Map(pairs || []); gstIndex.at = Date.now(); },
  _setMockOrderLines: (id, lines) => mockOrderLines.set(String(id), lines),
  _setMockCredit: (v) => { mockCredit = v; },
  _setMockOrderHistory: (v) => { mockHistory = v; },
  _setMockLookups: (v) => { mockLookups = v || {}; },
  _setMockUser: (mobile, user) => { mockUsers.set(String(mobile).replace(/[^0-9]/g, "").slice(-10), user); },
  // exported so token renewal can be exercised without waiting eight hours
  _sessions: () => sessions,
  // exported so the response shape can be tested without a live portal
  _readConfirmResponse: readConfirmResponse,
  _partBody: partBody,
  // exported so the punch body can be checked without punching anything
  _confirmBody: buildConfirmRequest,
  _discountForPunch: (order) => discountForPunch(order),
  // exported so the punch body can be asserted without punching anything

  // Create a customer account from an approved Data Entry request.
  //
  // The portal has TWO doors for this and they mean different things:
  //   users/customer/create                     -> the account exists now
  //   finance/approval-requests/customer-creation -> queued for someone to approve
  // The email these come from has ALREADY been approved by a human
  // (arun.sharma@cartrends.in in the sample), so the direct create is the
  // honest match — routing an approved request back into an approval queue
  // would just move the typing, not remove it.
  //
  // Never throws past the caller: a failed creation must be reported, not
  // retried blindly, because a half-succeeded retry makes duplicate accounts.
  // Is this login already someone's on the portal? (core/dataEntryRequests
  // usernameCandidates — a taken one is skipped before the create.)
  async usernameTaken(username) {
    if (isMock()) return false;
    return Boolean(await userIdForLogin(username).catch(() => null));
  },
  async createCustomer(fields, { asApprovalRequest = false } = {}) {
    // Credit days are 1 for every customer account (core/creditTerms); a
    // request's "credit period" becomes its collection days.
    fields = require('../core/creditTerms').lock(fields);
    // "Jammu & Kashmir" makes the portal fail (15 Oct, WA-MV8D51SN: 502 until
    // it was written "Jammu and Kashmir"); a state is sent with "and".
    if (fields.state) fields = { ...fields, state: String(fields.state).replace(/\s*&\s*/g, ' and ') };
    // "New Delhi" is not a state on the portal either (17–19 Oct, WA-MVCDKX6G
    // Amit Auto Service Centre: 502 on every try for two days); it is "Delhi".
    if (/^\s*(new delhi|nct( of)? delhi|delhi ncr|ncr)\s*$/i.test(String(fields.state || ''))) fields = { ...fields, state: 'Delhi' };
    if (isMock()) return { mock: true, accountId: 'MOCK-CUST-1', username: fields.username, creditDays: fields.creditDays, collectionDays: fields.collectionDays };
    const body = {
      name: fields.name,
      phone: fields.phone,
      username: fields.username,
      password: fields.password,
      ...(fields.email ? { email: fields.email } : {}),
      ...(fields.gstNo ? { gst_no: fields.gstNo } : {}),
      ...(fields.address ? { address: fields.address } : {}),
      ...(fields.creditDays != null ? { credit_days: fields.creditDays } : {}),
      ...(fields.creditLimit != null ? { credit_limit: fields.creditLimit } : {}),
      ...(fields.collectionDays != null ? { collection_days: fields.collectionDays } : {}),
      ...(fields.category ? { dealer_category: fields.category } : {}),
      ...(fields.branchId ? { home_branch_dealer_id: fields.branchId } : {}),
      // The API defaults this to 'dealer' for a customer account, which is
      // the wrong role. Sent explicitly.
      ...(fields.userType ? { user_type: fields.userType } : {}),
      ...(fields.alsoVendor ? { also_add_as_vendor: true } : {}),
      // WHO opened this account. Anik, 12 Sep, about sales orders: "baad
      // mein main dekh paun kis agent ne kitna kiya" — the same question
      // gets asked about accounts, and an account opened by an agent is
      // that agent's. A customer who registered themselves has no agent,
      // and the field is left off rather than filled with their own name.
      // FIELD NAMES ARE THE PORTAL'S, checked against its own OpenAPI
      // schema (CustomerCreateSchema) on 22 Sep — not guessed. Several of
      // the obvious spellings are wrong there: it is state_name not state,
      // pin_code not pincode, primary_contact_person not contact_person,
      // and destination_latitude not latitude.
      // The portal checks it against its LOGINS (12 Oct, live: WA-MV3SKQJH
      // refused — "Sales representative login 'Rajeev' is not an active
      // Portal user"; his login is rajeev_sales). salesRepLogin finds the
      // login; none found, the field is left off so the account is still made
      // (its agent is set by the agent mapping after).
      ...(await salesRepLogin(fields.createdByPhone, fields.createdByName).then((u) => (u ? { sales_representative_name: u } : {}))),
      ...(fields.createdByEmail ? { sales_representative_email: fields.createdByEmail } : {}),
      ...(fields.contactPerson ? { primary_contact_person: fields.contactPerson } : {}),
      ...(fields.businessType ? { business_type: fields.businessType } : {}),
      ...(fields.city ? { city: fields.city } : {}),
      ...(fields.state ? { state_name: fields.state } : {}),
      ...(fields.pin ? { pin_code: fields.pin } : {}),
      ...(fields.panNo ? { pan_no: fields.panNo } : {}),
      ...(fields.lat != null ? { destination_latitude: fields.lat, destination_longitude: fields.lng } : {}),
      // The schema has NO field for the contact person's phone. Rather
      // than drop a number the customer was asked for, it rides along in
      // remarks, which is where the data team looks for anything the form
      // had no box for.
      ...(remarksWith(fields) ? { remarks: remarksWith(fields) } : {}),
    };
    // The two schemas spell the same thing differently: the direct create
    // takes business_type (set above), the approval-request one dealer_type.
    if (asApprovalRequest && fields.businessType) {
      delete body.business_type;
      body.dealer_type = fields.businessType;
    }

    const path = asApprovalRequest
      ? '/finance/approval-requests/customer-creation'
      : '/users/customer/create';
    // NEVER WAITS FOR EVER (18 Dec, live, WA-MXRI18YG DELTA INDUSTRIES: the portal made the account in a second, its
    // answer was never read to the end, and the approval hung). Cut off as a timeout; customerBot then looks whether
    // the account is there.
    const data = await slotDeadline(api('POST', path, body, true, 'admin'), 'customer create', dp.timeoutMs);
    store.log('portal', `customer created: "${fields.name}" (${fields.username})`);
    return {
      accountId: data.account_id || data.id || data.dealer_id || null,
      requestNumber: data.request_number || null,
      username: fields.username,
      raw: data,
    };
  },

  // Add a part to the catalogue, from an approved Inventory Creation request.
  //
  // create-part carries `mrp`; the part UPDATE endpoint does not. That is why
  // an MRP CHANGE cannot go through here — re-creating an existing part to
  // move its price would overwrite the rest of the record, and the request
  // mails themselves say "Affects Active Orders: Yes". Those stay manual.
  async createPart(fields) {
    if (isMock()) return { mock: true, partNo: fields.partNo };
    const body = partBody(fields);
    const data = await api('POST', '/parts/create-part', body, true, 'admin');
    store.log('portal', `part created: ${body.part_no} (${body.brand})`);
    return { partNo: body.part_no, raw: data };
  },

  // DISCOUNT RULES - what the portal's "Create Discount Rule" screen writes.
  // A new account's discount is set up here by the agent who opened it, and
  // only created once the account itself is approved (core/discountSetup).
  async listDiscountRules() {
    if (isMock()) return mockDiscountRules.slice();
    const data = await api('GET', '/discount-rules/', null, true, 'admin');
    return Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || [];
  },
  // `opts.by`: the mobile of the agent who set it up. THE PORTAL NAMES WHO
  // CREATED A RULE FROM THE LOGIN THAT SENT IT (requested_by — DiscountRuleCreate
  // has no field for it), so a rule from an agent whose own login we hold is
  // created on that login (founder, 8 Oct: "if discount created by ronak then
  // why it say discount created by admin_bot ... i want agent name"). Refused
  // there (no permission) -> the admin login, as before.
  async createDiscountRule(body, opts = {}) {
    if (isMock()) {
      const rule = { id: mockDiscountRules.length + 1, ...body, ...(staffLoginFor(opts.by) ? { requested_by_username: staffLoginFor(opts.by).username } : {}) };
      mockDiscountRules.push(rule);
      return rule;
    }
    await assertRuleDealer(body);
    const login = staffLoginFor(opts.by);
    let data = null;
    if (login) {
      try {
        data = await api('POST', '/discount-rules/', body, true, punchAs(opts.by));
        store.log('portal', `discount rule created on ${login.username}'s own login`);
      } catch (e) {
        // A refusal, or HIS LOGIN ITSELF failing (16 Oct, live: DSC-IWO6 —
        // "login failed (staff:jagdish_sales): HTTP 401" went to Arun Sir and
        // nothing was created): the admin login does it.
        if (!(e && ([401, 403].includes(e.status) || /login failed|HTTP 401/i.test(String(e.message || ''))))) throw e;
        store.log('portal', `${login.username}'s login may not create discount rules (HTTP ${e.status}) — created on the admin login`);
        data = null;
      }
    }
    if (!data) data = await api('POST', '/discount-rules/', body, true, 'admin');
    forgetDiscountRules();
    store.log('portal', `discount rule created: "${body.rule_name || ''}" (${body.rule_type}, ${body.discount_value}${body.discount_mode === 'percent' ? '%' : ''})`);
    return data;
  },
  // A PART'S DISCOUNT FOR EVERY CUSTOMER (core/bulkRules, the dashboard's Bulk discount): dealer_id null, as the
  // portal's price-sheet rules are. No customer to check (assertRuleDealer) — only an ITEM rule with no dealer is let
  // through here.
  async createAllCustomerRule(body) {
    if (!body || String(body.rule_type).toUpperCase() !== 'ITEM' || body.dealer_id != null || !body.part_no) throw new Error('refused: an all-customer rule is an ITEM rule on a part, with no dealer');
    if (isMock()) {
      const rule = { id: mockDiscountRules.length + 1, rule_id: mockDiscountRules.length + 1, ...body };
      mockDiscountRules.push(rule);
      return rule;
    }
    const data = await api('POST', '/discount-rules/', body, false, 'admin');
    forgetDiscountRules();
    store.log('portal', `all-customer discount rule created: "${body.rule_name || ''}" (${body.part_no} ${body.discount_value}%)`);
    return data;
  },
  // A rule that exists, changed: only the fields sent are touched.
  async updateDiscountRule(ruleId, body) {
    if (isMock()) {
      const r = mockDiscountRules.find((x) => x.id === ruleId || x.rule_id === ruleId);
      if (!r) throw Object.assign(new Error('rule ' + ruleId + ' not found'), { status: 404 });
      // As the portal does (8 Oct, live: rule 3855, REJECTED, came back
      // PENDING after a PUT): any change goes back to the Super Admin.
      Object.assign(r, body, { approval_status: 'PENDING' });
      return r;
    }
    // Moving a rule to another dealer is checked like a new one.
    if (body.rule_metadata && body.rule_metadata.odoo_partner_id) await assertRuleDealer(body);
    const data = await api('PUT', '/discount-rules/' + encodeURIComponent(ruleId), body, true, 'admin');
    forgetDiscountRules();
    store.log('portal', `discount rule ${ruleId} updated: ${JSON.stringify(body).slice(0, 120)}`);
    return data;
  },
  // A rule the portal is holding as PENDING, approved there too. The Sales
  // Head has already said yes on WhatsApp ("OK DSC-…"); without this the rule
  // would sit in the portal's own queue and never apply. `action` is a query
  // parameter the spec does not enumerate, so the spellings are tried in turn.
  async reviewDiscountRule(ruleId, decision = 'approve') {
    if (isMock()) {
      const r = mockDiscountRules.find((x) => x.id === ruleId || x.rule_id === ruleId);
      if (r) r.approval_status = decision === 'approve' ? 'APPROVED' : 'REJECTED';
      return r;
    }
    // "Only Super Admins can review requests." (403, 28 Sep, live, rule 2873)
    // - the bot's admin login never can. The approver login is a Super Admin
    // (config.dealerPortal.approverUsername), used for this call and nothing
    // else, so the Sales Head's "OK DSC-…" puts the rule live at once.
    const as = hasApprover() ? 'approver' : 'admin';
    // AS THE PORTAL'S OWN PAGE DOES IT (found 28 Nov in its website code: review?action=APPROVE | REJECT, body {}).
    // "approve" in small letters was answered without an error and changed nothing (live, rule 6191, DSC-BRVJ: told
    // "live", still PENDING). So the rule is read back after each try: only the portal's own status says it is done.
    const tries = decision === 'approve' ? ['APPROVE', 'approve', 'APPROVED'] : ['REJECT', 'reject', 'REJECTED'];
    const want = decision === 'approve' ? 'APPROVED' : 'REJECTED';
    let last;
    for (const action of tries) {
      try {
        const data = await api('POST', `/discount-rules/${encodeURIComponent(ruleId)}/review?action=${action}`, {}, true, as);
        forgetDiscountRules();
        const now = await module.exports.listDiscountRules().then((rows) => rows.find((r) => String(r.rule_id || r.id) === String(ruleId))).catch(() => null);
        const status = String((now && now.approval_status) || (data && data.approval_status) || '').toUpperCase();
        store.log('portal', `discount rule ${ruleId} review ${action} (as ${as}) -> ${status || 'status unknown'}`);
        if (status === want) return { ...(data || {}), ...(now || {}), approval_status: status };
        last = Object.assign(new Error(`the portal still shows rule ${ruleId} as ${status || 'unknown'}`), { status: 0, stillStatus: status || null });
      } catch (e) {
        last = e;
        if (e && e.status && e.status !== 400 && e.status !== 422) break;
      }
    }
    if (last && last.status === 403) {
      last.superAdminNeeded = true;
      if (!hasApprover()) last.message += ' — set DEALER_PORTAL_APPROVER_USERNAME / _PASSWORD to a Super Admin login on the portal';
    }
    throw last;
  },
  // A rule just written, put through to APPROVED - which is what makes it
  // apply at order punch. -> { approved: true } | { approved: false, why, superAdminNeeded }
  async approveDiscountRule(rule) {
    const id = rule && (rule.rule_id || rule.id);
    const status = String((rule && rule.approval_status) || '').toUpperCase();
    if (!id || status === 'APPROVED') return { approved: true };
    try {
      const done = await module.exports.reviewDiscountRule(id, 'approve');
      // Only what the portal shows: no status is not APPROVED.
      const now = String((done && done.approval_status) || 'UNKNOWN').toUpperCase();
      return now === 'APPROVED' ? { approved: true } : { approved: false, why: 'the portal still has it ' + now };
    } catch (e) {
      return { approved: false, superAdminNeeded: Boolean(e && e.superAdminNeeded), why: String((e && e.message) || e).slice(0, 300) };
    }
  },
  // One ACCOUNT, as the portal keeps it (the dashboard's customer profile).
  async account(accountId) {
    const id = Number(accountId);
    if (!id) return null;
    if (isMock()) return mockCustomers.find((x) => Number(x.id) === id) || null;
    const a = await api('GET', '/accounts/' + id, null, true, 'admin');
    return (a && (a.data || a)) || null;
  },
  // An ACCOUNT's own mobile, for telling the customer about something done on
  // their account (a discount approved). null when the portal has none.
  async accountPhone(accountId) {
    const id = Number(accountId);
    if (!id) return null;
    if (isMock()) {
      const r = mockCustomers.find((x) => Number(x.id) === id);
      return (r && (r.phone || r.mobile)) || null;
    }
    const a = await api('GET', '/accounts/' + id, null, true, 'admin');
    const raw = (a && (a.phone || a.mobile)) || null;
    const ten = String(raw || '').replace(/\D/g, '').slice(-10);
    return ten.length === 10 ? '91' + ten : null;
  },
  // The customer's discounts that apply today (core/discountSetup.activeRules),
  // from the same five-minute copy of the rules the prices use.
  // Takes the customer's ACCOUNT id (every caller has one); rules are
  // matched on the account's DEALER id (portalContracts).
  async activeDiscounts(accountId) {
    if (!accountId) return [];
    const { dealerId } = await dealerIdForAccount(accountId);
    if (!dealerId) return [];
    const rules = isMock() ? mockDiscountRules.slice() : await discountRules();
    return require('../core/discountSetup').activeRules(rules, dealerId);
  },
  dealerIdForAccount,
  _setMockDealerFor: (accountId, result) => mockDealerOf.set(Number(accountId), result),
  _resetDealerCache: () => { acctDealer.clear(); mockDealerOf.clear(); },
  _oneShop: oneShop,
  _setMockDiscountRules: (list) => {
    mockDiscountRules.length = 0;
    for (const r of list || []) mockDiscountRules.push(r);
  },
  // The brands the product master knows, so "cartrend" is written as the
  // portal writes it before a rule is made against it.
  async listBrands(q) {
    if (isMock()) return mockBrands.filter((b) => !q || b.toLowerCase().includes(String(q).toLowerCase()));
    const data = await api('GET', `/parts/brands?q=${encodeURIComponent(q || '')}&limit=20`);
    const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.brands)) || [];
    return rows.map((r) => (typeof r === 'string' ? r : r.brand || r.name || r.value)).filter(Boolean);
  },
  _setMockBrands: (list) => {
    mockBrands = list || [];
  },

  // Vendor accounts. Same shape as a customer except the name field is called
  // vendor_name and the cross-link runs the other way — a real difference, and
  // routing a VEND- request through createCustomer would have quietly made the
  // wrong kind of account under the right name.
  async createVendor(fields) {
    if (isMock()) return { mock: true, accountId: 'MOCK-VEND-1', username: fields.username };
    const body = {
      vendor_name: fields.name,
      phone: fields.phone,
      username: fields.username,
      password: fields.password,
      ...(fields.email ? { email: fields.email } : {}),
      ...(fields.gstNo ? { gst_no: fields.gstNo } : {}),
      ...(fields.address ? { address: fields.address } : {}),
      ...(fields.creditDays != null ? { credit_days: fields.creditDays } : {}),
      ...(fields.creditLimit != null ? { credit_limit: fields.creditLimit } : {}),
      ...(fields.category ? { dealer_category: fields.category } : {}),
      ...(fields.userType ? { user_type: fields.userType } : {}),
      ...(fields.alsoCustomer ? { also_add_as_customer: true } : {}),
    };
    const data = await api('POST', '/users/vendor/create', body, true, 'admin');
    store.log('portal', `vendor created: "${fields.name}" (${fields.username})`);
    return { accountId: data.account_id || data.id || data.dealer_id || null, username: fields.username, raw: data };
  },

  // Find parts by NAME. `analyze` only understands part numbers, so a customer
  // writing "Brake pad - 5" got no answer at all. This is the catalogue search
  // the portal's own UI uses, and unlike analyze it returns PRICE and per-dealer
  // stock. Never throws — a failed search is "no candidates", not an error.
  //
  // "brake pad" alone matches 592 parts, so the caller must handle the case
  // where the customer has to narrow it down. Guessing one would sell them the
  // wrong part for the wrong car.
  async searchByName(query, limit = 6) {
    const q = String(query || '').trim();
    if (!q || isMock()) return { total: 0, top: [] };
    // Brackets and commas are not part of any word: "rear bumper (2018
    // model)" kept "(2018" and "model)" as part words and matched nothing.
    const words = q.replace(/[()[\]{},;:!?"]/g, ' ').split(/\s+/).filter(Boolean);
    try {
      // The portal matches the phrase literally, and part names are written
      // "BRAKE PAD | MAHINDRA SCORPIO | FRONT" — the PART first, the car after.
      // So the words to search on are the part words, and everything else is a
      // filter applied here.
      //
      // Trying only leading words assumed the customer writes the part first
      // ("brake pad scorpio front"), which is how people TYPE. It is not how
      // they SPEAK: "Maruti Suzuki ka bumper chahiye" led with the car, so the
      // search ran on "maruti", matched half the catalogue, and the customer
      // was told to send a part number for a part they had just named
      // (21 Sep, live — three voice notes about a Swift bumper in one chat).
      const partish = require('../core/partish');
      const partWords = words.filter((w) => !partish.isCarWord(w));

      // 22 Sep, live, against the real portal: "Maruti Suzuki Swift Dzire
      // front bumper" came down to "front bumper", which the portal reads as
      // a phrase - 140 rows, a Ciaz garnish and Chevrolet retainers, and not
      // one Dzire bumper. The search is a literal phrase ("bumper dzire" finds
      // nothing), so when a MODEL is named, search the part word alone -
      // "bumper" - and let the model, the position ("front") and the rest
      // narrow it below. That gives 176 rows, every one a Dzire bumper.
      //
      // The same goes for a position with no car: "rear bumper" as a phrase
      // found four Chevrolet Tavera parts; "bumper" narrowed by "rear" finds
      // every rear bumper. So whenever the part word is not the whole of what
      // they said, it is searched on its own first.
      const core = partWords.filter((w) => !partish.isPositionWord(w) && !partish.isFiller(w) && !partish.isYear(w));
      const year = Number(words.find((w) => partish.isYear(w)) || 0);
      const tries = [];
      if (core.length && core.length !== words.length) tries.push(core);

      // Then: the phrase as they said it; the part words alone; then the
      // leading words, shortest last — the old behaviour, still the right
      // answer for "brake pad front" where nothing is a car word.
      tries.push(words);
      if (partWords.length && partWords.length !== words.length) tries.push(partWords);
      for (let n = words.length - 1; n >= 1; n--) tries.push(words.slice(0, n));

      let rows = [];
      let used = words;
      const asked = new Set();
      for (const cand of tries) {
        const phrase = cand.join(' ');
        if (!phrase || asked.has(phrase.toLowerCase())) continue;
        asked.add(phrase.toLowerCase());
        const data = await api('GET', `/search?q=${encodeURIComponent(phrase)}`);
        rows = Array.isArray(data.results) ? data.results : [];
        if (rows.length) {
          used = cand;
          break;
        }
      }

      // Words the customer gave that were not part of the search: "scorpio",
      // "front", "rear", a model name. Applied ONE AT A TIME and kept only
      // when the catalogue actually knows the word — a customer saying
      // "Maruti Suzuki Swift" against names written "MARUTI SWIFT" would
      // otherwise have the whole narrowing thrown away over "suzuki", and get
      // every bumper we sell instead of the Swift ones.
      // Maker and joining words never narrow: "suzuki" would keep only the
      // rows that happen to spell the maker out, and "ka" matches anything.
      const inUse = new Set(used.map((w) => w.toLowerCase()));
      const extra = words
        .map((w) => w.toLowerCase())
        .filter((w) => !inUse.has(w) && !partish.isMaker(w) && !partish.isFiller(w) && !partish.isYear(w));
      for (const w of extra) {
        const narrowed = rows.filter((r) => String(r.partName || '').toLowerCase().includes(w));
        if (narrowed.length) rows = narrowed;
      }
      // A bumper, not a bumper bracket. Names lead with what the part IS
      // ("Bumper| Front Side | Swift..."), so when some rows are exactly what
      // was asked for, the brackets, holders and garnishes that merely
      // mention it go.
      if (core.length) {
        const want = core.join(' ').toLowerCase();
        const exact = rows.filter((r) => String(r.partName || '').split('|')[0].trim().toLowerCase() === want);
        if (exact.length) rows = exact;
      }
      // The model year against the years a part is written for: "(2011-2017)",
      // "(2017+ sedan)". A part that names no year is kept - most do not.
      if (year) {
        const fitsYear = (name) => {
          const s = String(name || '');
          const ranges = [...s.matchAll(/\b(19\d\d|20\d\d)\s*[-–]\s*(19\d\d|20\d\d)\b/g)].map((m) => [Number(m[1]), Number(m[2])]);
          const from = [...s.matchAll(/\b(19\d\d|20\d\d)\s*\+/g)].map((m) => [Number(m[1]), 9999]);
          const all = [...ranges, ...from];
          return !all.length || all.some(([a, b]) => year >= a && year <= b);
        };
        const byYear = rows.filter((r) => fitsYear(r.partName));
        if (byYear.length) rows = byYear;
      }
      const out = rows.map((r) => {
        const dealers = Array.isArray(r.dealers) ? r.dealers : [];
        const qty = dealers.reduce((s, d) => s + (num(d.quantity) || 0), 0);
        const price = dealers.length ? num(dealers[0].price) : null;
        return {
          partNo: r.partNo,
          name: String(r.partName || '').replace(/\s*\|\s*#\S+\s*$/, ''), // drop the trailing "| #PARTNO"
          available: qty,
          price: price || null,
          dealers: dealers.map((d) => ({ dealerId: d.sellerId, name: d.sellerName, qty: num(d.quantity), price: num(d.price) })),
        };
      });
      // In stock first — a customer asking by name wants what they can have.
      out.sort((a, b) => (b.available > 0) - (a.available > 0) || b.available - a.available);
      store.log('portal', `search "${q}" -> ${rows.length} match(es)`);
      return { total: rows.length, top: out.slice(0, limit) };
    } catch (e) {
      store.log('portal', `search "${q}" failed: ${String((e && e.message) || e).slice(0, 120)}`);
      // FAILED, not "no match": callers that care can tell the two apart.
      return { total: 0, top: [], error: String((e && e.message) || e).slice(0, 120) };
    }
  },

  // Ask the portal what is available. Never throws — on failure every line
  // comes back 'unknown' so the bot escalates instead of promising wrongly.
  // WhatsApp number -> portal customer. 404 means "not a customer yet", which
  // is a normal answer, not an error.
  // Customer accounts whose name CONTAINS `name` - the portal matches inside
  // words, so "Anuj" also brings back "Tanuj R"; salesOrder.js narrows it.
  // Each row: id (= the buyer id an SO is punched for), name, address,
  // state_name, group_name (the agent). 0.2 s on the live portal (11 Sep).
  // The full /users/customers/list took 77-80 s and is not used.
  async searchAccounts(name) {
    const q = String(name || '').trim();
    if (!q) return [];
    if (isMock()) {
      const lq = q.toLowerCase();
      return mockCustomers.filter((r) => String(r.name || '').toLowerCase().indexOf(lq) !== -1);
    }
    let data;
    try {
      data = await api('GET', '/accounts/search?customer_name=' + encodeURIComponent(q), null, true, 'sales', ACCOUNT_SEARCH_MS);
    } catch (e) {
      // The portal answers "nobody by that name" with a 404 after ~40 s.
      // Either one - the 404 or our cap running out first - is that answer.
      if (e && (e.status === 404 || /abort|timeout/i.test(String(e.message || e.name || '')))) return [];
      throw e;
    }
    return liveAccounts(Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || []);
  },

  // The portal's credit control for one account: credit_days, collection_days,
  // credit_limit, open invoices, whether billing is blocked and why.
  async creditControl(accountId) {
    if (isMock()) return { account_id: accountId, credit_days: 1, collection_days: 15, credit_limit: 100000, allowed: true };
    return api('GET', '/accounts/' + encodeURIComponent(accountId) + '/credit-control', null, true, 'admin');
  },

  // A customer's HOME BRANCH (Bijwasan 23 / Mansarovar 1078), which decides
  // the warehouse their orders are allocated from. It lives on the ACCOUNT,
  // and the portal's own way to change it is the customer-branch mapping —
  // keyed by AccountId. (/dealers/{id} is a different table: /dealers/8328
  // is another company, not account 8328. Never used for this.)
  // -> { id, name } as the portal has it now, or null.
  // LOSS BILLING FOR APPROVAL ON THE PORTAL (founder, 12 Oct; core/lossPortal).
  // POST /finance/approval-requests — dealer_id: the customer's account,
  // user_id: the user the order is punched as, lines: part_no, part_name,
  // quantity, unit_price. Sales login (the admin one is refused, 10 Oct).
  // `as`: the login it is sent on — the ordering agent's own (founder, 20 Oct:
  // every request showed "By shubhamMaurya", the shared sales login).
  // `orderPayload`: the order itself, as a punch sends it — "Approve & Create
  // Order" on the portal creates it from this (founder, 20 Oct: ORD-1316 was
  // approved and nothing was created; the bot's own punch after it was taken
  // for a new loss).
  async requestLossApproval({ dealerId, userId, reason, remarks, lines, as = 'sales', orderPayload = null }) {
    if (isMock()) return { mock: true, request_number: 'MOCK-LOSS-1', status: 'PENDING', as, withPayload: Boolean(orderPayload) };
    const body = { dealer_id: Number(dealerId), ...(userId ? { user_id: Number(userId) } : {}), reason: reason || 'Loss Billing detected', remarks: remarks || '', lines, ...(orderPayload ? { order_payload: orderPayload } : {}) };
    // WITH THE SLASH (15 Dec, live: ORD-2633 refused 4 times, "Bearer token is required."). Without it the portal answers
    // 307 to http://…/approval-requests/ and a redirect to another scheme drops the Authorization header.
    return api('POST', '/finance/approval-requests/', body, false, as || 'sales');
  },
  // Whose login an order goes on (punchIdentity): { as, userId, actorUserId }.
  async identityFor(order) {
    return punchIdentity(order);
  },
  // The order exactly as a punch sends it (confirm), for a loss request's order_payload.
  async confirmPayload(order) {
    // AN ADVANCE ORDER below cost (customerBot.advanceLoss): the advance
    // booking itself goes with the request, every line (none is in stock).
    if (order && order.advance) {
      const body = advanceBody(advanceOf(order));
      if (isMock()) return { mock: true, lines: body.lines.length };
      const on = await punchIdentity(order);
      if (on.userId) body.user_id = on.userId;
      return body;
    }
    // IN STOCK ONLY, as a punch itself (core/orders confirm). 22 Oct, live,
    // ORD-1354 NOIDA BODY PARTS: the payload carried all 33 lines, 24 with no
    // stock, and "Approve & Create Order" made Order 2784 an advance order.
    const inStock = (l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
    order = { ...order, lines: (order.lines || []).filter(inStock).map((l) => ({ ...l, qty: Math.min(Number(l.qty) || 0, Number(l.available) || 0) })) };
    if (isMock()) return { mock: true, lines: order.lines.length };
    const priced = await discountForPunch(order);
    const on = await punchIdentity(order);
    const body = buildConfirmRequest({ ...priced, punchUserId: on.userId });
    if (on.actorUserId && !body.actor_user_id) body.actor_user_id = Number(on.actorUserId);
    return body;
  },
  // -> { status: 'PENDING' | 'APPROVED' | 'REJECTED', why } for one request, or null.
  async lossApprovalStatus(requestNumber, as = 'sales') {
    if (!requestNumber) return null;
    if (isMock()) return { status: 'PENDING' };
    let row = null;
    for (const login of [...new Set([as || 'sales', 'sales'])]) {
      const data = await api('GET', '/finance/approval-requests/?limit=100', null, true, login).catch(() => null);
      const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.requests)) || [];
      row = rows.find((r) => [r.request_number, r.requestNumber, r.request_id, r.id].some((x) => x != null && String(x) === String(requestNumber)));
      if (row) break;
    }
    if (!row) return null;
    const s = String(row.status || row.approval_status || '').toUpperCase();
    // CANCELLED is its own answer (founder, 12 Nov; live, REQ-20261112-FB1DAF: the portal closed a false loss itself,
    // "System-cancelled: false loss approval …", and made the order; read as "pending" it would have waited forever).
    return { status: /CANCEL|WITHDRAW|VOID/.test(s) ? 'CANCELLED' : /APPROV/.test(s) ? 'APPROVED' : /REJECT|DECLIN/.test(s) ? 'REJECTED' : 'PENDING', why: row.rejection_reason || row.remarks_by_approver || row.reject_reason || (/CANCEL/.test(s) ? row.remarks : null) || null, raw: row };
  },

  // A LOSS REQUEST APPROVED OR REJECTED ON THE PORTAL, AS THE SUPER ADMIN (founder, 28 Nov: "if i give bot super admin
  // login of prateek sir and as prateek sir approve loss billing … using super admin login bot do the task"). Prateek
  // Sir says yes or no on WhatsApp; this is the portal's own button for it: POST /finance/approval-requests/{id}/approve
  // or /reject (found 28 Nov: both answer 405 to a GET, and "Invalid or already processed request" for an unknown id
  // with no body). Only on the approver login — never the sales or admin one. -> the portal's answer; throws.
  async reviewLossRequest(requestNumber, decision = 'approve', reason = '') {
    if (!requestNumber) throw new Error('no request number');
    if (isMock()) return { mock: true, request_id: requestNumber, status: decision === 'approve' ? 'APPROVED' : 'REJECTED' };
    if (!hasApprover()) {
      const e = new Error('no Super Admin login is set for the bot');
      e.superAdminNeeded = true;
      throw e;
    }
    const why = String(reason || '').slice(0, 300);
    // The portal's own page sends {} (found 28 Nov in its website code); a reject keeps the reason beside it.
    const body = decision === 'approve' ? {} : why ? { reason: why, remarks: why, rejection_reason: why } : {};
    const route = `/finance/approval-requests/${encodeURIComponent(requestNumber)}/${decision === 'approve' ? 'approve' : 'reject'}`;
    let data;
    try {
      data = await api('POST', route, body, false, 'approver');
    } catch (e) {
      // A reject whose reason fields the portal will not take (its page sends {}): sent again as the page does.
      if (decision !== 'approve' && e && e.status === 422 && body && Object.keys(body).length) {
        store.log('portal', `loss request ${requestNumber}: reject with a reason refused (422) — sent as the portal page does, {}`);
        data = await api('POST', route, {}, false, 'approver');
      } else throw e;
    }
    store.log('portal', `loss request ${requestNumber}: ${decision} on the portal (as approver)`);
    return data;
  },
  // Every loss request the portal lists (the 100 newest), read on the Super Admin login — for core/portalApprovals'
  // backup read. -> rows | throws
  async pendingLossRequests() {
    if (isMock()) return [];
    const data = await api('GET', '/finance/approval-requests/?limit=100', null, true, hasApprover() ? 'approver' : 'sales');
    return Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.requests)) || [];
  },
  // Is the Super Admin login there, for the loss and discount approvals?
  hasApprover() {
    return hasApprover();
  },

  // The loss request the bot raised for an order, found by the order id in its
  // remarks ("Loss billing on ORD-1270 …") -> its number, or null.
  async lossRequestFor(orderId, as = 'sales') {
    if (isMock() || !orderId) return null;
    for (const login of [...new Set([as || 'sales', 'sales'])]) {
      const data = await api('GET', '/finance/approval-requests/?limit=100', null, true, login).catch(() => null);
      const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.requests)) || [];
      const row = rows.find((r) => String(r.remarks || '').includes(String(orderId)));
      if (row) return String(row.request_number || row.request_id || row.requestNumber || row.id);
    }
    return null;
  },

  // WHOSE CUSTOMER, ON THE PORTAL (10 Oct, live: Bhaskar Automobiles, opened
  // by Ronak, showed "Agent: —"). An account the bot creates gets the agent as
  // its sales representative (AcHead2Name) but NO agent group, and the group
  // ("Agent Amit kumar- 6204992523") is what the agent mapping, the agent-wise
  // reports and the pendency read. Set with the portal's own mapping route.
  // -> the mapping row { id, Name, GroupName, AcHead2Name, … } or null.
  async agentMappingOf(accountId, customerName) {
    if (isMock()) return { id: accountId, Name: customerName, GroupName: '', AcHead2Name: '' };
    const data = await api('GET', '/account/update/customer-agent-mapping?limit=25&q=' + encodeURIComponent(customerName || ''), null, true, 'admin');
    return ((data && data.items) || []).find((x) => Number(x.id) === Number(accountId)) || null;
  },
  // One page of the whole mapping (100 at most — the portal's cap), for the
  // agent-wise customer counts (core/agentCustomers). -> { total, items }
  async agentMappingPage(offset = 0, limit = 100) {
    if (isMock()) return { total: 0, items: [] };
    const data = await api('GET', `/account/update/customer-agent-mapping?limit=${Math.min(100, limit)}&offset=${Math.max(0, offset)}&q=`, null, true, 'admin', 60000);
    return { total: Number(data && data.total) || 0, items: (data && data.items) || [] };
  },
  // "Agent Ronak- 9217030415" — the portal's own form of a group name.
  agentGroupName(agentName, phone) {
    const p = String(phone || '').replace(/\D/g, '').slice(-10);
    return `Agent ${String(agentName || '').trim()}${p ? '- ' + p : ''}`;
  },
  // A CUSTOMER'S AGENT, ASKED OF THE SUPER ADMIN (core/agentChange): the portal's data change request. agentLogin is
  // the agent's portal username ("ronak_sales"). -> the portal's answer.
  async requestAgentChange(accountId, agentLogin, reason) {
    if (isMock()) return { id: 'mock-' + accountId, status: 'PENDING' };
    return api('POST', '/masterpurchase/data-change-requests', { entity_type: 'CUSTOMER_AGENT', record_key: String(accountId), changes: { agent_name: String(agentLogin) }, reason: String(reason || '').slice(0, 300) }, false, 'admin', 30000);
  },
  // A DATA CHANGE REQUEST APPROVED (or rejected) ON THE SUPER ADMIN LOGIN, as the portal's own page does it (found in its
  // website code: POST /masterpurchase/data-change-requests/{id}/review { action, remark }). The caller reads the
  // result back; "approve" spellings are tried in turn as for discount rules. -> the portal's answer; throws.
  async reviewAgentChange(requestId, decision = 'approve', remark = '') {
    if (!requestId) throw new Error('no request id');
    if (isMock()) return { mock: true, status: decision === 'approve' ? 'APPROVED' : 'REJECTED' };
    if (!hasApprover()) {
      const e = new Error('no Super Admin login is set for the bot');
      e.superAdminNeeded = true;
      throw e;
    }
    const tries = decision === 'approve' ? ['APPROVE', 'approve', 'APPROVED'] : ['REJECT', 'reject', 'REJECTED'];
    let last;
    for (const action of tries) {
      try {
        const data = await api('POST', `/masterpurchase/data-change-requests/${encodeURIComponent(requestId)}/review`, { action, remark: String(remark || '').slice(0, 300) }, false, 'approver', 30000);
        store.log('portal', `data change request ${requestId}: review ${action} (as approver)`);
        return { ...(data || {}), _action: action };
      } catch (e) {
        last = e;
        if (!(e && (e.status === 400 || e.status === 422))) break;
      }
    }
    throw last;
  },
  // The data change requests in one status (PENDING / APPROVED / REJECTED). -> [rows]
  async agentChangeRequests(status) {
    if (isMock()) return [];
    const d = await api('GET', '/masterpurchase/data-change-requests?status=' + encodeURIComponent(status), null, true, 'admin', 30000);
    return Array.isArray(d) ? d : (d && (d.items || d.data || d.results || d.requests)) || [];
  },
  // THE GROUP LABEL ("Agent Ronak- 9217030415") and the agent, as the mapping row has them. agent_name is the agent's
  // portal LOGIN (opts.login) — the Agent column — never a display name. On the Super Admin login when it is set: the
  // admin login is refused ("Only Super Admin can manage mapping approvals"; founder, 30 Nov: "fix the group label with
  // super admin login").
  async setAgentGroup(accountId, agentName, phone, opts = {}) {
    const group = this.agentGroupName(agentName, phone);
    if (isMock()) return { ok: true, mock: true, group };
    const as = hasApprover() ? 'approver' : 'admin';
    await api('PATCH', '/account/update/customer-agent-mapping/' + encodeURIComponent(accountId), { agent_name: String(opts.login || agentName).trim(), group_name: group }, true, as);
    store.log('portal', `account ${accountId}: agent group set to "${group}" (agent ${opts.login || agentName}, as ${as})`);
    return { ok: true, group };
  },

  async homeBranchOf(accountId, customerName) {
    if (isMock()) return { id: 23, name: 'BIJWASAN WAREHOUSE' };
    const data = await api('GET', '/account/update/customer-branch-mapping?limit=25&q=' + encodeURIComponent(customerName || ''), null, true, 'admin');
    const row = ((data && data.items) || []).find((x) => Number(x.AccountId) === Number(accountId));
    return row ? { id: Number(row.HomeBranchDealerId), name: row.HomeBranchDealerName || null } : null;
  },
  async setHomeBranch(accountId, customerName, branchId) {
    if (isMock()) return { ok: true, mock: true };
    const names = { 23: 'BIJWASAN WAREHOUSE', 1078: 'MAANSAROVAR WAREHOUSE' };
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const csv = 'AccountId,CustomerName,HomeBranchDealerId,HomeBranchDealerName\r\n' + [accountId, q(customerName), branchId, q(names[branchId] || '')].join(',') + '\r\n';
    await ensureToken('admin');
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'home-branch-' + accountId + '.csv');
    const res = await fetch(dp.baseUrl + '/account/update/customer-branch-mapping/upload', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + sessions.admin.token, ...cfHeaders() },
      body: form,
      signal: AbortSignal.timeout(Math.max(dp.timeoutMs, 60000)),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw Object.assign(new Error('home branch upload HTTP ' + res.status + ' ' + text.slice(0, 200)), { status: res.status });
    const now = await this.homeBranchOf(accountId, customerName).catch(() => null);
    store.log('portal', 'account ' + accountId + ' home branch set to ' + branchId + ' (portal now ' + (now && now.id) + '): ' + text.slice(0, 120));
    return { ok: Boolean(now && now.id === Number(branchId)), now, response: text.slice(0, 300) };
  },

  // A CUSTOMER'S COLLECTION DAYS, changed after the account is open (core/
  // collectionDays — only after Arun Sir's OK). The portal's credit-terms
  // route needs the credit limit and credit days with it: the limit is sent
  // back as it is now, credit days as 1 (core/creditTerms). Read back after,
  // so "changed" is only said when the portal holds it.
  // -> { ok, before, now }
  async setCollectionDays(accountId, days) {
    const n = Math.round(Number(days));
    if (!(n >= 0 && n <= 365)) throw new Error('collection days must be 0 to 365');
    if (isMock()) return { ok: true, mock: true, before: 15, now: n };
    const cc = await this.creditControl(accountId);
    const limit = cc && cc.credit_limit != null ? cc.credit_limit : null;
    if (limit == null) throw new Error('the portal gave no credit limit for account ' + accountId + ', so its terms were not touched');
    await api('PUT', '/accounts/credit-limit/customers/' + encodeURIComponent(accountId), { credit_limit: limit, credit_days: require('../core/creditTerms').CREDIT_DAYS, collection_days: n }, true, 'admin');
    const after = await this.creditControl(accountId).catch(() => null);
    const now = after && after.collection_days != null ? Number(after.collection_days) : null;
    store.log('portal', `account ${accountId}: collection days ${cc.collection_days} -> ${n} (portal now ${now})`);
    return { ok: now === n, before: cc.collection_days != null ? Number(cc.collection_days) : null, now };
  },

  // A customer's details changed on the portal: only the fields sent (name,
  // phone, email, gst_no, address, credit_days, credit_limit, dealer_category).
  async updateCustomer(accountId, fields) {
    // Credit days are never changed (core/creditTerms): 1, whatever was asked.
    if (fields && fields.credit_days != null) fields = { ...fields, credit_days: require('../core/creditTerms').CREDIT_DAYS };
    if (isMock()) return { ok: true, mock: true, fields };
    const data = await api('PUT', '/users/customer/' + encodeURIComponent(accountId) + '/update', fields, true, 'admin');
    store.log('portal', `customer ${accountId} updated: ${JSON.stringify(fields).slice(0, 120)}`);
    return data;
  },

  // The same search, by the customer's MOBILE: a salesman ordering for a
  // customer names them by their phone as often as by their name.
  async searchAccountsByMobile(mobile) {
    const ten = String(mobile || '').replace(/\D/g, '').slice(-10);
    if (ten.length !== 10) return [];
    if (isMock()) return mockCustomers.filter((r) => String(r.phone || r.mobile || '').replace(/\D/g, '').slice(-10) === ten);
    let data;
    try {
      data = await api('GET', '/accounts/search?customer_mobile=' + encodeURIComponent(ten), null, true, 'sales', ACCOUNT_SEARCH_MS);
    } catch (e) {
      if (e && (e.status === 404 || /abort|timeout/i.test(String(e.message || e.name || '')))) return [];
      throw e;
    }
    const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || [];
    // The portal's filter is a "contains"; only the account with this number.
    return liveAccounts(rows.filter((r) => [r.phone, r.mobile].some((p) => String(p || '').replace(/\D/g, '').slice(-10) === ten)));
  },

  // "Confirm SO": the step after the punch. The punch creates the SO with
  // do_status "pending"; this makes it "confirmed", which starts allocation
  // (live orders 11 Sep carry do_confirmed_by / do_confirmed_at). NOT yet
  // exercised against a real order: order punching is still switched off.
  // ON THE LOGIN THAT PUNCHED IT (15 Oct, live, Ronak: SO 2441 and 2445 were
  // punched on ronak_sales's own login, and Confirm SO on the shared one got
  // 403 "You cannot update this order"). `order`: ours, when we have it.
  async confirmSO(orderId, order = null) {
    if (isMock()) {
      store.log('portal', 'MOCK Confirm SO ' + orderId);
      return { ok: true, mock: true };
    }
    const as = order ? (await punchIdentity(order).catch(() => ({ as: 'sales' }))).as : 'sales';
    const data = await api('POST', '/orders/' + encodeURIComponent(orderId) + '/confirm-do', null, true, as);
    store.log('portal', 'Confirm SO ' + orderId + ' done');
    return { ok: true, raw: data };
  },

  // The "ERP SO" PDF: Odoo's own sale-order print, the file the team downloads
  // from the portal after Confirm SO (or later via Track Order -> ERP). The
  // portal fetches it from Odoo for us, so nothing is written to Odoo:
  //   GET /orders/{id}                           -> odoo_so_name (570 -> 235917)
  //   GET /odoo/documents/so/pdf?odoo_ref=<name> -> application/pdf
  // Verified 11 Sep with the bot's own account on order 570: a 100 KB PDF.
  // document_type takes only "so" or "po". null = Odoo has no SO for it yet.
  async soPdf(orderId, odooSoName) {
    if (isMock()) {
      const name = odooSoName || 'MOCK-' + orderId;
      return { name, buffer: Buffer.from('%PDF-1.4\n% mock ERP SO ' + name + '\n', 'latin1') };
    }
    let name = odooSoName;
    if (!name) {
      const o = await api('GET', '/orders/' + encodeURIComponent(orderId));
      name = ((o && o.data) || o || {}).odoo_so_name || null;
    }
    if (!name) return null;
    let buffer = await apiPdf('/odoo/documents/so/pdf?odoo_ref=' + encodeURIComponent(name));
    // PRINTED WITHOUT ITS LAYOUT (founder, 5 Dec; live, 09:23–10:51: Odoo printed SO 238998, 239000, 239001 with no
    // logo, no company header and plain fonts): fetched again, after a pause, before anyone gets it. Still plain after
    // that: sent as it is — the order is right, only its look is not.
    for (let i = 0; i < SO_RESTYLE_WAITS_MS.length && unstyledPdf(buffer); i++) {
      store.log('portal', `SO PDF ${name} came back without its layout — fetched again in ${Math.round(SO_RESTYLE_WAITS_MS[i] / 1000)} s`);
      await new Promise((r) => setTimeout(r, SO_RESTYLE_WAITS_MS[i]));
      buffer = await apiPdf('/odoo/documents/so/pdf?odoo_ref=' + encodeURIComponent(name)).catch(() => buffer);
    }
    if (unstyledPdf(buffer)) store.log('portal', `SO PDF ${name} still without its layout after ${SO_RESTYLE_WAITS_MS.length + 1} tries — sent as it is`);
    // The endpoint reads a bare number as an Odoo ID, not a name: asking
    // it for "632" (a PORTAL order id) came back with another customer's
    // SO 234866 on 12 Sep. A document that does not carry the number we
    // asked for is not this customer's - it is never sent.
    if (!buffer.toString('latin1').includes(String(name))) {
      store.log('portal', 'SO PDF for ' + name + ' came back as a different document - not sent');
      return null;
    }
    return { name: String(name), buffer };
  },

  // Why an account cannot order right now, in the portal own figures.
  //
  // 12 Sep, account 8191: a punch came back 409 "credit control blocked" and
  // it read like the customer owed money. This endpoint said otherwise -
  // balance 0, no pending or overdue bill, 98,311 of the limit free, and the
  // only true flag single_order_blocked: one order (633 / SO 235954) was
  // already open and the account credit term is 1 day. Money and house rule
  // are different things to say to a customer, so they are read, not guessed.
  // orderAmount: the order it is asked for. Without one the portal judges an
  // order of Rs 0, and an advance-only account reads "allowed" (2 Nov, live:
  // Vinod Automobile Reg's card said clear, every real order was refused).
  async creditControl(accountId, orderAmount = 0) {
    const id = String(accountId == null ? '' : accountId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return mockCredit;
    const amount = Number(orderAmount) > 0 ? '?current_order_amount=' + Math.round(Number(orderAmount) * 100) / 100 : '';
    const data = await api('GET', '/accounts/' + id + '/credit-control' + amount);
    return (data && data.data) || data || null;
  },
  // CHEQUES (founder, 29 Sep): a cheque the customer gave is on the portal
  // (read as admin: the sales login gets 403 "Finance verification access is
  // required")
  // the day it is collected, and in Odoo only once it is posted there. These
  // two read the portal's side (core/cheques decides what they mean).
  //
  // What the account owes, with the cheques received and not yet in Odoo
  // (pdc_amount) beside it.
  async pdcBalance(accountId) {
    const id = String(accountId == null ? '' : accountId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return mockPdc.balance[id] || null;
    const data = await api('GET', '/accounts/pdc-balance?account_id=' + id, undefined, true, 'admin');
    return (data && data.data) || data || null;
  },
  // The account's cheques, newest first: number, amount, dates, status
  // (collected / verified / deposited / cleared / bounced).
  async pdcCheques(accountId, { limit = 50 } = {}) {
    const id = String(accountId == null ? '' : accountId).replace(/[^0-9]/g, '');
    if (!id) return [];
    if (isMock()) return mockPdc.cheques.filter((c) => String(c.acc_id) === id);
    const data = await api('GET', `/account-transactions/pdc-management?customer_id=${id}&limit=${limit}&sort_by=posted_date&sort_dir=desc`, undefined, true, 'admin');
    const items = ((data && (data.data || data)) || {}).items || [];
    // Only this account's, whatever the filter matched on.
    return items.filter((c) => String(c.acc_id) === id);
  },
  // Every customer's cheques, newest first, filtered by the portal's own
  // params (status, posted_from …) - for watching for a bounce.
  async pdcChequeList(params = {}) {
    if (isMock()) return mockPdc.cheques.filter((c) => !params.status || c.status === params.status);
    const q = new URLSearchParams({ limit: '200', sort_by: 'posted_date', sort_dir: 'desc', ...params }).toString();
    const data = await api('GET', '/account-transactions/pdc-management?' + q, undefined, true, 'admin');
    return ((data && (data.data || data)) || {}).items || [];
  },
  // One cheque in full - its Odoo payment once it has been posted there.
  async pdcCheque(txnId) {
    const id = String(txnId == null ? '' : txnId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return mockPdc.cheques.find((c) => String(c.txn_id) === id) || null;
    const data = await api('GET', '/account-transactions/pdc/' + id, undefined, true, 'admin');
    return (data && data.data) || data || null;
  },
  // A customer recent orders, for "Kalra ka order kab aayega". The portal
  // matches buyer_search against the buyer NAME, so the caller filters the
  // rows down to the account it actually picked (core/customerLookup).
  // EVERY ORDER ON THE PORTAL, newest few hundred, whoever punched it (core/dayReport). Not sorted by date: callers filter.
  async ordersList(limit = 500) {
    if (isMock()) return [];
    const data = await api('GET', '/orders/?order_status=all&limit=' + encodeURIComponent(limit), null, true, 'sales', 60000);
    return Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.orders)) || [];
  },
  // The portal's users (id, username, displayName, type, phone), read at most every 6 hours.
  async users() {
    if (isMock()) return [];
    return allUsers();
  },

  async recentOrders(name, { limit = 8 } = {}) {
    if (isMock()) {
      if (mockHistory) return mockHistory;
      return [
        { order_id: 512, order_date: '2026-09-09T17:35:53', customer_name: name, status: 'Unallocated', do_status: 'pending', odoo_so_name: '235866', lines: [{ part_no: '16510M65L10' }] },
        { order_id: 486, order_date: '2026-09-09T12:37:14', customer_name: name, status: 'confirmed', do_status: 'confirmed', odoo_so_name: '235843', lines: [{ part_no: '13780M68P01' }, { part_no: '41800M79G00' }] },
      ];
    }
    const data = await api('GET', '/orders/?order_status=all&limit=' + encodeURIComponent(limit) + '&buyer_search=' + encodeURIComponent(name));
    return Array.isArray(data) ? data : (data && (data.items || data.data || data.results || data.orders)) || [];
  },

  // WAS THIS ORDER PUNCHED ALREADY? The portal's API is unreliable: a punch can
  // go through while its answer is lost (core/portalQueue). Before a punch is
  // sent again, the customer's recent orders are read for one made since the
  // first try with the same parts (the portal does not show our order id back).
  // -> its order id, or null.
  async punchedAlready(order, sinceMs) {
    const name = order && order.portalCustomer && order.portalCustomer.name;
    if (!name) return null;
    // ONE PART MAY BE SEVERAL LINES ON THE PORTAL'S ORDER, one per stock lot (3 Nov, live,
    // ORD-1608: order 3299 held 55850M69R01 as 5 + 11, so the order made on approval
    // was "not found", and the approvers were told to create it again). Parts, not lines.
    const partsOf = (list) => [...new Set(list)].sort().join('|');
    const want = partsOf((order.lines || []).filter((l) => Math.min(Number(l.qty) || 0, Number(l.available) || 0) > 0).map((l) => norm(l.partNo || l.item)));
    if (!want) return null;
    // The list is not newest-first (20 Oct: order 2653 came only within 40).
    const rows = await this.recentOrders(name, { limit: 50 });
    // Matched on the same parts since the first try (an order holding only some
    // of them is not this one).
    const hit = rows.find((r) => {
      const at = Date.parse(String(r.order_date || '').replace(/(\.\d{3})\d*$/, '$1') + '+05:30'); // the portal's times are IST, with no zone
      if (!(at >= sinceMs - 2 * 60 * 1000) || /cancel/i.test(`${r.status} ${r.do_status}`)) return false;
      return partsOf((r.lines || []).map((l) => norm(l.part_no))) === want;
    });
    return hit ? String(hit.order_id) : null;
  },

  // The bill for one order, as the portal own PDF. The warehouse endpoint
  // serves the confirmed invoice; before it is billed there is a draft one.
  // Verified 12 Sep on order 486: 97 KB of application/pdf. null = no bill.
  // confirmedOnly: the final bill alone, never the draft — what is sent to a
  // customer by itself once the bill is made (core/orderUpdates).
  async invoicePdf(orderId, { confirmedOnly = false } = {}) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) {
      return id === '999' ? null : Buffer.from('%PDF-1.4' + String.fromCharCode(10) + '% mock bill ' + id + String.fromCharCode(10), 'latin1');
    }
    for (const path of ['/warehouse/orders/' + id + '/confirmed-invoice', ...(confirmedOnly ? [] : ['/warehouse/orders/' + id + '/draft-invoice'])]) {
      try {
        return await apiPdf(path);
      } catch (e) {
        store.log('portal', 'no bill at ' + path + ': ' + String((e && e.message) || e).slice(0, 120));
      }
    }
    return null;
  },

  // One order, by its portal id - used for the bill number and the customer
  // name on the file the desk receives.
  async order(orderId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) {
      return {
        order_id: Number(id),
        customer_name: 'Mock Customer',
        invoice_no: 'CT-TEST-1',
        odoo_so_name: '2359' + id,
        do_status: 'pending',
        lines: mockOrderLines.get(String(id)) || [{ part_no: 'BP-1001', quantity: 1, dealer_id: 23, price: 450, tat_days: 0 }],
      };
    }
    const data = await api('GET', '/orders/' + id);
    return (data && data.data) || data || null;
  },

  // ---- desk lookups (founder, 14 Sep). All read-only GETs, all verified that
  // day to be allowed for the bot's SALES user (see memory portal-api-permissions).

  // Where an order is: delivery mode, transporter, tracker status, invoice,
  // payment status. GET /api/orders/track/{id} - outside /api/v1.
  async trackOrder(orderId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return (mockLookups.track || {})[id] || null;
    const host = dp.baseUrl.replace(/\/api\/v1\/?$/, '');
    return api('GET', host + '/api/orders/track/' + id);
  },

  // EVERY DISPATCH IN ONE CALL (founder, 17 Nov: "if we call api in every 15 min and get all the order status"): the
  // warehouse's full list — status, dispatched_at, delivered_at, transporter, vehicle, invoice_no, POD — read once and
  // kept two minutes, for the order updates, the dispatch row of one order and the signed bill alike.
  async dispatchList({ maxAgeMs = 2 * 60 * 1000 } = {}) {
    if (isMock()) return mockLookups.dispatches || [];
    if (!podDispatches.rows || Date.now() - podDispatches.at > maxAgeMs) {
      const rows = await api('GET', '/warehouse/dispatches');
      podDispatches.rows = Array.isArray(rows) ? rows : (rows && (rows.data || rows.items)) || [];
      podDispatches.at = Date.now();
    }
    return podDispatches.rows;
  },

  // The dispatch row for an order: transporter, dispatched_at, invoice_no, POD.
  async dispatchFor(orderId, sellerId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    const list = await module.exports.dispatchList();
    return list.filter((d) => String(d.order_id) === id && (!sellerId || d.seller_dealer_id == null || String(d.seller_dealer_id) === String(sellerId))).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0] || null;
  },

  // THE SIGNED BILL — the receiving copy (founder, 3 Oct: "Signed copy of bill
  // (recieving of product) should also come if any agent wants for its
  // customer and customer wants for himself"). After delivery the warehouse
  // uploads the customer's signed bill as the dispatch's POD (pod_id; 573 of
  // 893 dispatches had one on 3 Oct), and the portal serves it at
  // GET /warehouse/orders/{order}/pod/{pod} — verified on order 1689: the
  // 22 KB PDF of invoice CT-DL-26-27/3634, signed and marked delivered.
  // -> { found: true, orderId, podId, buffer, mime, filename, uploadedAt,
  //      invoiceNo, outcome } | { found: false, status } (status: where the
  //      order is when it has no POD yet, or null when it was never dispatched)
  async podFor(orderId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return { found: false, status: null };
    if (isMock()) return (mockLookups.pods || {})[id] || { found: false, status: null };
    // The full dispatch list, kept two minutes: a customer asking for three
    // signed bills is not three reads of 900 rows.
    const all = await module.exports.dispatchList();
    const mine = all.filter((d) => String(d.order_id) === id || String(d.parent_order_id) === id);
    const withPod = mine.filter((d) => d.pod_id).sort((a, b) => String(b.pod_uploaded_at || '').localeCompare(String(a.pod_uploaded_at || '')));
    const d = withPod[0];
    if (!d) return { found: false, status: (mine[0] && (mine[0].tracker_status || mine[0].status)) || null };
    await ensureToken('sales');
    const res = await fetch(dp.baseUrl + `/warehouse/orders/${d.order_id}/pod/${d.pod_id}`, {
      headers: { Authorization: 'Bearer ' + sessionFor('sales').token, ...cfHeaders() },
      signal: AbortSignal.timeout(Math.max(dp.timeoutMs, 60000)),
    });
    if (!res.ok) throw new Error(`Dealer Portal GET /warehouse/orders/${d.order_id}/pod/${d.pod_id} -> HTTP ${res.status}`);
    const mime = String(res.headers.get('content-type') || 'application/pdf').split(';')[0];
    const buffer = Buffer.from(await res.arrayBuffer());
    // A signed bill is a PDF or a photo of one; anything else (an error page)
    // is never sent to anyone as if it were the bill.
    const isPdf = buffer.slice(0, 5).toString('latin1') === '%PDF-';
    if (!isPdf && !/^image\//.test(mime)) throw new Error('the POD for order ' + id + ' is not a PDF or an image (' + mime + ')');
    const disp = String(res.headers.get('content-disposition') || '');
    const filename = (disp.match(/filename="?([^";]+)"?/i) || [])[1] || d.pod_original_filename || `Signed bill ${id}.pdf`;
    return { found: true, orderId: d.order_id, podId: d.pod_id, buffer, mime: isPdf ? 'application/pdf' : mime, filename, uploadedAt: d.pod_uploaded_at || null, invoiceNo: d.invoice_no || null, outcome: d.pod_outcome_type || null, customer: d.customer_name || null };
  },

  // Bill made or not: invoice_no, invoice_status, odoo_invoice_state.
  async invoiceStatus(orderId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return (mockLookups.invoiceStatus || {})[id] || null;
    return api('GET', '/warehouse/orders/' + id + '/invoice-status');
  },

  // The delivery challan PDF. null when the warehouse has none for it.
  async challanPdf(orderId) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) return null;
    if (isMock()) return (mockLookups.challans || {})[id] ? Buffer.from('%PDF-1.4\n% mock challan ' + id + '\n', 'latin1') : null;
    try {
      return await apiPdf('/warehouse/orders/' + id + '/challan');
    } catch (e) {
      store.log('portal', 'no challan for order ' + id + ': ' + String((e && e.message) || e).slice(0, 110));
      return null;
    }
  },

  // The shortage list (parts customers asked for that were not there). The
  // portal's `search` did not match customer names on 14 Sep, so the caller
  // filters; this returns every row.
  async shortages() {
    if (isMock()) return mockLookups.shortages || [];
    const rows = await api('GET', '/out-of-stock/', null, true, 'sales', 60000);
    return Array.isArray(rows) ? rows : (rows && (rows.data || rows.items)) || [];
  },

  // One part's purchase orders, sales orders and stock balance.
  async partStatus(partNo) {
    const p = String(partNo || '').trim().toUpperCase();
    if (!p) return null;
    if (isMock()) return (mockLookups.partStatus || {})[p] || null;
    return api('GET', '/masterpurchase/part-status/' + encodeURIComponent(p));
  },

  // Goods on the way in: PO number, supplier, item count, ETA, status.
  async incomingShipments(sellerId) {
    if (isMock()) return mockLookups.incoming || [];
    const rows = await api('GET', '/warehouse/incoming-shipments' + (sellerId ? '?seller_id=' + encodeURIComponent(sellerId) : ''));
    return Array.isArray(rows) ? rows : (rows && (rows.data || rows.items)) || [];
  },

  // NO updateOrderLines HERE, AND THAT IS THE FINDING.
  //
  // PUT /orders/{id} takes a whole line list, answers HTTP 200, and changes
  // nothing. Tried twice against the live portal on 12 Sep:
  //   * order 632 (partially allocated), one line dropped -> still 5 lines
  //   * order 633 (pending, nothing allocated), quantity 9 sent as 5 -> 9
  // Without `status` in the body it is a 422 ("status Field required"), so
  // the 200 is real and the edit is simply ignored.
  //
  // So a punched order cannot be corrected. core/soReview removes a line
  // the way a person does on the portal: cancel the order, punch the rest
  // again, send the new draft SO.
  // A draft SO the customer turned down. The order exists on the portal
  // and in Odoo, so it has to be taken back, not just forgotten.
  async cancelOrder(orderId, order = null) {
    const id = String(orderId == null ? '' : orderId).replace(/[^0-9]/g, '');
    if (!id) throw new Error('no order id');
    if (isMock()) {
      mockOrderLines.delete(id);
      store.log('portal', 'MOCK order ' + id + ' cancelled');
      return { ok: true, mock: true };
    }
    // On the login that punched it, as Confirm SO is.
    const as = order ? (await punchIdentity(order).catch(() => ({ as: 'sales' }))).as : 'sales';
    const data = await api('DELETE', '/orders/' + id, null, true, as);
    store.log('portal', 'order ' + id + ' cancelled');
    return { ok: true, raw: data };
  },


  // ALREADY ON THE PORTAL?
  //
  // The portal will not hold the same GSTIN or mobile twice, and it says so
  // by refusing the create — AFTER a customer has answered every question
  // and a Sales Head has approved it. Asking here turns a dead end into
  // "wo number pehle se hai, doosra bhejiye".
  //
  // WHAT CAN ACTUALLY BE CHECKED, from the portal's own OpenAPI schema
  // (read 22 Sep, 504 routes):
  //   mobile -> /users/customer/mobile, one fast call. Authoritative.
  //   GSTIN  -> only by pulling /users/customers/list, which is 7551 rows,
  //             3.2 MB and 84 SECONDS. Far too slow to do inside a form, so
  //             it is cached (see gstIndex) and refreshed in the background.
  //   email  -> NOT POSSIBLE. No route takes it and the list does not carry
  //             it. Reported as unchecked rather than quietly passed.
  //
  // Returns { dup, field, name, unchecked: [...] } where dup is true, false
  // or null. NULL MEANS NOBODY LOOKED — never "no duplicate".
  async findDuplicate({ phone, gstNo, email } = {}) {
    if (isMock()) {
      const hit = mockDuplicates.find(
        (d) =>
          (phone && d.phone === String(phone)) ||
          (gstNo && String(d.gstNo || '').toUpperCase() === String(gstNo).toUpperCase()),
      );
      if (hit) {
        const field = hit.phone === String(phone) ? 'phone' : 'gstNo';
        return { dup: true, field, name: hit.name || null, vendor: field === 'gstNo' && !!hit.vendor, unchecked: email ? ['email'] : [] };
      }
      return { dup: false, unchecked: email ? ['email'] : [] };
    }

    const unchecked = [];
    // EMAIL: every portal login carries one (GET /users/, the same read as the logins), and the portal refuses a new
    // customer whose email any login already has — "Username or email already exists" (founder, 18 Nov: "from now bot
    // also check email as the agent or customer type the email"; live, WA-MWLVXYJA: purchase@cartrends.in, our own
    // purchase logins' email, typed for ARIHANT ALUMINIUM). Read fresh (10 minutes) so an account made this morning
    // counts; a read that fails is "not checked", never "free".
    if (email) {
      const want = String(email).trim().toLowerCase();
      const users = await allUsers({ maxAgeMs: 10 * 60 * 1000 }).catch(() => []);
      if (!users.length || Date.now() - portalUsers.at > 6 * 60 * 60 * 1000) {
        // No fresh list: the last one kept on disk can still say it is taken.
        const old = lastGoodEmails();
        if (old && old.map.has(want)) {
          store.log('portal', `email ${want}: on the last kept login list (${new Date(old.at).toISOString().slice(0, 16)}) — taken`);
          return { dup: true, field: 'email', name: null, login: old.map.get(want) || null, unchecked };
        }
        unchecked.push('email');
      } else {
        const hit = users.find((u) => u.email && u.email === want);
        if (hit) return { dup: true, field: 'email', name: null, login: hit.username || null, unchecked };
      }
    }

    if (phone) {
      try {
        const data = await api('GET', `/users/customer/mobile?mobileno=${encodeURIComponent(phone)}`);
        if (data) return { dup: true, field: 'phone', name: data.name || null, unchecked };
      } catch (e) {
        if (e.status !== 404) {
          store.log('portal', 'duplicate check (phone) failed: ' + String(e.message || e).slice(0, 100));
          return { dup: null, field: 'phone', unchecked };
        }
      }
    }

    if (gstNo) {
      const idx = gstIndex.ready();
      if (!idx) {
        // The index is being built, or the last build failed. A customer
        // must not wait 84 s for it, so this is honestly unknown — unless the
        // last good list (on disk) already has this GSTIN: then it is taken.
        gstIndex.refresh();
        const old = gstIndex.lastGood();
        const hit = old && old.map.get(String(gstNo).toUpperCase());
        if (hit) return { dup: true, field: 'gstNo', name: hit, fromSavedList: old.at, vendor: !!(old.vendors && old.vendors.has(String(gstNo).toUpperCase())), unchecked };
        unchecked.push('gstNo');
      } else {
        const hit = idx.get(String(gstNo).toUpperCase());
        if (hit) return { dup: true, field: 'gstNo', name: hit, vendor: gstIndex.vendors.has(String(gstNo).toUpperCase()), unchecked };
      }
    }

    return { dup: false, unchecked };
  },

  async lookupCustomer(mobile) {
    // A CUSTOMER'S SECONDARY NUMBER (core/pocBook, kept on the dashboard) is
    // that customer: answered with their account — by its own number when it
    // has one, else as the book keeps it — so the bot orders, bills and
    // ledgers for them exactly as for the main number.
    await require('../core/pocBook').ready().catch(() => false);
    const poc = require('../core/pocBook').accountFor(mobile);
    require('../wa/pyTrace').noteMemory('pocBook.account', String(mobile), poc || undefined);
    if (poc) {
      const main = poc.phone ? await module.exports.lookupCustomer(poc.phone).catch(() => null) : null;
      const contact = (poc.numbers || []).find((n) => n.phone === require('../core/pocBook').normMobile(mobile)) || {};
      const pocInfo = { phone: contact.phone || null, label: contact.label || null, mainPhone: poc.phone || null };
      if (main && main.found && Number(main.buyerId) === Number(poc.accountId)) return { ...main, poc: pocInfo };
      return { found: true, buyerId: Number(poc.accountId) || poc.accountId, branchId: poc.branchId || null, name: poc.name || '', gstNo: poc.gstNo || null, canAnalyze: true, canConfirm: true, raw: {}, poc: pocInfo };
    }
    if (isMock()) {
      return { found: true, buyerId: 1, branchId: 23, name: 'Mock Customer', canAnalyze: true, canConfirm: true };
    }
    try {
      const data = await api('GET', `/users/customer/mobile?mobileno=${encodeURIComponent(mobile)}`);
      // AN ARCHIVED ACCOUNT IS NOBODY'S (founder, 28 Oct): the live account on
      // the same number when there is one, else not on the portal.
      const id = data.selected_buyer_id ?? data.dealer_portal_customer_id ?? null;
      if (id != null && require('../core/agentMap').listed(id) === false) {
        const live = (await module.exports.searchAccountsByMobile(mobile).catch(() => []))[0];
        store.log('portal', `customer ${mobile}: account ${id} is archived / inactive — ${live ? 'live account ' + live.id + ' used' : 'treated as not on the portal'}`);
        if (!live) return { found: false, archived: true };
        return { found: true, buyerId: Number(live.id), branchId: null, name: live.name || '', gstNo: live.gst_no || null, odooSynced: live.odoo_partner_id != null, canAnalyze: true, canConfirm: true, raw: live };
      }
      return {
        found: true,
        buyerId: data.selected_buyer_id ?? data.dealer_portal_customer_id ?? null,
        branchId: data.home_branch_dealer_id ?? null,
        name: data.name || '',
        gstNo: data.gst_no || null,
        odooSynced: data.odoo_sync_status === 'linked',
        canAnalyze: data.can_call_analyze !== false,
        canConfirm: data.can_call_confirm !== false,
        raw: data,
      };
    } catch (e) {
      if (e.status === 404) return { found: false };
      store.log('portal', 'customer lookup failed: ' + String(e.message || e).slice(0, 140));
      return { found: null }; // unknown — caller must not guess
    }
  },

  // WHO is standing at the counter.
  //
  // Anik, 12 Sep: "jab sales order jo agent apne number se bhejega, toh usi
  // agent ke naam pe sale hogi na? baad mein main dekh paun kis agent ne kitne
  // sales order bheje". Every bot order until now carried only the bot's own
  // portal user, so they all looked like one person's work.
  //
  // The portal already knows the mapping - no list has to be kept by hand:
  //   GET /PUSH_ORDER/order-for-user?mobile=9217030418 -> 1208 / amit_kumar
  // Six of the nine sales numbers answer 404 today; those users simply have no
  // mobile on their portal account yet, and their orders carry no actor until
  // someone adds it there.
  //
  // Cached, because this is asked on every punch and the answer never moves.
  async userForMobile(mobile) {
    const mob = String(mobile == null ? '' : mobile).replace(/[^0-9]/g, '').slice(-10);
    if (mob.length !== 10) return null;
    if (isMock()) return mockUsers.get(mob) || null;
    const hit = userCache.get(mob);
    const fresh = hit && Date.now() - hit.at < USER_TTL_MS;
    require('../wa/pyTrace').noteMemory('portal.userCache', mob, fresh ? hit.value : undefined);
    if (fresh) return hit.value;
    let value = null;
    try {
      const data = await api('GET', '/PUSH_ORDER/order-for-user?mobile=' + encodeURIComponent(mob));
      const id = data && (data.order_for_user_id || data.orderForUserId);
      if (id) {
        value = {
          userId: Number(id),
          username: data.username || null,
          dealerId: data.dealer_id || null,
          dealerName: data.dealer_name || null,
        };
        store.log('portal', mob + ' is portal user ' + value.userId + ' (' + (value.username || '?') + ')');
      }
    } catch (e) {
      // 404 "User not found for mobile" is the normal answer for a number
      // nobody has put on a portal user. Not an error worth shouting about.
      const msg = String((e && e.message) || e);
      if (!/404/.test(msg)) store.log('portal', 'user lookup for ' + mob + ' failed: ' + msg.slice(0, 100));
    }
    userCache.set(mob, { at: Date.now(), value });
    return value;
  },

  // THE COMMERCIAL ANSWER: stock AND what it costs this customer.
  //
  // `PUSH_ORDER/analyze` (below) answers "can this be punched" - allocations,
  // blocking errors, interbranch - and nothing about money. We used only that,
  // so every rate question had to go to a person while the figures were one
  // call away. 12 Sep, live, for Kalra Motors (account 265):
  //
  //   16510M65L10 x5 -> status "Available", mrp 105, discount_percent 12,
  //   tax_percent 18, price 92.4, hsn 84212300, allocations[{23, qty 5, tat 1}]
  //
  // Four statuses come back: Available / Partially Available / Not Available /
  // Invalid Part No - and the money is filled in even for the ones with no
  // stock, so an on-order part can still be quoted.
  //
  // `account_id` is REQUIRED (422 without it), so this only runs for a
  // customer the portal knows; everyone else falls back to the plain analyze.
  // `price` is the customer's rate after their discount. `base_price` in the
  // allocations is OUR purchase cost - it stays inside the response and is
  // never put on a line.
  async commercialAnalyze(lines, ctx) {
    if (!lines || !lines.length) return [];
    const accountId = ctx && (ctx.accountId || ctx.buyerId);
    if (!accountId) return null; // the caller falls back to analyze()
    if (isMock()) return mockCommercial(lines);

    const branch = (ctx && ctx.branchId) || dp.sourceBranchDealerId;
    const body = {
      account_id: Number(accountId),
      items: lines.map((l) => ({ part_no: portalPartNo(l.partNo || l.item), quantity: Number(l.qty) || 1 })),
    };
    if (branch) body.source_branch_dealer_id = Number(branch);
    body.customer_name = await nameForCheck(ctx);

    // A part enquiry: on the asking agent's own login (asActor).
    const data = await asActor('sales', (as) => analyzeCall('/PUSH_ORDER/commercial-analyze', body, as));
    const rows = Array.isArray(data) ? data : (data && (data.items || data.data || data.results)) || [];
    if (!rows.length) return null;
    await withDiscountRules(rows, accountId, lines);
    // Inventory M18: our purchase cost from this answer, kept for the Super Admin's profit check (no extra call; off unless INVENTORY_COST_CAPTURE_ENABLED; never throws).
    require('../core/inventoryIntelligence/costs').seen(rows);

    // Matched by part number, never by position: a reordered reply must not
    // hand one customer's line another line's price.
    // One QUEUE per part number, not one row. A list can ask for the same
    // part twice ("5 now, and 2 for the other car") and the portal answers
    // each line; a plain map handed both lines the last answer, so a request
    // for 5 reported the availability of the 999 line next to it.
    const byPart = new Map();
    for (const r of rows) {
      const k = norm(r.part_no);
      if (!byPart.has(k)) byPart.set(k, []);
      byPart.get(k).push(r);
    }
    // The catalogue's brand for a row the portal sent without one — shown
    // only: the row itself is left as it came (a brand discount rule reads it).
    const noBrand = rows.filter((r) => !r.brand && r.part_no).map((r) => r.part_no);
    const brands = noBrand.length ? await require('../core/parts').brandsOf(noBrand).catch(() => new Map()) : new Map();

    return lines.map((line) => {
      const queue = byPart.get(norm(line.partNo || line.item));
      // Take them in order; if the portal answered once for a part asked
      // twice, the same row serves both.
      const row = queue && queue.length ? (queue.length > 1 ? queue.shift() : queue[0]) : null;
      if (!row) {
        return {
          item: line.item,
          partNo: line.partNo || line.item,
          qty: Number(line.qty) || 1,
          source: 'unknown',
          available: 0,
          vendors: [],
          eta: 'checking',
        };
      }
      toHomeBranch(row, branch, Number(line.qty) || 1);
      const allocations = row.allocations || [];
      const available = allocations.reduce((s, a) => s + (Number(a.qty) || 0), 0);
      const out = normaliseLine(line, {
        // The catalogue name is kept aside, not swapped in: the customer
        // recognises the words they typed, not "OIL FILTER | ALTO | #165...".
        name: null,
        partNo: row.part_no,
        available,
        known: row.status !== 'Invalid Part No',
        vendors: allocations.map((a) => ({
          name: a.dealer_name,
          dealerId: a.dealer_id,
          qty: Number(a.qty) || 0,
          price: a.price,
          mrp: a.mrp,
          tatDays: a.tat_days,
          interbranch: Boolean(a.is_interbranch_transfer),
        })),
        price: row.price,
        mrp: row.mrp,
        raw: row,
      });
      // Everything the portal said, kept on the line. "Do not drop other
      // information" — Anik, 12 Sep: the next question ("kya rate hai", "GST",
      // "kitne din") is then answered from what we already have.
      out.rate = numOrNull(row.price);
      out.mrp = numOrNull(row.mrp);
      out.discountPercent = numOrNull(row.discount_percent);
      out.discountRule = row.discount_rule ? row.discount_rule.name : null;
      out.taxPercent = numOrNull(row.tax_percent);
      out.hsn = row.hsn_code || null;
      out.partName = row.part_name || null;
      // THE BRAND (founder, 31 Oct: "show brand name also in draft so and when
      // part search result come"); the catalogue's when the portal sends none.
      out.brand = row.brand || brands.get(norm(row.part_no)) || null;
      out.portalStatus = row.status || null;
      out.shortfall = numOrNull(row.shortfall);
      // Stock at OTHER branches, kept aside: never punched, and shown to our
      // own agents only, by name (founder, 14 Oct: "only for agents ... if the
      // part is not available on home branch then it will show that the part
      // is available at different branch") — core/partCard.
      out.otherBranchQty = numOrNull(row.other_branch_qty);
      // A vendor only by its CT_ code, never its name (core/partCard.placeName — founder, 20 Oct).
      out.otherBranches = (row.other_branches || []).map((x) => (x && typeof x === 'object' ? { ...x, name: require('../core/partCard').placeName(x.name || x.dealer_name), ...(x.dealer_name ? { dealer_name: require('../core/partCard').placeName(x.dealer_name) } : {}) } : x));
      out.tatDays = allocations.length ? numOrNull(allocations[0].tat_days) : null;
      out.commercial = true;
      return out;
    });
  },

  // `ctx` (optional) carries the resolved customer, so the portal allocates
  // against THAT buyer's home branch instead of the bot account's own.
  //
  // Two portal behaviours shape this method:
  //   1. ONE unknown part rejects the WHOLE batch (400 INVALID_PART_NO), so a
  //      single typo would otherwise lose the customer's entire order.
  //   2. A rejected part number is usually RIGHT but written differently —
  //      separators ("77220M74T00-5PK" vs "71711M55R005PK") or OCR letter/digit
  //      confusion (a photographed "37410M68P00" arrives as "37410M68POO").
  //
  // So: keep one slot per requested line, and each round send only the lines
  // still unresolved. Parts the portal named as invalid move to their next
  // spelling; everything else simply retries. No recursion, no re-ordering —
  // a line's answer always lands back in its own slot.
  async analyze(lines, ctx) {
    if (!lines || !lines.length) return [];
    if (isMock()) return mockAnalyze(lines);

    const failed = (line, source) => ({
      item: line.item,
      partNo: line.partNo || line.item,
      qty: Number(line.qty) || 1,
      source,
      available: 0,
      vendors: [],
      eta: source === 'unidentified' ? 'part not recognised' : 'checking',
    });

    const VARIANTS = [
      ['separators removed', (p) => p.replace(/[^A-Z0-9]/g, '')],
      ['O read as 0, I as 1', (p) => p.replace(/O/g, '0').replace(/I/g, '1')],
      ['both', (p) => p.replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1')],
    ];

    const out = new Array(lines.length).fill(null);
    const slots = lines.map((line, slot) => ({ slot, line, partNo: portalPartNo(line.partNo || line.item) }));

    // The plain check names no account, so the portal takes it as the login's own: only that name matches (5 Nov,
    // live, 13:14: a customer's name, when the priced check timed out, was answered 409 "customer_name does not
    // match the resolved customer"). It says only what is in stock, and no rate comes from it.
    const customerName = await nameForCheck(null);
    // one call for a set of slots; assigns results, or throws with the list of
    // part numbers the portal refused
    const askFor = async (group) => {
      const batch = group.map((p) => ({ ...p.line, partNo: p.partNo }));
      const data = await analyzeCall(dp.analyzePath, buildAnalyzeRequest(batch, ctx, customerName));
      const resolved = readAnalyzeResponse(data, batch, (ctx && ctx.branchId) || dp.sourceBranchDealerId || null);
      group.forEach((p, k) => {
        out[p.slot] = resolved[k];
      });
    };

    // 1. The whole order in one call — the normal case.
    let rejected = [];
    try {
      await askFor(slots);
      return out;
    } catch (e) {
      rejected = invalidPartsFrom(e);
      // ONE PART ON THE PORTAL TWICE REFUSES THE WHOLE CART (founder, 28 Nov: "why bot not responding on these number
      // also check shubham maurya msg log"; live: 51000M82P10 is two ERP products, HTTP 409, so 43511M55K10 and
      // CT5W30SS50L beside it showed "Name: — · MRP: — · Stock being confirmed" for an hour, cart after cart). That
      // part is set aside — the admins are told of it (convo/live) — and the rest are checked without it.
      const dup = !rejected.length && String((e && e.message) || e).match(/Duplicate active ERP products exist for part ([A-Za-z0-9][A-Za-z0-9\-\/.]*)/i);
      const dupSlots = dup ? slots.filter((p) => same(dup[1].replace(/[.]+$/, ''), p.partNo)) : [];
      if (dupSlots.length) {
        require('../core/convo/live').portalRefused({ error: e, parts: dupSlots.map((p) => p.partNo) });
        store.log('portal', `analyze: ${dup[1]} is on the portal twice — set aside, the other ${slots.length - dupSlots.length} part(s) checked without it`);
        dupSlots.forEach((p) => {
          out[p.slot] = { ...failed(p.line, 'unknown'), eta: 'on the Dealer Portal twice — the portal team must merge it', portalDuplicate: true };
        });
        const rest = slots.filter((p) => !dupSlots.includes(p));
        if (rest.length) {
          const got = await module.exports.analyze(rest.map((p) => p.line), ctx);
          rest.forEach((p, k) => {
            out[p.slot] = got[k];
          });
        }
        return out;
      }
      if (!rejected.length) {
        if (!e.paused) store.log('portal', 'analyze failed: ' + String(e.message || e).slice(0, 160));
        // Refused is not down: it will not come right by asking again, and a person must know.
        if (/HTTP 4\d\d/.test(String(e.message || e))) require('../core/convo/live').portalRefused({ error: e, parts: slots.map((p) => p.partNo) });
        return lines.map((l) => failed(l, 'unknown'));
      }
    }

    // 2. Peel the bad parts off until what remains goes through together, so
    //    a single bad part never costs the customer the rest of the order.
    //    NOTE: the portal names only SOME invalid parts per response, so one
    //    pass is not enough — keep splitting until the batch is accepted.
    //    Each pass removes at least one line, so this always terminates.
    const refused = slots.filter((p) => rejected.some((b) => same(b, p.partNo)));
    let group = slots.filter((p) => !rejected.some((b) => same(b, p.partNo)));
    while (group.length) {
      try {
        await askFor(group);
        break;
      } catch (e2) {
        const bad2 = invalidPartsFrom(e2);
        if (!bad2.length) {
          store.log('portal', 'analyze (clean batch) failed: ' + String(e2.message || e2).slice(0, 120));
          group.forEach((p) => {
            out[p.slot] = failed(p.line, 'unknown');
          });
          break;
        }
        const peeled = group.filter((p) => bad2.some((b) => same(b, p.partNo)));
        group = group.filter((p) => !bad2.some((b) => same(b, p.partNo)));
        refused.push(...peeled);
        if (!peeled.length) break; // nothing removed — avoid spinning
      }
    }

    // 3. Each refused part on its own, walking the spellings. One at a time so
    //    one hopeless part can never drag a fixable one down with it.
    // The portal stopped answering on an earlier part: the rest are "checking", not tried in more spellings.
    let portalDown = null;
    for (const p of refused) {
      if (portalDown) {
        out[p.slot] = failed(p.line, 'unknown');
        continue;
      }
      let done = false;
      // A spelling the portal could not ANSWER (timeout, 5xx) is not one it
      // refused: if any failed that way, the part is "checking", never "not
      // recognised" (search repair, 9 Oct — an outage read as not found).
      let broke = null;
      for (const [label, rewrite] of VARIANTS) {
        const candidate = rewrite(p.partNo);
        if (candidate === p.partNo || !candidate) continue;
        try {
          await askFor([{ ...p, partNo: candidate }]);
          store.log('portal', `analyze: "${p.partNo}" resolved as "${candidate}" (${label})`);
          done = true;
          break;
        } catch (e3) {
          // a refusal: try the next spelling; anything else: the portal failed — no more spellings, no more parts
          if (!invalidPartsFrom(e3).length) {
            broke = e3;
            portalDown = e3;
            break;
          }
        }
      }
      if (!done && broke) {
        store.log('portal', `analyze: "${p.partNo}" could not be checked: ${String(broke.message || broke).slice(0, 100)}`);
        out[p.slot] = failed(p.line, 'unknown');
      } else if (!done) {
        store.log('portal', `analyze: portal does not know "${p.partNo}" in any spelling`);
        out[p.slot] = failed(p.line, 'unidentified');
      }
    }

    return out.map((r, i) => r || failed(lines[i], 'unidentified'));
  },

  // Punch the confirmed sales order. Throws on failure — the caller must NOT
  // tell the customer an order exists unless the portal actually made one.
  async confirm(order) {
    if (isMock()) {
      const soNumber = 'SO-' + store.nextSeq('so');
      store.log('portal', `MOCK sales order punched: ${soNumber} (${order.lines.length} lines)`);
      return { soNumber };
    }
    // THE DISCOUNT FROM THE ADMIN PANEL, THE ORDER FROM THE SALES ACCOUNT
    // (founder, 28 Sep). The rules are read fresh with the admin login at the
    // moment of punching, not taken from whatever the quote carried: a line
    // priced by the plain analyze, or quoted before the rule was approved,
    // used to go out at 0%.
    const priced = await discountForPunch(order);
    // HIS ORDER ON HIS OWN LOGIN (founder, 30 Sep). The order came from an
    // agent whose portal login we hold -> it is punched as him, by his user.
    const on = await punchIdentity(order);
    const body = buildConfirmRequest({ ...priced, punchUserId: on.userId });
    // The agent who punched it, on the order (the portal's actor_user_id).
    if (on.actorUserId && !body.actor_user_id) body.actor_user_id = Number(on.actorUserId);
    const data = await api('POST', dp.confirmPath, body, true, on.as, dp.punchTimeoutMs || 300000);
    const result = readConfirmResponse(data);
    store.log('portal', `sales order punched: ${result.soNumber}${on.as === 'sales' ? '' : ' on ' + on.as.replace('staff:', '') + "'s own login"}`);
    // A discount sent and not kept: said once, per part, so it is not found
    // weeks later on a bill.
    const dropped = [];
    for (const sent of body.lines) {
      if (!(Number(sent.item_discount_per) > 0)) continue;
      const got = (result.portalLines || []).find((p) => norm(p.partNo) === norm(sent.part_no));
      if (got && got.discountPercent !== null && !(got.discountPercent > 0)) dropped.push(`${sent.part_no} sent ${sent.item_discount_per}%, kept ${got.discountPercent}%`);
    }
    if (dropped.length) {
      result.discountDropped = dropped;
      store.log('portal', `⚠️ ${result.soNumber}: the portal did not keep the discount — ${dropped.join('; ')}`);
    }
    return result;
  },

  // AN ADVANCE ORDER: parts with no stock, booked for the customer once they
  // accept the ETA (founder, 26 Sep). The same confirm route, asked for the
  // portal's UNALLOCATED order: each line "Not Available" with its whole
  // quantity as the shortfall and no dealer allocation - the shape
  // commercial-analyze itself returns for such a part.
  //   adv = { id, ctx: portalCustomer, lines: [{ partNo, item, qty, price }], etaDate, actorUserId, punchedBy }
  async advanceOrder(adv) {
    const ctx = adv.ctx || {};
    // The credit terms the portal's own screen sends with it.
    const cc = !isMock() && ctx.buyerId ? await this.creditControl(ctx.buyerId).catch(() => null) : null;
    const body = advanceBody(adv, advanceTerms(cc));
    if (isMock()) {
      const soNumber = 'ADV-' + store.nextSeq('so');
      mockAdvance.push(body);
      store.log('portal', `MOCK advance order: ${soNumber} (${body.lines.length} lines)`);
      return { soNumber, body };
    }
    // On the agent's own login too, when the booking came from his number.
    const on = await punchIdentity(adv);
    if (on.userId) body.user_id = on.userId;
    // ?mode=price, as the portal's own advance-order screen sends it (founder,
    // 28 Oct): without it confirm refuses a part no branch holds ("No dealer
    // allocations received"); with it the portal picks the vendor itself.
    const data = await postAdvance((b) => api('POST', dp.confirmPath + '?mode=price', b, true, on.as, dp.punchTimeoutMs || 300000), body);
    const result = readConfirmResponse(data);
    store.log('portal', `advance order placed: ${result.soNumber} (unallocated ${result.unallocatedOrderId || '-'})`);
    // AND CONFIRMED, as the screen does next (founder, 3 Nov: its Confirm SO call, on order
    // 3333). Left unconfirmed, 3080 and 3174 were still "Unallocated, pending" days later.
    await this.confirmSO(result.unallocatedOrderId || result.soNumber, adv).catch((e) => store.log('portal', `advance order ${result.soNumber}: not confirmed: ${String((e && e.message) || e).slice(0, 120)}`));
    // THE REAL SO (founder, 30 Oct: "when advance order punch on dealer portal
    // then bot give real so of advance order"): Odoo's SO number, read back
    // from the order when the confirm answer did not carry it (3080 -> 237677).
    const no = result.unallocatedOrderId || result.soNumber;
    if (result.unallocatedOrderId && String(result.unallocatedOrderId) !== String(result.soNumber)) {
      // TWO ORDERS: each keeps its own SO — the first order's is not the second's.
      if (result.odooSoName) soNames.set(String(result.soNumber), String(result.odooSoName));
      else await this.odooSoOf(result.soNumber, 3);
      if (result.unallocatedSoName) soNames.set(String(no), String(result.unallocatedSoName));
      result.odooSoName = result.unallocatedSoName || (await this.odooSoOf(no, 3));
      recordSplit(result);
      return result;
    }
    if (result.odooSoName) soNames.set(String(no), String(result.odooSoName));
    else result.odooSoName = await this.odooSoOf(no, 3);
    return result;
  },
  // Odoo's SO number of a portal order, kept once read; `tries` reads, 4 s
  // apart, while Odoo has not made it yet. -> '237677' or null.
  async odooSoOf(orderId, tries = 1) {
    const k = String(orderId || '');
    if (!k) return null;
    if (soNames.has(k)) return soNames.get(k);
    for (let i = 0; i < tries; i++) {
      if (i) await new Promise((r) => setTimeout(r, 4000));
      const o = await this.order(k).catch(() => null);
      if (o && o.odoo_so_name) {
        soNames.set(k, String(o.odoo_so_name));
        return soNames.get(k);
      }
    }
    return null;
  },
  soNameOf: (orderId) => soNames.get(String(orderId || '')) || null,
  // The orders an advance booking was split into, under the number it was told by; null when one order.
  splitOf: (orderId) => splits.get(String(orderId || '')) || null,
  _recordSplit: recordSplit,
  // BEFORE AN ADVANCE ORDER: has this customer had these parts punched in the
  // last 45 days? (POST /purchase-orders/advance_order_analysis — the portal's
  // own check, on the root SO lines.) -> [{ partNo, orders: [{ orderId, qty,
  // daysAgo, status, delivered }] }] for the parts that need a look; [] when
  // none, or when the check could not be made (it never blocks a booking).
  async advanceOrderAnalysis(buyerId, lines) {
    if (isMock() || !buyerId || !(lines || []).length) return [];
    try {
      const body = {
        selected_buyer_id: Number(buyerId),
        parts: lines.map((l) => ({ part_no: portalPartNo(l.partNo || l.item), part_name: String(l.item || '').slice(0, 120), quantity: Number(l.qty) || 1 })),
      };
      const data = await asActor('sales', (as) => api('POST', '/purchase-orders/advance_order_analysis', body, true, as));
      return ((data && data.matches) || [])
        .filter((x) => x && x.requires_action)
        .map((x) => ({
          partNo: x.part_no,
          orders: (x.orders || [])
            .filter((o) => o.requires_action)
            .map((o) => ({ orderId: o.order_id, qty: o.ordered_quantity, daysAgo: o.days_since_order, status: o.order_status || o.delivery_status || null, delivered: Boolean(o.is_delivered) })),
        }));
    } catch (e) {
      store.log('portal', `advance order analysis for ${buyerId} failed: ${String((e && e.message) || e).slice(0, 100)}`);
      return [];
    }
  },
  _advanceBody: (adv, terms) => advanceBody(adv, terms),
  _advanceTerms: (cc, now) => advanceTerms(cc, now),
  _postAdvance: (post, body) => postAdvance(post, body),
  // An advance order kept as its own order (customerBot.advanceLoss), as advanceOrder() takes it.
  advanceOf: (order, lines) => advanceOf(order, lines),
  _mockAdvance: () => mockAdvance,
};

// An advance order kept as an order of its own (customerBot.advanceLoss), as
// advanceOrder() takes it. `lines` replaces the order's (the parts left to book).
function advanceOf(order, lines) {
  const a = order.advance || {};
  return {
    id: a.of || order.id,
    ctx: order.portalCustomer || {},
    lines: (lines || order.lines || []).map((l) => ({ partNo: l.partNo || l.item, partName: l.partName, qty: l.qty, price: l.price != null ? l.price : l.rate, tatDays: l.tatDays, etaDate: l.etaDate })),
    etaDate: a.etaDate || null,
    actorUserId: order.actorUserId || null,
    punchedBy: order.punchedBy || null,
    startedBy: order.startedBy || null,
    remarks: a.remarks || undefined,
  };
}

// THE DATES THE PORTAL'S ADVANCE ORDER SCREEN SENDS, from today in India: due after the
// credit days, collected after the collection days (order 3333, 3 Nov: 12 and 15 days).
function advanceTerms(cc, now = Date.now()) {
  if (!cc) return {};
  const day = (n) => new Date(now + 5.5 * 3600000 + n * 86400000).toISOString().slice(0, 10);
  const credit = Number(cc.credit_days);
  const collect = Number(cc.collection_days);
  return {
    ...(credit >= 0 && cc.credit_days != null ? { credit_days: credit, due_date: day(credit) } : {}),
    ...(collect >= 0 && cc.collection_days != null ? { collection_date: day(collect) } : {}),
  };
}

// THE PART WITH NO VENDOR FOR THE BOT, BOOKED BY THE SCREEN (founder, 3 Nov, M/S Car Place:
// 71711M50S105PK refused as "No dealer allocations received" at 10:56, punched by Shubham on
// the portal as order 3333). Refused like that nothing is made, so it is sent again in the
// screen's own words only: no branch, price or days of ours; the portal prices it itself.
async function postAdvance(post, body) {
  try {
    return await post(body);
  } catch (e) {
    if (!/No dealer allocations/i.test(String((e && e.message) || e))) throw e;
    const { external_order_reference, source_branch_dealer_id, actor_user_id, ...plain } = body;
    plain.lines = body.lines.map(({ price, tat_days, ...l }) => l);
    store.log('portal', `${external_order_reference || 'advance order'}: no vendor picked; sent again as the portal's screen sends it`);
    return post(plain);
  }
}

function advanceBody(adv, terms = {}) {
  const ctx = adv.ctx || {};
  // Each line's TAT: the days the purchase bot gave for it, else from its own
  // date, else the order's.
  const daysTo = (d) => (d ? Math.max(1, Math.round((new Date(d + 'T00:00:00Z') - Date.now()) / 86400000)) : null);
  const days = daysTo(adv.etaDate);
  const body = {
    user_id: dp.userId,
    ...(ctx.buyerId ? { selected_buyer_id: Number(ctx.buyerId) } : {}),
    // BLANK, AS AN ORDER PUNCHED BY HAND (founder, 6 Nov: "send order punch request with blank
    // external_order_reference so that when he give so pdf it has dealer portal order id"). With our
    // ORD-… here the SO PDF carried that instead of the portal's own order number.
    external_order_reference: '',
    source_quotation_id: null,
    order_type: 'advance_order',
    ...terms,
    include_unallocated: true,
    allow_empty_dealers: true,
    client_source: 'whatsapp-bot',
    remarks: adv.remarks || `Advance order - customer accepted ETA${adv.etaDate ? ' ' + adv.etaDate : ''} on WhatsApp (${adv.id})`,
    lines: adv.lines.map((l) => ({
      part_no: portalPartNo(l.partNo || l.item),
      ...(l.partName || l.item ? { part_name: l.partName || l.item } : {}),
      requested_qty: Number(l.qty) || 1,
      status: 'Not Available',
      shortfall: Number(l.qty) || 1,
      dealers: [],
      ...(l.price != null ? { price: Number(l.price) } : {}),
      ...(l.tatDays > 0 || daysTo(l.etaDate) || days ? { tat_days: l.tatDays > 0 ? Number(l.tatDays) : daysTo(l.etaDate) || days } : {}),
    })),
  };
  const branch = ctx.branchId || dp.sourceBranchDealerId;
  if (branch) body.source_branch_dealer_id = Number(branch);
  if (adv.actorUserId) body.actor_user_id = Number(adv.actorUserId);
  return body;
}

// PARTS ALWAYS SHOWN OUT OF STOCK (core/forcedOutOfStock; founder, 16 Dec): analyze, commercialAnalyze and searchByName.
require('../core/forcedOutOfStock').wrap(module.exports);
