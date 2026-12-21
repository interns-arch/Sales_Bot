'use strict';
// Operations console (http://localhost:3010) — dev/testing only; production
// runs headless.
//   - bot status + QR codes for linking the live number
//   - simulator: inject messages as a customer
//   - Dealer Portal status, and a mock-stock loader for offline testing
//   - sale-loss report and learned-knowledge view
//   - live view of orders and logs
const path = require('path');
const express = require('express');
const config = require('../config');
const store = require('../store');
const signature = require('../wa/signature');
const portal = require('../integrations/dealerPortal');
const inquiries = require('../core/inquiries');
const knowledge = require('../core/knowledge');
const { SimTransport } = require('../wa/transport');

// ---- THE KEY IN FRONT OF THE WHOLE CONSOLE (founder, 28 Sep: the dashboard
// on port 3010, with the console one click from it) ----
//
// The console serves customers' chats and photos, customer lists, logs, a
// simulator that posts as any customer and a broadcast to every customer. It
// was safe only while the port was reachable from the server alone. With the
// port open, every page and API behind it needs DASHBOARD_KEY: entered once on
// /login (or on the dashboard), then carried as an HttpOnly cookie. Only the
// Meta webhook stays open - it is checked by its own signature.
const crypto = require('crypto');
const COOKIE = 'cf_console';
const SESSION_S = 12 * 60 * 60;
const sessionToken = () => crypto.createHmac('sha256', config.dashboardKey).update('console-session-v1').digest('hex');
function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
const superKeyOk = (k) => Boolean(config.superAdminKey) && sameSecret(k, config.superAdminKey);
const keyOk = (k) => (Boolean(config.dashboardKey) && sameSecret(k, config.dashboardKey)) || superKeyOk(k);
const SUPER_COOKIE = 'cf_super';
const superToken = () => crypto.createHmac('sha256', config.superAdminKey).update('console-super-v1').digest('hex');
function cookieNamed(req, name) {
  const hit = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : '';
}
// THE PASSWORD DECIDES THE ROLE (founder, 2 Nov: "when I enter admin login admin
// dashboard opens, when I enter super admin login super admin dashboard opens").
// A valid key on this request says which; else the cookie the last sign-in left.
const cookieIsSuper = (req) => Boolean(config.superAdminKey) && sameSecret(cookieNamed(req, SUPER_COOKIE), superToken());
const isSuper = (req, key = req.get('x-dashboard-key')) => (key && keyOk(key) ? superKeyOk(key) : cookieIsSuper(req));
const requireSuper = (req, res, next) => (isSuper(req) ? next() : res.status(403).json({ ok: false, why: 'Super Admin only — sign in to the dashboard with the super-admin key' }));
function cookieOf(req) {
  const hit = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
  return hit ? decodeURIComponent(hit.slice(COOKIE.length + 1)) : '';
}
const signedIn = (req) => Boolean(config.dashboardKey) && sameSecret(cookieOf(req), sessionToken());
// Behind the Cloudflare Tunnel every request arrives from the tunnel on this
// machine, so the visitor is read from Cloudflare's own header - trusted only
// when the connection itself is local (the tunnel), never from the open net.
const loopback = (req) => /^(::1|127\.|::ffff:127\.)/.test(String((req.socket && req.socket.remoteAddress) || ''));
// IN DOCKER (3 Dec, live): the tunnel reaches the console through the Docker network, so every visitor came from
// one address (172.27.0.1) and shared one wrong-password count — a forgotten tab polling with an old key locked
// everyone out, the right password included. The console port is bound to 127.0.0.1 on the host, so a private
// address on that port is the tunnel too.
const privateNet = (req) => /^(::ffff:)?(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(String((req.socket && req.socket.remoteAddress) || ''));
const onConsolePort = (req) => Boolean(req.socket) && req.socket.localPort === config.consolePort;
function visitor(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf && (loopback(req) || (privateNet(req) && onConsolePort(req)))) return String(cf).trim();
  return (req.socket && req.socket.remoteAddress) || '?';
}
const overHttps = (req) => String(req.headers['x-forwarded-proto'] || '').includes('https') || /"scheme":"https"/.test(String(req.headers['cf-visitor'] || ''));
function signIn(res, req, key) {
  const tail = `; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_S}${req && overHttps(req) ? '; Secure' : ''}`;
  // The super-admin key also opens the dashboard; its own cookie carries the role.
  // The admin password takes a Super Admin's cookie away.
  res.setHeader('Set-Cookie', [`${COOKIE}=${sessionToken()}${tail}`, superKeyOk(key) ? `${SUPER_COOKIE}=${superToken()}${tail}` : `${SUPER_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`]);
}
// Wrong keys, per visitor: ten in fifteen minutes and that visitor waits.
const misses = new Map();
function tooMany(req) {
  const ip = visitor(req);
  const m = misses.get(ip);
  return Boolean(m && Date.now() - m.at < 15 * 60 * 1000 && m.n >= 10);
}
function missed(req) {
  const ip = visitor(req);
  const m = misses.get(ip);
  const fresh = m && Date.now() - m.at < 15 * 60 * 1000;
  misses.set(ip, { n: fresh ? m.n + 1 : 1, at: fresh ? m.at : Date.now() });
  store.log('console', `wrong dashboard key from ${ip}`);
}
// THE REACT APP (web/, built into public/app): its scripts and styles hold no
// data, so they load before sign-in — the dashboard asks for its key in-page.
const APP_DIR = path.join(__dirname, 'public', 'app');
const APP_INDEX = path.join(APP_DIR, 'index.html');
const isAppAsset = (p) => p.startsWith('/app/assets/');
const hasApp = () => require('fs').existsSync(APP_INDEX);
const OPEN_PATHS = new Set(['/webhook/wa', '/login', '/logout', '/dashboard', '/dashboard/classic', '/dashboard/xlsx.js', '/api/dashboard', '/favicon.ico']);

function loginPage(msg, next) {
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // THE SIGN-IN (founder, 12 Nov: "make grediant on login"): a deep red-to-black field, the form on a white card.
  // A LIVE GRADIENT (founder, 19 Dec: "create a live gradient background of login page"): the field shifts slowly
  // and three blurred red lights drift across it; still for anyone whose device asks for reduced motion.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · Cartrends AutoFlow</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;color:#171717;font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;background:#141414}
.bg{position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;background:linear-gradient(125deg,#141414,#1e1213,#3a1418,#22090c,#141414);background-size:320% 320%;animation:shift 22s ease-in-out infinite}
.bg i{position:absolute;display:block;border-radius:50%;filter:blur(80px);will-change:transform}
.bg i:nth-child(1){width:560px;height:560px;top:-160px;left:-140px;background:#b4232f;opacity:.55;animation:drift1 18s ease-in-out infinite alternate}
.bg i:nth-child(2){width:480px;height:480px;bottom:-180px;right:-140px;background:#8f1d28;opacity:.6;animation:drift2 23s ease-in-out infinite alternate}
.bg i:nth-child(3){width:380px;height:380px;top:38%;left:58%;background:#e0636d;opacity:.22;animation:drift3 27s ease-in-out infinite alternate}
@keyframes shift{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
@keyframes drift1{to{transform:translate(34vw,26vh) scale(1.18)}}
@keyframes drift2{to{transform:translate(-30vw,-22vh) scale(1.22)}}
@keyframes drift3{to{transform:translate(-42vw,-14vh) scale(.82)}}
@media (prefers-reduced-motion:reduce){.bg,.bg i{animation:none}}
.wrap{position:relative;z-index:1;width:100%;max-width:400px}
.brand{display:flex;align-items:center;gap:10px;margin:0 0 22px;color:#fff;font-size:13px;font-weight:600;letter-spacing:.04em}
.brand i{width:3px;height:18px;border-radius:2px;background:#e0636d}.brand span{font-weight:400;color:rgba(255,255,255,.62)}
form{background:#fff;border-radius:10px;padding:28px;box-shadow:0 24px 60px rgba(0,0,0,.35)}
h1{font-size:20px;line-height:1.25;letter-spacing:-.01em;margin:0 0 6px;font-weight:600}
p{color:#6f6f6d;margin:0 0 20px}
label{display:block;font-size:12px;font-weight:500;color:#343434;margin:0 0 6px}
input{width:100%;height:42px;padding:0 12px;border:1px solid #dfdfdd;border-radius:6px;background:#fff;color:#171717;font:inherit;transition:border-color .15s,box-shadow .15s}
input:focus{outline:none;border-color:#b4232f;box-shadow:0 0 0 3px rgba(180,35,47,.16)}
button{width:100%;height:42px;margin-top:14px;border:0;border-radius:6px;background:linear-gradient(135deg,#b4232f,#8f1d28);color:#fff;font:inherit;font-weight:600;cursor:pointer;transition:filter .15s}
button:hover{filter:brightness(1.08)}
.pw{position:relative}.pw input{padding-right:64px}
.pw .eye{position:absolute;right:6px;top:6px;width:auto;height:30px;margin:0;padding:0 10px;border-radius:4px;background:#f3f3f2;color:#343434;font-size:12px;font-weight:500}
.pw .eye:hover{filter:none;background:#e9e9e7}
.err{margin-top:12px;padding:8px 10px;border-left:2px solid #b4232f;background:#f8edee;color:#8f1d28;font-size:13px}
.foot{margin-top:18px;text-align:center;color:rgba(255,255,255,.5);font-size:12px}
</style></head>
<body><div class="bg" aria-hidden="true"><i></i><i></i><i></i></div><div class="wrap"><div class="brand"><i></i>CARTRENDS <span>AutoFlow</span></div>
<form method="post" action="/login"><h1>Sign in</h1><p>Enter your admin or super admin password.</p>
<label for="key">Password</label><div class="pw"><input id="key" type="password" name="key" autofocus autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="••••••••"><button type="button" class="eye" id="eye" aria-label="Show password" title="Show password">Show</button></div><input type="hidden" name="next" value="${esc(next)}">
<button type="submit">Open</button>${msg ? `<div class="err">${esc(msg)}</div>` : ''}</form>
<div class="foot">WhatsApp sales bot · Cartrends</div></div>
<script>try{localStorage.removeItem('dashKey')}catch(e){}
var k=document.getElementById('key'),b=document.getElementById('eye');b.onclick=function(){var s=k.type==='password';k.type=s?'text':'password';b.textContent=s?'Hide':'Show';b.setAttribute('aria-label',s?'Hide password':'Show password');b.title=b.getAttribute('aria-label');k.focus();};</script></body></html>`;
}
const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s]*$/.test(n) ? n : '/dashboard');

function mountGate(app) {
  app.use(express.urlencoded({ extended: false, limit: '4kb' }));
  app.get('/login', (req, res) => res.type('html').send(loginPage('', safeNext(req.query.next))));
  app.post('/login', (req, res) => {
    const next = safeNext(req.body && req.body.next);
    if (tooMany(req)) return res.status(429).type('html').send(loginPage('Too many wrong passwords — wait 15 minutes.', next));
    // A phone keyboard adds a space after a word: the typed password is trimmed, as the saved one is.
    const typed = String((req.body && req.body.key) || '').trim();
    if (!keyOk(typed)) {
      missed(req);
      return res.status(401).type('html').send(loginPage(config.dashboardKey ? 'Wrong password.' : 'DASHBOARD_KEY is not set on the server.', next));
    }
    signIn(res, req, typed);
    res.redirect(303, next);
  });
  app.get('/logout', (req, res) => {
    res.setHeader('Set-Cookie', [`${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`, `${SUPER_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`]);
    res.redirect(303, '/login');
  });
  app.use((req, res, next) => {
    if (OPEN_PATHS.has(req.path) || isAppAsset(req.path)) return next();
    const k = req.get('x-dashboard-key');
    if (signedIn(req)) {
      if (k && keyOk(k) && superKeyOk(k) !== cookieIsSuper(req)) signIn(res, req, k);
      return next();
    }
    if (k && !tooMany(req) && keyOk(k)) {
      signIn(res, req, k);
      return next();
    }
    if (k) missed(req);
    // No key set on this machine: the console answers only on the machine
    // itself, as it did before the port was opened.
    if (!config.dashboardKey && loopback(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'sign in with the dashboard key' });
    return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl || '/'));
  });
}

// ---- the dashboard (founder, 26 Sep) ----
// Customers created, orders placed, discounts and payments: who asked, who
// approved, where each stands. The page is public/dashboard.html; its data
// needs DASHBOARD_KEY (?key= or the x-dashboard-key header).
function mountDashboard(app, bots = {}) {
  app.get('/', (req, res) => res.redirect('/dashboard'));
  // The React dashboard; the old page stays at /dashboard/classic.
  app.get('/dashboard', (req, res) => res.sendFile(hasApp() ? APP_INDEX : path.join(__dirname, 'public', 'dashboard.html')));
  app.get('/dashboard/classic', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
  app.use('/app/assets', express.static(path.join(APP_DIR, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
  // The Excel writer the page builds its downloads with (founder, 29 Sep:
  // "dashboard data download in xlsx") - the xlsx package the server already
  // has, served from here rather than a CDN. A library, no data: open like
  // the page itself.
  app.get('/dashboard/xlsx.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(require.resolve('xlsx/dist/xlsx.full.min.js'));
  });
  // ---- POC: a customer's secondary numbers, kept by hand (core/pocBook) ----
  // Signed in, or the dashboard key — checked here as well, because the
  // dashboard's own port has no gate in front of it.
  const guard = (req, res, next) => {
    if (!config.dashboardKey) return res.status(503).json({ error: 'DASHBOARD_KEY is not set on the server' });
    const k = String(req.query.key || req.get('x-dashboard-key') || '');
    if (signedIn(req) || (!tooMany(req) && keyOk(k))) return next();
    if (k) missed(req);
    return res.status(401).json({ error: 'sign in with the dashboard key' });
  };
  const portalApi = () => require('../integrations/dealerPortal');
  const pocBook = () => require('../core/pocBook');
  // Every POC route reads the numbers as they are now.
  app.use('/api/poc', (req, res, next) => pocBook().ready().then(() => next(), () => next()));
  const rowOut = (r) => {
    const g = require('../core/agentMap').parseGroup(r.group_name);
    return { id: r.id, name: r.name, phone: r.mobile || r.phone || null, gst: r.gst_no || null, address: r.address || null, state: r.state_name || null, agent: g.agent || null, pocs: pocBook().numbersOf(r.id).length };
  };
  // Name, mobile (main or secondary) or GSTIN.
  app.get('/api/poc/search', guard, async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) return res.json({ rows: [] });
    try {
      const so = require('../core/salesOrder');
      const ten = q.replace(/\D/g, '');
      let rows;
      if (/^[6-9]\d{9}$/.test(ten.slice(-10)) && ten.length >= 10 && ten.length <= 12) rows = await so.findByKey({ phone: '91' + ten.slice(-10) });
      else if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(q)) rows = await so.findByKey({ gst: q.toUpperCase() });
      else rows = await portalApi().searchAccounts(q);
      res.json({ rows: (rows || []).slice(0, 25).map(rowOut) });
    } catch (e) {
      res.status(502).json({ error: 'portal did not answer: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  // Every customer that has secondary numbers.
  // HOW THE BOT IS DOING (core/metrics; QA review): reply times, model turns
  // and how they ended, portal latency and errors, crashes — last N hours.
  // On the dashboard's own port too, behind the same key.
  app.get('/api/metrics', guard, (req, res) => res.json(require('../core/metrics').summary(Math.min(720, Math.max(1, Number(req.query.hours) || 24)))));
  // Parts bought before, now in stock: what was worked out per chat (REPEAT_SUGGEST dry or on; core/repeatSuggest).
  app.get('/api/repeat-suggest', guard, (req, res) => res.json({ mode: require('../core/repeatSuggest').mode(), previews: require('../core/repeatSuggest').previews(Number(req.query.limit) || 300) }));
  // LLM CALLS: how many, the tokens, and what they cost — priced by LiteLLM
  // (core/llmUsage, scripts/llm/llm_cost.py). Founder, 8 Oct.
  const llm = () => require('../core/llmUsage');
  const safe = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      res.status(500).json({ error: String((e && e.message) || e).slice(0, 160) });
    }
  };
  app.get('/api/llm-usage', guard, safe((req) => llm().summary(req.query.days)));
  app.get('/api/llm-usage/calls', guard, safe(async (req) => ({ calls: await llm().recent(req.query.limit) })));
  app.get('/api/llm-usage/prompts', guard, safe(() => llm().promptSizes()));
  app.get(['/dashboard/llm', '/dashboard/records', '/dashboard/records/:tab'], (req, res) => res.sendFile(hasApp() ? APP_INDEX : path.join(__dirname, 'public', 'dashboard.html')));
  app.get('/api/poc/list', guard, (req, res) => res.json({ accounts: pocBook().all() }));
  // One customer's profile, with their secondary numbers.
  app.get('/api/poc/account/:id', guard, async (req, res) => {
    try {
      const a = await portalApi().account(req.params.id);
      if (!a) return res.status(404).json({ error: 'No such customer on the portal.' });
      const due = await require('../core/payments').dueOf({ name: a.name, buyerId: a.id }).catch(() => null);
      res.json({ profile: { ...rowOut(a), branch: a.home_branch_dealer || a.home_branch_dealer_id || null, email: a.email || null, balance: due ? due.due : null }, numbers: pocBook().numbersOf(a.id) });
    } catch (e) {
      res.status(502).json({ error: 'portal did not answer: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.post('/api/poc/account/:id/numbers', guard, express.json({ limit: '8kb' }), async (req, res) => {
    try {
      const a = await portalApi().account(req.params.id);
      if (!a) return res.status(404).json({ error: 'No such customer on the portal.' });
      const ownerOf = async (p) => {
        const r = await portalApi().lookupCustomer(p);
        return r && r.found && !r.poc ? { buyerId: r.buyerId, name: r.name } : null;
      };
      const out = await pocBook().add(
        { accountId: a.id, name: a.name, phone: a.mobile || a.phone, branchId: a.home_branch_dealer || a.home_branch_dealer_id || null, gstNo: a.gst_no || null },
        req.body && req.body.phone,
        { label: req.body && req.body.label, by: 'dashboard', ownerOf },
      );
      if (out.error) return res.status(400).json(out);
      res.json({ ok: true, numbers: pocBook().numbersOf(a.id) });
    } catch (e) {
      res.status(502).json({ error: 'could not add: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.delete('/api/poc/account/:id/numbers/:phone', guard, async (req, res) => {
    const out = await pocBook().remove(req.params.id, req.params.phone, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json({ ok: true, numbers: pocBook().numbersOf(req.params.id) });
  });

  // ---- SALES AGENTS the bot works with (core/salesAgents): add, change,
  // remove from the dashboard. Passwords go in, never come out.
  const salesAgents = () => require('../core/salesAgents');
  // Each agent with how many customers the portal's mapping gives him.
  const withCounts = (agents) => {
    const c = require('../core/agentCustomers').countsFor(agents);
    return { agents: agents.map((a) => ({ ...a, customers: c.counts ? c.counts[a.phone] || 0 : null })), countsAt: c.at, mappedTotal: c.total, countsLoading: c.loading };
  };
  app.get('/api/agents', guard, (req, res) => res.json({ ...withCounts(salesAgents().list()), portalLogins: portalApi().salesAgentLogins() || null }));
  // CUSTOMERS WITH NO AGENT (core/agentAssign): the accounts customers opened
  // themselves, the best agents for each by location, and Save.
  app.get('/api/agents/unassigned', guard, async (req, res) => {
    try {
      res.json(await require('../core/agentAssign').list());
    } catch (e) {
      res.status(500).json({ error: 'not read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  // EVERY CUSTOMER AND THEIR AGENT (core/agentCustomers.table; founder, 30 Nov): mapped / not mapped, GST, phone.
  //   GET /api/agents/customers?q=&mapping=all|agent|other|none|unmapped&gst=all|yes|no&phone=all|yes|no&agent=&offset=&limit=
  //   &format=csv -> the whole filtered list as a CSV file.
  app.get('/api/agents/customers', guard, (req, res) => {
    const qy = req.query || {};
    const csv = qy.format === 'csv';
    const t = require('../core/agentCustomers').table({ ...qy, limit: csv ? 'all' : qy.limit });
    if (!t) return res.json({ rows: [], matched: 0, counts: null, at: null, loading: true });
    if (!csv) return res.json(t);
    const cell = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const label = { agent: 'Mapped to sales agent', other: 'Agent not on sales team', none: 'Not mapped' };
    const lines = [['Account', 'Customer', 'Mobile', 'GST', 'City', 'State', 'Mapping', 'Sales agent', 'Portal agent'].join(',')];
    for (const r of t.rows) lines.push([r.id, r.name, r.phone, r.gst, r.city, r.state, label[r.mapping], r.agent, r.portalAgentName || r.portalAgent].map(cell).join(','));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="customers-agent-mapping.csv"');
    res.send('﻿' + lines.join('\r\n'));
  });
  app.post('/api/agents/customers/refresh', guard, async (req, res) => {
    const ac = require('../core/agentCustomers');
    ac.refresh().catch(() => {});
    res.json({ ok: true, refreshing: true });
  });
  app.post('/api/agents/assign', guard, express.json({ limit: '4kb' }), async (req, res) => {
    const b = req.body || {};
    const out = await require('../core/agentAssign')
      .assign({ accountId: b.accountId, customer: b.customer, agentPhone: b.agentPhone, by: 'dashboard' })
      .catch((e) => ({ ok: false, why: String((e && e.message) || e).slice(0, 120) }));
    res.status(out.ok ? 200 : 400).json(out);
  });
  // How each agent uses the bot: features used, not used, not finished
  // (core/agentLeaderboard).
  app.get('/api/agents/leaderboard', guard, (req, res) => {
    const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
    try {
      res.json(require('../core/agentLeaderboard').build({ days }));
    } catch (e) {
      res.status(500).json({ error: 'leaderboard not built: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  // ONE AGENT'S CUSTOMERS from the portal mapping, for the dashboard's agent report (founder, 17 Nov).
  app.get('/api/agents/customers', guard, (req, res) => {
    const ten = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
    const a = salesAgents().list().find((x) => String(x.phone || '').replace(/\D/g, '').slice(-10) === ten);
    if (!ten || !a) return res.status(404).json({ error: 'no such sales agent' });
    const out = require('../core/agentCustomers').customersOf(a);
    if (!out) return res.json({ customers: null, loading: true });
    res.json(out);
  });
  app.post('/api/agents', guard, express.json({ limit: '8kb' }), (req, res) => {
    const out = salesAgents().save(req.body || {}, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json({ ...out, ...withCounts(salesAgents().list()) });
  });
  // SYNC FROM THE PORTAL (core/salesAgents.syncFromPortal): each agent's number as the portal has it, on the button only.
  app.post('/api/agents/sync-portal', guard, async (req, res) => {
    try {
      const users = await portalApi().portalUsers({ fresh: true });
      if (!users || !users.length) return res.status(502).json({ error: 'The Dealer Portal did not give its list of users — try again in a minute.' });
      const out = salesAgents().syncFromPortal(users, { by: 'dashboard sync' });
      res.json({ ...out, ...withCounts(salesAgents().list()) });
    } catch (e) {
      res.status(500).json({ error: 'Not synced: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.delete('/api/agents/:phone', guard, (req, res) => {
    const out = salesAgents().remove(req.params.phone, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json({ ok: true, ...withCounts(salesAgents().list()) });
  });

  // ---- PART TREND, LIVE (founder, 7 Dec: "make a tab in dashboard which show live trend report and it has filter"):
  // core/monthTrend over a period ending today, every part as a row; the page filters it. Kept 10 minutes (the Dealer
  // Portal's order list is slow to read); ?refresh=1 makes it again.
  const trendCache = new Map(); // from -> { at, rows, meta }
  const trendMonths = () => {
    const out = [];
    const d = new Date();
    for (let i = 0; i < 6; i++) {
      const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
      out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return out; // this month first; six months back (older enquiries are archived, orders kept a year — founder, 8 Dec)
  };
  const trendOf = async (from, refresh) => {
    const hit = trendCache.get(from);
    if (hit && !refresh && Date.now() - hit.at < 10 * 60 * 1000) return hit;
    const mt = require('../core/monthTrend');
    const r = await mt.build(new Date(), { from });
    const rows = r.parts.map((e) => ({
      part: e.part,
      name: e.name || '',
      asked: e.asked,
      ordered: e.ordered,
      customers: e.customers,
      notInStock: e.notInStock,
      orders: e.orders,
      trend: e.trend,
      minStock: e.minStock,
    }));
    const out = { at: Date.now(), rows, meta: { from, months: r.months, enquiries: r.enquiries, orders: r.orders, partMonth: r.partMonth, ordersError: r.ordersError }, raw: r };
    trendCache.set(from, out);
    return out;
  };
  const trendFrom = (q) => {
    const ok = trendMonths();
    return ok.includes(String(q || '')) ? String(q) : ok[1];
  };
  app.get('/api/part-trend', guard, async (req, res) => {
    try {
      const t = await trendOf(trendFrom(req.query.from), req.query.refresh === '1');
      res.set('Cache-Control', 'no-store');
      res.json({ ...t.meta, at: new Date(t.at).toISOString(), choices: trendMonths(), rows: t.rows });
    } catch (e) {
      res.status(500).json({ error: 'The trend could not be made: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  // The PDF of what the page shows: the same period, only the parts it lists (?parts=A,B,…, at most 2,000).
  app.post('/api/part-trend/pdf', guard, express.json({ limit: '512kb' }), async (req, res) => {
    try {
      const t = await trendOf(trendFrom(req.body && req.body.from), false);
      const want = Array.isArray(req.body && req.body.parts) ? new Set(req.body.parts.slice(0, 2000).map(String)) : null;
      const r = { ...t.raw, parts: want ? t.raw.parts.filter((p) => want.has(String(p.part))) : t.raw.parts };
      const buf = await require('../core/monthTrend').pdf(r);
      res.set('Content-Disposition', `attachment; filename="Cartrends part trend ${t.meta.months[0]} to ${t.meta.months[t.meta.months.length - 1]}.pdf"`);
      res.set('Cache-Control', 'no-store');
      res.type('application/pdf').send(buf);
    } catch (e) {
      res.status(500).json({ error: 'The PDF could not be made: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });

  // ---- TODAY'S STOCK (founder, 28 Nov: "also show the todays stock on dashboard which has complete stock file and brand
  // wise file it also downloadable"): the warehouse report's file and its brand PDFs (core/stockLists).
  const stockLists = () => require('../core/stockLists');
  app.get('/api/stock-lists', guard, (req, res) => res.json(stockLists().summary()));
  app.get('/api/stock-lists/full', guard, (req, res) => {
    const f = stockLists().fullFile();
    if (!f) return res.status(404).json({ error: "Today's stock list is not in yet." });
    res.set('Content-Disposition', `attachment; filename="${String(f.name).replace(/[^A-Za-z0-9._ -]+/g, '_')}"`);
    res.set('Cache-Control', 'no-store');
    res.type('text/csv').sendFile(f.path);
  });
  app.get('/api/stock-lists/brand/:brand', guard, (req, res) => {
    const xl = String(req.query.format || '').toLowerCase() === 'xlsx';
    const brand = String(req.params.brand || '').toUpperCase();
    const pdf = xl ? stockLists().excelOf(brand) : stockLists().pdfOf(brand);
    if (!pdf) return res.status(404).json({ error: 'No stock list for that brand today.' });
    res.set('Content-Disposition', `attachment; filename="${pdf.filename.replace(/[^A-Za-z0-9._ -]+/g, '_')}"`);
    res.set('Cache-Control', 'no-store');
    res.type(xl ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf').send(pdf.buffer);
  });

  // ---- REPLENISHMENT (Inventory Intelligence M21): advisory stock plan, staff only, behind INVENTORY_DASHBOARD_ENABLED.
  require('./inventoryRoutes').mount(app, { guard, requireSuper, isSuper });

  // ---- CUSTOMER GROUPS (founder, 19 Nov): who joins a new customer's group, and people added to or removed from
  // any group the group number is in (core/groupMembers). Adding and removing: Super Admin only (founder, 3 Dec).
  const gm = () => require('../core/groupMembers');
  app.get('/api/customer-groups/defaults', guard, (req, res) => res.json({ defaults: gm().defaults(), agents: salesAgents().list().filter((a) => a.salesTeam).map((a) => ({ phone: a.phone, name: a.name || a.username || a.phone })) }));
  app.put('/api/customer-groups/defaults', guard, express.json({ limit: '16kb' }), (req, res) => {
    const out = gm().saveDefaults(req.body || {}, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json(out);
  });
  app.get('/api/customer-groups', guard, async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().toLowerCase();
      const all = await gm().list({ fresh: req.query.fresh === '1' });
      // Made today (founder, 3 Dec): the count since midnight India time; ?when=today lists only those, newest first.
      const IST = 330 * 60 * 1000;
      const dayStart = Math.floor((Date.now() + IST) / 86400000) * 86400000 - IST;
      const isToday = (g) => g.createdAt && g.createdAt >= dayStart;
      // Who wrote when (founder, 3 Dec): a person's last message and messages per day, from the chat log; before the log
      // begins, Whapi's last message when the group number did not send it.
      const act = gm().activity();
      const withAct = all.map((g) => {
        const a = act.groups[g.id] || null;
        const whapiPerson = g.lastAt && !g.lastFromBot ? g.lastAt : 0;
        const personAt = Math.max((a && a.at) || 0, whapiPerson) || null;
        return { ...g, personAt, personBy: a && a.at >= whapiPerson ? a.by : null, days: (a && a.days) || {} };
      });
      let hit = q ? withAct.filter((g) => [g.name, g.customer, g.id].join(' ').toLowerCase().includes(q)) : withAct;
      if (req.query.when === 'today') hit = hit.filter(isToday).sort((a, b) => b.createdAt - a.createdAt);
      res.json({ total: all.length, today: all.filter(isToday).length, logSince: act.since, at: Date.now(), groups: hit });
    } catch (e) {
      res.status(502).json({ error: 'The group list could not be read: ' + String(e.message || e).slice(0, 120) });
    }
  });
  // THE AUTO-GROUP QUEUE (core/autoGroup; founder, 17 Dec): what waits, the next batch, the groups made; and a new order.
  // CUSTOMER MEMORY (founder, 17 Dec): each chat's profile (editable, every version kept) and its episodes (core/memory).
  app.get('/api/memory/chats', guard, async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    const all = await require('../core/chatLog').historyChats({ limit: 5000 }).catch(() => []);
    const rows = all.filter((c) => !q || String(c.name || '').toLowerCase().includes(q) || (qd.length >= 4 && String(c.key).includes(qd)) || String(c.key).toLowerCase().includes(q)).slice(0, 40);
    res.json({ rows: rows.map((c) => ({ key: c.key, name: c.name || '', group: c.group, count: c.count, at: c.at })) });
  });
  app.get('/api/memory/chat', guard, async (req, res) => {
    const key = String(req.query.key || '').trim();
    if (!key) return res.status(400).json({ error: 'No chat chosen.' });
    const m = require('../core/memory');
    const [p, eps, hist, n] = await Promise.all([m.profile.get(key), m.store.recentEpisodes(key, 40), m.store.profileHistory(key, 20), m.store.countEpisodes(key)]);
    res.json({ key, profile: p.profile, locked: p.locked, updatedAt: p.updatedAt, updatedBy: p.updatedBy, episodes: eps, episodeCount: n, history: hist, fields: Object.fromEntries(Object.entries(m.profile.FIELDS).map(([k, v]) => [k, { list: v[0] === 'list', max: v[1], about: v[2] }])), on: { episodes: m.episodes.on(), recall: m.on(), profile: m.profile.on() } });
  });
  app.put('/api/memory/chat', guard, express.json({ limit: '16kb' }), async (req, res) => {
    const b = req.body || {};
    const out = await require('../core/memory').profile.edit(String(b.key || ''), b.patch || {}, { by: isSuper(req) ? 'Super Admin' : 'an admin', unlock: Array.isArray(b.unlock) ? b.unlock : [] });
    if (out.error) return res.status(400).json(out);
    res.json(out);
  });
  // PRIORITY CUSTOMERS (founder, 17 Dec): the top-100 list; admins told of their orders and hand-offs (core/priorityCustomers).
  app.get('/api/priority-customers', guard, (req, res) => res.json({ max: require('../core/priorityCustomers').MAX, list: require('../core/priorityCustomers').list(), alerts: String(process.env.PRIORITY_ALERTS || 'on').toLowerCase() !== 'off' }));
  app.get('/api/priority-customers/search', guard, (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ rows: [] });
    const t = require('../core/agentCustomers').table({ q, limit: 20 });
    if (!t) return res.json({ rows: [], loading: true });
    res.json({ rows: (t.rows || []).slice(0, 20).map((r) => ({ accountId: r.id, name: r.name, phone: r.phone, city: r.city, agent: r.agent })) });
  });
  app.post('/api/priority-customers', guard, express.json({ limit: '4kb' }), (req, res) => {
    const out = require('../core/priorityCustomers').add(req.body || {}, isSuper(req) ? 'Super Admin' : 'an admin');
    if (out.error) return res.status(400).json(out);
    res.json({ ...out, list: require('../core/priorityCustomers').list() });
  });
  app.put('/api/priority-customers', guard, express.json({ limit: '16kb' }), (req, res) => {
    const out = require('../core/priorityCustomers').reorder((req.body || {}).order, isSuper(req) ? 'Super Admin' : 'an admin');
    if (out.error) return res.status(400).json(out);
    res.json({ ...out, list: require('../core/priorityCustomers').list() });
  });
  app.delete('/api/priority-customers/:key', guard, (req, res) => {
    const out = require('../core/priorityCustomers').remove(req.params.key, isSuper(req) ? 'Super Admin' : 'an admin');
    if (out.error) return res.status(404).json(out);
    res.json({ ...out, list: require('../core/priorityCustomers').list() });
  });
  // ENQUIRY VS FULFILMENT, LIVE AND EARLIER DAYS (founder, 19 Dec; core/fulfilmentView): the 9 pm PDF's figures.
  const fulfilment = (what) => async (req, res) => {
    const view = require('../core/fulfilmentView');
    const day = String(req.query.day || '') || view.today();
    if (!view.valid(day)) return res.status(400).json({ error: 'Pick a day from the calendar.' });
    res.set('Cache-Control', 'no-store');
    try {
      await what(view, { day, priority: req.query.priority === '1' }, res);
    } catch (e) {
      store.log('report', 'fulfilment on the dashboard: ' + String((e && e.message) || e).slice(0, 160));
      res.status(500).json({ error: 'The report could not be made. Try again in a minute.' });
    }
  };
  app.get('/api/fulfilment', guard, fulfilment(async (view, q, res) => res.json({ ...(await view.day(q.day, q)), at: new Date().toISOString() })));
  app.get('/api/fulfilment/days', guard, fulfilment(async (view, q, res) => res.json({ today: view.today(), days: await view.history(q) })));
  app.get('/api/fulfilment/pdf', guard, fulfilment(async (view, q, res) => {
    const buf = await require('../core/brandFulfilment').pdf(await view.day(q.day, q));
    res.set('Content-Disposition', `attachment; filename="Cartrends enquiry vs fulfilment ${q.day}${q.priority ? ' priority customers' : ''}.pdf"`);
    res.type('application/pdf').send(buf);
  }));
  app.get('/api/customer-groups/queue', guard, (req, res) => res.json(require('../core/autoGroup').queueView()));
  app.put('/api/customer-groups/queue', guard, express.json({ limit: '64kb' }), (req, res) => {
    const by = String((req.body && req.body.by) || '').trim().slice(0, 40) || (isSuper(req) ? 'Super Admin' : 'an admin');
    const r = require('../core/autoGroup').reorder(req.body && req.body.order, by);
    if (r.error) return res.status(400).json({ ok: false, error: r.error });
    res.json({ ok: true, ...require('../core/autoGroup').queueView() });
  });
  // "Make group" on one customer in the queue (17 Dec): tried now; the answer says made or why not.
  app.post('/api/customer-groups/queue/:id/make', guard, async (req, res) => {
    const ag = require('../core/autoGroup');
    const r = await ag.makeOne(req.params.id, isSuper(req) ? 'Super Admin' : 'an admin').catch((e) => ({ ok: false, error: 'The group could not be made just now.', _e: String((e && e.message) || e) }));
    if (r._e) require('../store').log('auto-group', 'make group: ' + r._e.slice(0, 120));
    if (!r.ok) return res.status(409).json({ ok: false, error: r.error });
    res.json({ ok: true, made: r.made, name: r.name, why: r.why || null, ...ag.queueView() });
  });
  // "Try now": the WhatsApp-limit pause lifted and the queue run at once (17 Dec).
  app.post('/api/customer-groups/queue/try-now', guard, (req, res) => {
    const r = require('../core/autoGroup').tryNow(isSuper(req) ? 'Super Admin' : 'an admin');
    if (!r.ok) return res.status(503).json({ ok: false, error: 'Groups cannot be made from here right now.' });
    res.json({ ok: true, ...require('../core/autoGroup').queueView() });
  });
  app.get('/api/customer-groups/:id/members', guard, async (req, res) => {
    try {
      res.json(await gm().members(req.params.id));
    } catch (e) {
      res.status(502).json({ error: 'The group could not be read: ' + String(e.message || e).slice(0, 120) });
    }
  });
  // Any signed-in admin adds (founder, 15 Dec: "make admin also able to add number in any group"); removing stays Super Admin.
  app.post('/api/customer-groups/:id/members', guard, express.json({ limit: '4kb' }), async (req, res) => {
    const out = await gm().add(req.params.id, (req.body || {}).phone, { by: isSuper(req) ? 'dashboard' : 'dashboard (admin)' });
    if (out.error) return res.status(400).json(out);
    res.json(await gm().members(req.params.id).catch(() => out));
  });
  app.post('/api/customer-groups/:id/customer', guard, express.json({ limit: '2kb' }), async (req, res) => {
    const out = await gm().link(req.params.id, (req.body || {}).accountId, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json({ ...out, ...(await gm().members(req.params.id).catch(() => ({})))});
  });
  app.delete('/api/customer-groups/:id/members/:phone', guard, requireSuper, async (req, res) => {
    const out = await gm().remove(req.params.id, req.params.phone, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json(await gm().members(req.params.id).catch(() => out));
  });

  // ---- APPROVAL ROUTING (founder, 17 Nov): which category of approval goes to whom, who is only told of the
  // decision, and new categories / sub-categories (core/approvalRoutes).
  const routes = () => require('../core/approvalRoutes');
  const routesOut = () => ({ categories: routes().all(), reports: require('../core/reportRecipients').all(), agents: salesAgents().list().filter((a) => a.salesTeam).map((a) => ({ phone: a.phone, name: a.name || a.username || a.phone })) });
  // Super Admin only (founder, 17 Nov: "make this feature only access by super admin").
  app.get('/api/approval-routes', guard, requireSuper, (req, res) => res.json(routesOut()));
  app.put('/api/approval-routes', guard, requireSuper, express.json({ limit: '64kb' }), (req, res) => {
    // Who gets each report (core/reportRecipients), saved with the categories (founder, 19 Nov).
    if (req.body && req.body.reports) {
      const r = require('../core/reportRecipients').save(req.body.reports, { by: 'dashboard' });
      if (r.error) return res.status(400).json(r);
    }
    const out = req.body && req.body.categories ? routes().save(req.body || {}, { by: 'dashboard' }) : { ok: true };
    if (out.error) return res.status(400).json(out);
    res.json({ ok: true, ...routesOut() });
  });
  // BULK DISCOUNT: a part's discount for every customer (core/bulkRules; founder, 19 Nov) — Super Admin only.
  app.get('/api/bulk-discount/parts', guard, requireSuper, async (req, res) => {
    try {
      res.json({ parts: await require('../core/bulkRules').parts(req.query.q) });
    } catch (e) {
      res.status(500).json({ error: 'not read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.get('/api/bulk-discount/rules', guard, requireSuper, async (req, res) => {
    try {
      res.json(await require('../core/bulkRules').rulesFor(req.query.part));
    } catch (e) {
      res.status(500).json({ error: 'not read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.get('/api/bulk-discount', guard, requireSuper, async (req, res) => {
    try {
      res.json({ rules: await require('../core/bulkRules').list() });
    } catch (e) {
      res.status(500).json({ error: 'not read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.post('/api/bulk-discount', guard, requireSuper, express.json({ limit: '8kb' }), async (req, res) => {
    const out = await require('../core/bulkRules').save(req.body || {}, { by: 'dashboard' }).catch((e) => ({ ok: false, why: String((e && e.message) || e).slice(0, 160) }));
    if (!out.ok) return res.status(400).json(out);
    // To the Universal discount approvers on WhatsApp (Approval categories); their OK puts it on the portal.
    const sent = bots.customer && bots.customer.bulkRuleToApprovers ? await bots.customer.bulkRuleToApprovers(out.rule).catch((e) => ({ ok: false, why: String((e && e.message) || e).slice(0, 120) })) : { ok: false, why: 'the bot is not running here' };
    res.json({ ...out, sent });
  });
  // BEAT ROUTES SET ON THE DASHBOARD (core/beatStore; founder, 19 Nov) — Super Admin only.
  app.get('/api/beats', guard, requireSuper, (req, res) => {
    const br = require('../core/beatRoute');
    const bs = require('../core/beatStore');
    const team = salesAgents().list().filter((a) => a.salesTeam).map((a) => ({ phone: a.phone, name: a.name || a.username || a.phone, login: a.username || null }));
    const agentPhone = String(req.query.agent || '').replace(/\D/g, '');
    let beat = null;
    if (agentPhone) {
      const a = team.find((x) => String(x.phone).replace(/\D/g, '').slice(-10) === agentPhone.slice(-10)) || { name: '' };
      const b = br.beatOf(agentPhone.length === 10 ? '91' + agentPhone : agentPhone);
      beat = b ? { source: b.source || null, importedAt: b.importedAt || null, fromDashboard: Boolean(bs.agents()['91' + agentPhone.slice(-10)]), customers: bs.match(b.customers || [], a) } : { customers: [] };
    }
    res.json({ agents: team, time: bs.timeOf(), beat });
  });
  app.get('/api/beats/template', guard, requireSuper, (req, res) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="Beat route template.csv"');
    res.send('\uFEFF' + require('../core/beatStore').TEMPLATE);
  });
  app.post('/api/beats/parse', guard, requireSuper, express.json({ limit: '8mb' }), (req, res) => {
    const b = req.body || {};
    try {
      const buf = Buffer.from(String(b.file || ''), 'base64');
      if (!buf.length) return res.status(400).json({ error: 'No file.' });
      const rows = require('../core/beatStore').parseFile(buf, String(b.filename || ''));
      if (!rows.length) return res.status(400).json({ error: 'No customer rows found — the file needs the columns Customer Name, Phone Number, Agent Name, Days, Full Address.' });
      const a = salesAgents().list().find((x) => String(x.phone).replace(/\D/g, '').slice(-10) === String(b.agent || '').replace(/\D/g, '').slice(-10)) || { name: '' };
      res.json({ rows: require('../core/beatStore').match(rows, { name: a.name || a.username || '' }) });
    } catch (e) {
      res.status(400).json({ error: 'The file could not be read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.get('/api/beats/customers', guard, requireSuper, (req, res) => res.json({ customers: require('../core/agentChange').customers(req.query.q) }));
  app.put('/api/beats', guard, requireSuper, express.json({ limit: '2mb' }), (req, res) => {
    const b = req.body || {};
    const out = require('../core/beatStore').save(b.agent, b.rows, { by: 'dashboard', source: String(b.source || 'dashboard').slice(0, 80) });
    if (out.error) return res.status(400).json(out);
    res.json(out);
  });
  app.delete('/api/beats', guard, requireSuper, (req, res) => res.json(require('../core/beatStore').remove(req.query.agent, { by: 'dashboard' })));
  app.put('/api/beats/time', guard, requireSuper, express.json({ limit: '1kb' }), (req, res) => {
    const out = require('../core/beatStore').setTime(req.body && req.body.time, { by: 'dashboard' });
    if (out.error) return res.status(400).json(out);
    res.json(out);
  });
  // A CUSTOMER'S AGENT CHANGE, ASKED OF THE SUPER ADMIN WITH A REASON (core/agentChange; founder, 19 Nov).
  app.get('/api/agent-change', guard, requireSuper, async (req, res) => {
    try {
      res.json({ requests: await require('../core/agentChange').list(), agents: require('../core/agentChange').agents() });
    } catch (e) {
      res.status(500).json({ error: 'not read: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });
  app.get('/api/agent-change/customers', guard, requireSuper, (req, res) => res.json({ customers: require('../core/agentChange').customers(req.query.q) }));
  app.post('/api/agent-change', guard, requireSuper, express.json({ limit: '4kb' }), async (req, res) => {
    const b = req.body || {};
    const out = await require('../core/agentChange').send({ accountId: b.accountId, agentPhone: b.agentPhone, reason: b.reason, by: 'dashboard' }).catch((e) => ({ ok: false, why: String((e && e.message) || e).slice(0, 120) }));
    res.status(out.ok ? 200 : 400).json(out);
  });
  // WHO GETS EACH REPORT, AND WHEN (core/reportRecipients) — on the Agent / customer report tab (founder, 19 Nov).
  const reportsOut = () => ({ reports: require('../core/reportRecipients').all(), agents: salesAgents().list().filter((a) => a.salesTeam).map((a) => ({ phone: a.phone, name: a.name || a.username || a.phone })) });
  app.get('/api/report-recipients', guard, requireSuper, (req, res) => res.json(reportsOut()));
  app.put('/api/report-recipients', guard, requireSuper, express.json({ limit: '16kb' }), (req, res) => {
    const r = require('../core/reportRecipients').save((req.body && req.body.reports) || {}, { by: 'dashboard' });
    if (r.error) return res.status(400).json(r);
    res.json({ ok: true, ...reportsOut() });
  });
  app.delete('/api/approval-routes', guard, requireSuper, (req, res) => {
    routes().reset({ by: 'dashboard' });
    require('../core/reportRecipients').reset({ by: 'dashboard' });
    res.json({ ok: true, ...routesOut() });
  });

  // ---- DOWNLOADS from the dashboard (founder, 13 Oct): a new customer's
  // shop photo, and the SO PDF of a punched order.
  app.get('/api/dashboard/shop-photo/:id', guard, (req, res) => {
    const id = String(req.params.id || '').toUpperCase();
    const ev = require('../core/approvalLog').forId(id);
    const asked = (ev || []).find((e) => e.event === 'requested') || {};
    const got = require('../core/shopPhotos').find({ id, phone: asked.phone, agentPhone: asked.agentPhone, requestedAt: asked.at });
    if (!got) return res.status(404).json({ error: 'No shop photo is kept for ' + id + '.' });
    const name = String(asked.customer || id).replace(/[^A-Za-z0-9 _.-]+/g, '').trim().slice(0, 60) || id;
    res.set('Content-Type', got.mime);
    res.set('Content-Disposition', `attachment; filename="${name} - shop photo${require('path').extname(got.file)}"`);
    res.sendFile(got.file);
  });
  // A payment's photo from the payment register (core/paymentRegister), by its file name.
  app.get('/api/dashboard/payment-photo/:name', guard, (req, res) => {
    const name = String(req.params.name || '');
    if (!/^PAY-[A-Z0-9]+-\d+-[0-9TZ-]+\.(jpg|png|webp|pdf)$/.test(name)) return res.status(400).json({ error: 'Not a payment photo.' });
    const file = require('path').join(require('../core/paymentRegister').photoDir(), name);
    if (!require('fs').existsSync(file)) return res.status(404).json({ error: 'That photo is not kept.' });
    if (req.query.download) res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(file);
  });
  app.get('/api/dashboard/order-pdf/:portalOrder', guard, async (req, res) => {
    const id = String(req.params.portalOrder || '').replace(/\D/g, '');
    if (!id) return res.status(400).json({ error: 'a portal order number is needed' });
    try {
      const pdf = await portalApi().soPdf(id);
      if (!pdf) return res.status(404).json({ error: 'Odoo has no SO PDF for order ' + id + ' yet — the portal makes it a little after the punch.' });
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', `attachment; filename="Order ${id} - SO ${pdf.name}.pdf"`);
      res.send(pdf.buffer);
    } catch (e) {
      res.status(502).json({ error: 'the portal did not give the PDF: ' + String((e && e.message) || e).slice(0, 120) });
    }
  });

  app.get('/api/dashboard', async (req, res) => {
    const key = String(req.query.key || req.get('x-dashboard-key') || '');
    if (!config.dashboardKey) return res.status(503).json({ error: 'DASHBOARD_KEY is not set on the server' });
    if (!signedIn(req)) {
      if (tooMany(req)) return res.status(429).json({ error: 'too many wrong keys — wait 15 minutes' });
      if (!keyOk(key)) {
        missed(req);
        return res.status(401).json({ error: 'wrong key' });
      }
      // The same key opens the console: the dashboard's "Console" link
      // needs no second sign-in.
      signIn(res, req, key);
    } else if (keyOk(key) && superKeyOk(key) !== cookieIsSuper(req)) {
      // Signed in as one role, this key is the other: the console sends no key,
      // so the role has to be on a cookie.
      signIn(res, req, key);
    }
    try {
      // AT ONCE (founder, 2 Nov: "make dashboard and console open fast"): the last
      // result now, a fresh one in the background (dashboardData.liveCached). The role
      // is this visitor's, so it goes on here, not in what is kept.
      const c = await require('../core/dashboardData').liveCached();
      res.set('X-Data-Age', String(Math.round((Date.now() - c.at) / 1000)));
      res.type('application/json').send(c.text.slice(0, -1) + ',"superAdmin":' + Boolean(isSuper(req, key)) + '}');
    } catch (e) {
      res.status(500).json({ error: String((e && e.message) || e) });
    }
  });
}

// WHO CALLED (founder, 23 Oct: "which another app sent the bot?" — nothing
// said). Its address, and its name: x-app-name / body.app when it gives one,
// else its user agent.
function caller(req) {
  const ip = String(req.get('x-forwarded-for') || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || req.ip || '?';
  const b = req.body || {};
  const app = String(req.get('x-app-name') || b.app || b.source || '').trim().slice(0, 60);
  const ua = String(req.get('user-agent') || '').slice(0, 80);
  return `from ${ip}${app ? ', app ' + app : ''}${ua ? ', agent ' + ua : ''}`;
}

// ANOTHER APP MESSAGES A CUSTOMER THROUGH US — mounted on the console and on
// the public dashboard port (3011), so the other app has one fixed address.
function mountNotify(app, bots) {
  // THE DEALER PORTAL TELLS THE BOT AN ORDER'S STATUS (founder, 20 Nov: "i want to create a api for bot which is used
  // in dealer portal they call that api and order status", "also for pod"). Instead of the bot asking every 15 minutes,
  // the portal calls this when an order is invoiced, dispatched, delivered, its signed bill (POD) is uploaded, or it is
  // cancelled or returned. The bot answers at once and sends what it sends today (core/orderUpdates.onPortalEvent),
  // each message once; the 15-minute read stays as the backup. Before the gate, with its own key.
  //   POST /api/portal/order-status  { "order_id": 4178, "status": "dispatched", "buyer_id": 1234, ... }  (or { "events": [ … ] })
  //   -> 200 { ok: true, results: [{ order_id, accepted, order: "bot"|"portal", why? }] } | 400 / 401 / 429 / 503 { ok: false, error }
  app.post('/api/portal/order-status', express.json({ limit: '64kb' }), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the order status API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const body = req.body || {};
    const events = Array.isArray(body.events) ? body.events : Array.isArray(body) ? body : [body];
    if (!events.length || events.length > 100) return res.status(400).json({ ok: false, error: 'send one event, or "events" with 1 to 100' });
    const ou = require('../core/orderUpdates');
    const checked = events.map((e) => ou.checkPortalEvent(e));
    const bad = checked.find((c) => c.error);
    if (bad && events.length === 1) return res.status(400).json({ ok: false, error: bad.error });
    store.log('order-status-api', `${events.length} event(s) — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : `${c.ev.order_id} ${c.ev.status}`)).join(', ').slice(0, 300));
    const results = checked.map((c, i) => (c.error ? { order_id: (events[i] || {}).order_id || null, accepted: false, why: c.error } : { order_id: c.ev.order_id, accepted: true, order: ou.whoseOrder(c.ev) }));
    res.json({ ok: true, results });
    // After the answer: the portal never waits for WhatsApp.
    const bot = bots && bots.customer;
    (async () => {
      for (const c of checked) if (!c.error) await ou.onPortalEvent(bot, c.ev).catch((e) => store.log('order-status-api', `order ${c.ev.order_id}: failed — ` + String((e && e.message) || e).slice(0, 150)));
    })();
  });

  // A NEW CUSTOMER MADE ON THE DEALER PORTAL (founder, 17 Dec: "create a post api for dealer portal where portal send new
  // customer created on dealer portal and customer information"). The order-status key. The bot knows them at once,
  // makes their WhatsApp group and tells their agent (core/portalNewCustomer). docs/api/portal-new-customer-api.md.
  //   POST /api/portal/new-customer  { "buyer_id": 8812, "name": "…", "mobile": "98xxxxxxxx", "gst_no": "…", … }  (or { "customers": [ … ] })
  //   -> 200 { ok: true, results: [{ buyer_id, accepted, already?, why? }] } | 400 / 401 / 429 / 503 { ok: false, error }
  app.post('/api/portal/new-customer', express.json({ limit: '256kb' }), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the Dealer Portal API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const body = req.body || {};
    const list = Array.isArray(body.customers) ? body.customers : Array.isArray(body) ? body : [body];
    if (!list.length || list.length > 50) return res.status(400).json({ ok: false, error: 'send one customer, or "customers" with 1 to 50' });
    const nc = require('../core/portalNewCustomer');
    const checked = list.map((x) => nc.check(x));
    if (list.length === 1 && checked[0].error) return res.status(400).json({ ok: false, error: checked[0].error });
    const results = checked.map((c, i) =>
      c.error ? { buyer_id: (list[i] || {}).buyer_id || (list[i] || {}).customer_id || null, accepted: false, why: c.error } : { buyer_id: c.c.id, accepted: true, ...(nc.already(c.c.id) ? { already: true } : {}) },
    );
    store.log('new-customer-api', `${list.length} customer(s) — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : `${c.c.id} ${c.c.name}`)).join(', ').slice(0, 300));
    res.json({ ok: true, results });
    // After the answer: the portal never waits for WhatsApp.
    const bot = bots && bots.customer;
    (async () => {
      for (const c of checked) if (!c.error) await nc.onNew(bot, c.c).catch((e) => store.log('new-customer-api', `${c.c.id}: failed — ` + String((e && e.message) || e).slice(0, 120)));
    })();
  });

  // A SALES AGENT'S SHOP VISIT (founder, 21 Dec: "Based on checkOut msg we will send to customer appropriate msg to
  // customer group ... write a post api for dealer portal"). The order-status key. A check-in is kept; at check-out the
  // agent's notes are read and one short message goes to the customer's group (core/visitNotice).
  // docs/api/portal-visit-api.md.
  //   POST /api/portal/visit  { "event": "check_out", "visit_id": "…", "buyer_id": 8812, "customer_mobile": "…",
  //                             "check_out_at": "2026-12-16T12:40:00", "communication": ["Payment Monday ko", "No order"] }
  //   -> 200 { ok: true, results: [{ visit_id, accepted, already?, why? }] } | 400 / 401 / 429 / 503 { ok: false, error }
  app.post('/api/portal/visit', express.json({ limit: '64kb' }), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the Dealer Portal API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const body = req.body || {};
    const list = Array.isArray(body.visits) ? body.visits : Array.isArray(body) ? body : [body];
    if (!list.length || list.length > 50) return res.status(400).json({ ok: false, error: 'send one visit, or "visits" with 1 to 50' });
    const vn = require('../core/visitNotice');
    const checked = list.map((x) => vn.check(x));
    if (list.length === 1 && checked[0].error) return res.status(400).json({ ok: false, error: checked[0].error });
    const results = checked.map((c, i) =>
      c.error ? { visit_id: (list[i] || {}).visit_id || null, accepted: false, why: c.error } : { visit_id: c.ev.visitId, accepted: true, ...(c.ev.event === 'check_out' && vn.already(c.ev) ? { already: true } : {}) },
    );
    store.log('visit-api', `${list.length} visit(s) — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : `${c.ev.event} ${c.ev.customer || c.ev.buyerId || c.ev.mobile}`)).join(', ').slice(0, 300));
    res.json({ ok: true, results });
    // After the answer: the portal never waits for WhatsApp.
    const bot = bots && bots.customer;
    (async () => {
      for (const c of checked) if (!c.error) await vn.onEvent(bot, c.ev).catch((e) => store.log('visit-api', `${c.ev.key}: failed — ` + String((e && e.message) || e).slice(0, 120)));
    })();
  });

  // WHAT A CUSTOMER USUALLY BUYS, FROM THE DEALER PORTAL (founder, 14 Dec: "create a post api for dealer portal where
  // they give information what usually customer bought from us and using that data bot nudge to customer"). The same
  // key as the order status. Each customer's list replaces the last one sent for them; the repeat pitch
  // (core/repeatSuggest) reads only this. docs/portal-purchase-history-api.md.
  //   POST /api/portal/purchase-history  { "customers": [ { "buyer_id": 7741, "parts": [ { "part_no": "…", "times_bought": 12,
  //        "total_qty": 30, "last_bought": "2026-12-01" } ] } ] }
  //   -> 200 { ok: true, results: [{ buyer_id, accepted, parts, skipped?, why? }], stored } | 400 / 401 / 429 / 503 { ok: false, error }
  const readJson = express.json({ limit: '5mb' });
  app.post('/api/portal/purchase-history', (req, res, next) => readJson(req, res, (e) => (e ? res.status(e.status === 413 ? 413 : 400).json({ ok: false, error: e.status === 413 ? 'too large — at most 5 MB in one call; send the customers in parts' : 'the body is not valid JSON' }) : next())), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the portal API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const pp = require('../core/portalPurchases');
    let r;
    try {
      r = pp.receive(req.body);
    } catch (e) {
      store.log('purchase-history-api', `not kept — ${String((e && e.message) || e).slice(0, 150)}`);
      return res.status(500).json({ ok: false, error: 'could not be kept just now — send it again' });
    }
    if (r.error) return res.status(400).json({ ok: false, error: r.error });
    const ok = r.results.filter((x) => x.accepted);
    store.log('purchase-history-api', `${r.results.length} customer(s), ${ok.length} kept (${ok.reduce((n, x) => n + x.parts, 0)} part rows) — ${caller(req)}`);
    res.json({ ok: true, results: r.results, stored: pp.stats() });
  });

  // LOSS BILLING AND DISCOUNT REQUESTS RAISED ON THE DEALER PORTAL (founder, 30 Nov: "i want diffrent api for loss
  // billing and discount approval" -> "build it"). The same key as the order status. The bot answers at once; a minute
  // later Prateek Sir gets the request (LOSS-n / DISC-n) and his OK or NO is pressed on the portal with the Super Admin
  // login (core/portalApprovals). Each request once; one the bot raised itself is left to its own flow.
  //   POST /api/portal/loss-approval      { "request_number": "REQ-…", "customer_name": "…", "lines": [ … ], ... }
  //   POST /api/portal/discount-approval  { "rule_id": 6191, "customer_name": "…", "discount_percent": 12, ... }
  //   (or { "events": [ … ] })  -> 200 { ok: true, results: [{ ref, accepted, already?, why? }] } | 400 / 401 / 429 / 503
  for (const [route, kind] of [['/api/portal/loss-approval', 'loss'], ['/api/portal/discount-approval', 'discount']]) {
    app.post(route, express.json({ limit: '256kb' }), (req, res) => {
      const key = (config.portalStatus || {}).apiKey;
      if (!key) return res.status(503).json({ ok: false, error: 'this API is not switched on here' });
      if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
      if (!sameSecret(req.get('x-api-key') || '', key)) {
        missed(req);
        return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
      }
      const body = req.body || {};
      const events = Array.isArray(body.events) ? body.events : Array.isArray(body) ? body : [body];
      if (!events.length || events.length > 50) return res.status(400).json({ ok: false, error: 'send one request, or "events" with 1 to 50' });
      const pa = require('../core/portalApprovals');
      const checked = events.map((e) => (kind === 'loss' ? pa.checkLoss(e) : pa.checkDiscount(e)));
      const bad = checked.find((c) => c.error);
      if (bad && events.length === 1) return res.status(400).json({ ok: false, error: bad.error });
      store.log('portal-approval', `${route} ${events.length} — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : c.ev.ref)).join(', ').slice(0, 300));
      const bot = bots && bots.customer;
      const results = checked.map((c) => {
        if (c.error) return { ref: null, accepted: false, why: c.error };
        const t = pa.take(bot, c.ev, { source: 'api' });
        return { ref: c.ev.ref, accepted: true, ...(t.already ? { already: true } : {}) };
      });
      res.json({ ok: true, results });
    });
  }

  // A PAYMENT FINANCE APPROVED ON THE PORTAL (founder, 24 Nov): card, UPI, bank, cash or cheque. The same key as the
  // order status. The customer's group hears it, else the customer and their agent (core/portalPayments), once.
  //   POST /api/portal/payment-status  { "payment_id": "RCPT-881", "account_id": 3914, "amount": 4064, "mode": "upi",
  //                                       "reference": "632815315660", "status": "approved" }  (or { "events": [ … ] })
  app.post('/api/portal/payment-status', express.json({ limit: '64kb' }), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the payment status API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const body = req.body || {};
    const events = Array.isArray(body.events) ? body.events : Array.isArray(body) ? body : [body];
    if (!events.length || events.length > 100) return res.status(400).json({ ok: false, error: 'send one payment, or "events" with 1 to 100' });
    const pp = require('../core/portalPayments');
    const checked = events.map((e) => pp.checkPush(e));
    const bad = checked.find((c) => c.error);
    if (bad && events.length === 1) return res.status(400).json({ ok: false, error: bad.error });
    store.log('payment-status-api', `${events.length} payment(s) — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : `${c.ev.key} ${c.ev.mode} ${c.ev.amount}`)).join(', ').slice(0, 300));
    res.json({ ok: true, results: checked.map((c, i) => (c.error ? { payment_id: (events[i] || {}).payment_id || null, accepted: false, why: c.error } : { payment_id: c.ev.key.replace(/^push:/, ''), accepted: true })) });
    const bot = bots && bots.customer;
    (async () => {
      for (const c of checked) if (!c.error) await pp.announce(bot, c.ev).catch((e) => store.log('payment-status-api', `${c.ev.key}: failed — ` + String((e && e.message) || e).slice(0, 120)));
    })();
  });

  // THE CUSTOMER'S BALANCE IS SETTLED (founder, 24 Nov): by cheque, QR / UPI or cash. The payment is told (group, else
  // customer and agent) with "balance settle ho gaya", and their held orders go on at once. The same key.
  //   POST /api/portal/balance-settled  { "payment_id": "RCPT-900", "account_id": 3914, "amount": 12500,
  //                                       "mode": "qr", "reference": "UTR…", "balance_after": 0 }  (or { "events": [ … ] })
  app.post('/api/portal/balance-settled', express.json({ limit: '64kb' }), (req, res) => {
    const key = (config.portalStatus || {}).apiKey;
    if (!key) return res.status(503).json({ ok: false, error: 'the balance settled API is not switched on here' });
    if (tooMany(req)) return res.status(429).json({ ok: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', key)) {
      missed(req);
      return res.status(401).json({ ok: false, error: 'wrong or missing x-api-key' });
    }
    const body = req.body || {};
    const events = Array.isArray(body.events) ? body.events : Array.isArray(body) ? body : [body];
    if (!events.length || events.length > 100) return res.status(400).json({ ok: false, error: 'send one, or "events" with 1 to 100' });
    const pp = require('../core/portalPayments');
    const checked = events.map((e) => pp.checkSettled(e));
    const bad = checked.find((c) => c.error);
    if (bad && events.length === 1) return res.status(400).json({ ok: false, error: bad.error });
    store.log('payment-status-api', `balance settled, ${events.length} — ${caller(req)}: ` + checked.map((c) => (c.error ? 'bad (' + c.error + ')' : `${c.ev.accountId} ${c.ev.mode} ${c.ev.amount}`)).join(', ').slice(0, 300));
    res.json({ ok: true, results: checked.map((c, i) => (c.error ? { payment_id: (events[i] || {}).payment_id || null, accepted: false, why: c.error } : { payment_id: c.ev.key.replace(/^push:/, ''), accepted: true })) });
    const bot = bots && bots.customer;
    (async () => {
      for (const c of checked) if (!c.error) await pp.onSettled(bot, c.ev).catch((e) => store.log('payment-status-api', `${c.ev.key}: failed — ` + String((e && e.message) || e).slice(0, 120)));
    })();
  });

  // (founder, 10 Oct): it sends
  // the customer's number, the bot sends them the approved template. Before
  // the gate, with its own key (NOTIFY_API_KEY, header x-api-key).
  //   POST /api/notify/customer  { "phone": "9810012345", "params": ["ORD-12", "dispatched"], "context": "<the order, words or an object>" }
  //   -> 200 { sent: true, to, template, messageId, introduced: "sent"|"on first reply"|"skipped" } | 4xx/5xx { sent: false, error }
  app.post('/api/notify/customer', express.json({ limit: '8kb' }), async (req, res) => {
    const n = config.notify || {};
    if (!n.apiKey) return res.status(503).json({ sent: false, error: 'NOTIFY_API_KEY is not set on the server' });
    if (tooMany(req)) return res.status(429).json({ sent: false, error: 'too many wrong keys — wait 15 minutes' });
    if (!sameSecret(req.get('x-api-key') || '', n.apiKey)) {
      missed(req);
      return res.status(401).json({ sent: false, error: 'wrong or missing x-api-key' });
    }
    if (!n.template) return res.status(503).json({ sent: false, error: 'CUSTOMER_NOTIFY_TEMPLATE is not set on the server' });
    const body = req.body || {};
    const digits = String(body.phone || '').replace(/\D/g, '');
    const ten = digits.slice(-10);
    if (!/^[6-9]\d{9}$/.test(ten) || (digits.length > 10 && !/^(91|091|0)?[6-9]\d{9}$/.test(digits))) {
      return res.status(400).json({ sent: false, error: 'phone must be an Indian mobile number (10 digits, optionally with 91)' });
    }
    const to = '91' + ten;
    // The template's {{1}}, {{2}} …: what the app sends, else the name alone.
    const params = Array.isArray(body.params) ? body.params : body.name ? [body.name] : [];
    const components = params.length
      ? [{ type: 'body', parameters: params.slice(0, 10).map((v) => ({ type: 'text', text: String(v == null ? '' : v).slice(0, 500) || '-' })) }]
      : undefined;
    const transport = bots.customer && bots.customer.transport;
    if (!transport || typeof transport.sendTemplate !== 'function') return res.status(503).json({ sent: false, error: 'the WhatsApp line is not on the Cloud API here' });
    try {
      const messageId = await transport.sendTemplate(to, n.template, n.lang, components);
      store.log('notify', `template ${n.template} sent to ${to} for the other app${body.name ? ' (' + String(body.name).slice(0, 40) + ')' : ''} — ${caller(req)}`);
      // THE BOT TAKES IT FROM HERE AS A CUSTOMER CHAT: what was sent, and the
      // order context the app gave, are kept against the number — their reply
      // reaches the agent with it (core/notifyContext) — and the message is in
      // the chat log like any other the bot sent (the transport writes it).
      const said = params.length ? `[${n.template}] ` + params.map((v) => String(v == null ? '' : v)).join(' · ') : `[${n.template}]`;
      const notifyContext = require('../core/notifyContext');
      // THEN THE BOT SAYS WHO IT IS, in one line (founder, 12 Oct). Only
      // inside their 24-hour window does a plain text reach them — outside it
      // WhatsApp drops it without a word — so then their first reply from the
      // bot opens with it instead. "introduce": false skips it.
      let introduced = 'skipped';
      if (body.introduce !== false) {
        introduced = 'on first reply';
        if (require('../core/escalation').windowOpen(to)) {
          try {
            const intro = notifyContext.introText(body.name);
            await new Promise((r) => setTimeout(r, 1200)); // after the template, not beside it
            await transport.sendText(to, intro);
            introduced = 'sent';
          } catch (e) {
            store.log('notify', `intro to ${to} not sent: ` + String((e && e.message) || e).slice(0, 120));
          }
        }
      }
      notifyContext.record(to, { template: n.template, text: said, context: body.context != null ? body.context : body.order, introPending: introduced === 'on first reply' });
      return res.json({ sent: true, to, template: n.template, messageId: messageId || null, introduced });
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 300);
      store.log('notify', `template ${n.template} to ${to} FAILED: ${why}`);
      return res.status(502).json({ sent: false, to, error: why });
    }
  });

}

// THE DASHBOARD ALONE, ON ITS OWN PORT (founder, 28 Sep: "deploy the
// dashboard" - reachable by the team, not only through an SSH tunnel). The
// console on consolePort serves chats, media, customer lists, a simulator that
// posts as any customer and a broadcast to every customer - none of it behind a
// key - so that port stays on 127.0.0.1. This one serves the dashboard page and
// its key-checked data, and nothing else: no static folder, no other route.
function startDashboard(bots) {
  if (!config.dashboardPort) return null;
  const app = express();
  app.disable('x-powered-by');
  // Every call to this server's API, counted (core/apiStats; the console's API calls tab).
  app.use(require('../core/apiStats').middleware());
  // The other app's customer message (mountNotify): its own key, its own body.
  if (bots) mountNotify(app, bots);
  mountDashboard(app, bots || {});
  app.use((req, res) => res.sendStatus(404));
  return app.listen(config.dashboardPort, () => {
    store.log('boot', `dashboard (only) on port ${config.dashboardPort}${config.dashboardKey ? '' : ' — DASHBOARD_KEY is not set, it will show nothing'}`);
  });
}

function start(bots) {
  startDashboard(bots);
  const app = express();
  // Smaller on the wire (the page's script 456 KB, the dashboard's data 732 KB,
  // the chat list 157 KB every 3 seconds).
  app.use(require('compression')({ threshold: 1024 }));
  // Every call to the bot's API, counted (core/apiStats; the console's API calls tab).
  app.use(require('../core/apiStats').middleware());
  // Ready before anyone opens the dashboard, also just after a restart.
  const warm = setTimeout(() => require('../core/dashboardData').liveCached().catch(() => null), 15000);
  if (warm.unref) warm.unref();
  // The RAW body is kept: a re-serialised object hashes differently, so the
  // Meta signature can only be checked against the bytes that arrived.
  app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
  mountNotify(app, bots);

  // Everything below needs the dashboard key (mountGate) - the static pages
  // included, so the gate goes in before them.
  mountGate(app);
  // THE API'S DOCUMENTATION (founder, 14 Nov: "install swagger api and make documentation of bot api"): Swagger UI at
  // /api-docs and the OpenAPI JSON beside it (src/console/openapi.js), behind the sign-in like the rest. "Try it out"
  // starts off: many routes send real WhatsApp messages.
  {
    const apiDoc = require('./openapi');
    const swaggerUi = require('swagger-ui-express');
    app.get('/api-docs/openapi.json', (req, res) => res.json(apiDoc));
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(apiDoc, { customSiteTitle: 'Cartrends AutoFlow — Bot API', swaggerOptions: { tryItOutEnabled: false, docExpansion: 'none', persistAuthorization: false } }));
  }
  // Before the static folder below, which answers these with "ask me every time".
  app.use('/app/assets', express.static(path.join(APP_DIR, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
  // Who is signed in, for the top of the page.
  app.get('/api/me', (req, res) => res.json({ role: isSuper(req) ? 'super' : 'admin' }));
  // HOW MANY API CALLS (founder, 14 Nov): the Dealer Portal's and the bot's own, by the hour (core/apiStats).
  app.get('/api/api-stats', (req, res) => res.json(require('../core/apiStats').summary(Number(req.query.hours) || 24)));
  // The React console at / (signed in); the old one stays at /classic.
  app.get(['/', '/console'], (req, res, next) => (hasApp() ? res.sendFile(APP_INDEX) : next()));
  app.get('/classic', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.use(express.static(path.join(__dirname, 'public')));

  // ---- Meta Cloud API webhook (GET = verify handshake, POST = messages) ----
  const cloudTransports = () =>
    [...new Set(Object.values(bots).map((b) => b.transport))].filter((t) => t.mode === 'CLOUD');
  app.get('/webhook/wa', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.cloud.verifyToken) {
      store.log('cloud', 'webhook verified by Meta ✅');
      return res.send(req.query['hub.challenge']);
    }
    res.sendStatus(403);
  });
  app.post('/webhook/wa', (req, res) => {
    // Meta signs every POST. Without this check the public webhook URL was an
    // open door: anyone who knew it could post a message as any customer,
    // including a "yes". Unset secret = checked as before (nothing breaks),
    // and that is logged once so it is not forgotten.
    if (signature.configured() && !signature.valid(req.rawBody || '', req.get('x-hub-signature-256'))) {
      store.log('cloud', 'webhook REJECTED: signature does not match WA_APP_SECRET');
      return res.sendStatus(403);
    }
    res.sendStatus(200); // ack immediately, process in the background
    for (const t of cloudTransports()) t.handleWebhook(req.body).catch(() => {});
  });

  mountDashboard(app, bots);

  app.get('/api/status', (req, res) => {
    const out = {};
    for (const [key, bot] of Object.entries(bots)) {
      out[key] = { label: config.bots[key].label, number: config.bots[key].number || null, ...bot.transport.status() };
    }
    res.json({
      bots: out,
      portalMock: portal.isMock,
      portalEnabled: portal.enabled(),
      extraBots: config.enableExtraBots,
      tz: config.tz,
      // Copies to the Python port in shadow: delivered, retried, dropped (wa/pyMirror).
      pyMirror: require('../wa/pyMirror').status(),
    });
  });

  // ---- simulator ----
  app.post('/api/sim/:bot/message', async (req, res) => {
    const bot = bots[req.params.bot];
    if (!bot) return res.status(404).json({ error: 'unknown bot' });
    if (!(bot.transport instanceof SimTransport)) {
      return res.status(400).json({ error: 'bot is LIVE — talk to it on WhatsApp' });
    }
    const { from, body, isGroup, chatName, hasMedia, mediaBase64, mediaMime } = req.body;
    const fromN = store.normPhone(from);
    await bot.transport.injectIncoming({
      from: fromN,
      chatId: isGroup ? 'simgroup-' + (chatName || 'group') : 'sim-' + fromN,
      chatName: chatName || '',
      isGroup: Boolean(isGroup),
      body: body || '',
      hasMedia: Boolean(hasMedia || mediaBase64),
      mediaType: mediaBase64 ? 'image' : hasMedia ? 'document' : 'chat',
      mediaBase64: mediaBase64 || undefined,
      mediaMime: mediaMime || undefined,
    });
    res.json({ ok: true });
  });
  app.get('/api/sim/:bot/outbox', (req, res) => {
    const bot = bots[req.params.bot];
    if (!bot) return res.status(404).json({ error: 'unknown bot' });
    res.json({ outbox: bot.transport.outbox || [] });
  });

  // ---- Dealer Portal ----
  app.get('/api/portal', (req, res) =>
    res.json({ enabled: portal.enabled(), mock: portal.isMock, baseUrl: config.dealerPortal.baseUrl || null })
  );
  // Offline testing only: seed what the MOCK portal will answer with.
  // rows: [{ part_no, name, quantity, price, mrp, vendor }]
  app.post('/api/portal/mock-stock', (req, res) => {
    if (!Array.isArray(req.body.rows)) return res.status(400).json({ error: 'rows[] required' });
    const n = portal.setMockStock(req.body.rows);
    res.json({ ok: true, count: n });
  });
  app.post('/api/portal/analyze', async (req, res) => {
    const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
    res.json({ resolved: await require('../core/availability').resolve(lines) });
  });

  // ---- WhatsApp groups (Cloud API) ----
  app.get('/api/groups', (req, res) => res.json({ groups: require('../core/groups').all() }));
  app.post('/api/groups', async (req, res) => {
    const { subject, customer, participants } = req.body || {};
    if (!subject) return res.status(400).json({ error: 'subject required' });
    try {
      const g = await require('../core/groups').create(bots.customer.transport, {
        subject,
        customer,
        participants: Array.isArray(participants) ? participants : String(participants || '').split(','),
      });
      res.json({ group: g });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---- sale loss + knowledge ----
  app.get('/api/loss', (req, res) =>
    res.json({ days: Number(req.query.days) || 7, lost: inquiries.lostSales(Number(req.query.days) || 7) })
  );
  app.get('/api/inquiries', (req, res) => res.json({ inquiries: inquiries.recent(100) }));
  app.get('/api/knowledge', (req, res) => res.json(knowledge.all()));
  app.post('/api/knowledge', (req, res) => {
    const { phrase, partNo } = req.body;
    if (!phrase || !partNo) return res.status(400).json({ error: 'phrase and partNo required' });
    res.json({ entry: knowledge.learnAlias(phrase, partNo, 'console') });
  });

  // ---- self-learning knowledge base (Postgres + pgvector), token-protected ----
  require('./kbRoutes').mount(app);
  // ---- imported WhatsApp history: examples, part mappings, approval ----
  require('./historyRoutes').mount(app);

  // ---- customers / engagement ----
  app.get('/api/customers', (req, res) => res.json({ customers: store.customers() }));
  app.post('/api/customers', (req, res) => {
    const c = store.upsertCustomer(req.body.phone, req.body.name);
    if (!c) return res.status(400).json({ error: 'phone required' });
    res.json({ customer: c });
  });
  app.get('/api/credit-notes', (req, res) =>
    res.json({ creditNotes: [...store.load().creditNotes].reverse().slice(0, 50) })
  );
  app.post('/api/credit-notes', async (req, res) => {
    const { customerPhone, cnNumber, amount, reason } = req.body;
    if (!customerPhone || !amount) return res.status(400).json({ error: 'customerPhone and amount required' });
    try {
      res.json({ creditNote: await bots.customer.shareCreditNote({ customerPhone, cnNumber, amount, reason }) });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
  app.get('/api/cross-sell', (req, res) => res.json({ crossSell: store.load().crossSell }));
  app.post('/api/cross-sell', (req, res) => {
    if (typeof req.body.crossSell !== 'object') return res.status(400).json({ error: 'crossSell map required' });
    store.load().crossSell = req.body.crossSell;
    store.save();
    res.json({ ok: true });
  });
  // Every open approval (accounts, discounts) sent again to an approver now —
  // Arun Sir by default (founder, 12 Oct).
  // The open part questions of one customer or asker, to Prateek Sir again,
  // grouped ({ match: "Anil Auto Spare" }) — core/escalation.resendOpen.
  app.post('/api/escalations/resend', express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const match = req.body && req.body.match;
      if (!match) return res.status(400).json({ error: 'match required' });
      res.json(await require('../core/escalation').resendOpen(bots.customer, match));
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
  // A wrong answer put right: { held: { item: answer }, drop: [ids], relearn: [{ phrase, partNo }] }.
  app.post('/api/escalations/correct', express.json({ limit: '8kb' }), async (req, res) => {
    try {
      res.json(await require('../core/escalation').correct(req.body || {}));
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
  // ONE request sent again (dashboard button): { id: 'WA-…'|'DSC-…'|'DSB-…'|'CLD-…', to?: approver's number }.
  // SUPER ADMIN ONLY (signed in with SUPER_ADMIN_KEY): a customer request's details
  // before it is approved — read, then changed; the approval goes out again with
  // the edited info at its end (customerCreate.editedText).
  app.get('/api/approvals/customer/:id', requireSuper, (req, res) => {
    const r = require('../core/customerCreate').editableOf(req.params.id);
    if (!r) return res.status(404).json({ ok: false, why: String(req.params.id) + ' is not waiting for approval' });
    res.json({ ok: true, ...r });
  });
  app.post('/api/approvals/edit-customer', requireSuper, async (req, res) => {
    try {
      const id = String((req.body && req.body.id) || '').toUpperCase();
      if (!/^WA-/.test(id)) return res.status(400).json({ ok: false, why: 'only a new-customer request (WA-…) can be edited' });
      const done = require('../core/customerCreate').editFields(id, req.body && req.body.changes, 'Super Admin (dashboard)');
      if (!done.ok) return res.status(400).json({ ok: false, why: done.error });
      const sent = await bots.customer.resendOne(id, req.body && req.body.to);
      res.json({ ok: true, changed: done.changed, resent: sent });
    } catch (e) {
      res.status(500).json({ ok: false, why: String((e && e.message) || e).slice(0, 200) });
    }
  });
  app.post('/api/approvals/resend-one', requireSuper, async (req, res) => {
    try {
      res.json(await bots.customer.resendOne(req.body && req.body.id, req.body && req.body.to));
    } catch (e) {
      res.status(500).json({ ok: false, why: String((e && e.message) || e).slice(0, 200) });
    }
  });
  app.post('/api/approvals/resend', async (req, res) => {
    try {
      const to = (req.body && req.body.to) || Object.keys((config.creation && config.creation.discountApprovers) || {})[0];
      res.json(await bots.customer.resendOpenNow(to));
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
  // A TEST POST TO THE SENSIBOT GROUP (integrations/sensibot): { text }.
  app.post('/api/group/test', express.json({ limit: '4kb' }), async (req, res) => {
    const sb = require('../integrations/sensibot');
    if (!sb.enabled()) return res.status(503).json({ ok: false, error: 'SENSIBOT_API_TOKEN / SENSIBOT_WA_NUMBER / SENSIBOT_GROUP_ID not all set' });
    res.json({ ok: await sb.postToGroup(String((req.body && req.body.text) || 'Test from the Cartrends bot')) });
  });
  // A LOSS-BILLING ORDER SENT TO THE DEALER PORTAL AGAIN (17 Oct, ORD-1270:
  // it went to Prateek Sir on WhatsApp before loss requests reached the
  // portal). The live bot sends it, so it keeps watching the request and
  // punches the order once the portal approves it; Prateek Sir is told only
  // after the portal accepts it. If the portal no longer sees a loss, the
  // order is simply placed.
  app.post('/api/loss/resend', express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const id = String((req.body && req.body.orderId) || '').toUpperCase();
      const order = store.orders().find((o) => o.id === id);
      if (!order) return res.status(404).json({ error: id + ' not found' });
      if (order.status === 'confirmed' || order.soNumber) return res.status(409).json({ error: id + ' is already placed (' + (order.soNumber || '') + ')' });
      const bot = bots.customer;
      const lp = await require('../core/lossPortal').submit(bot, order, { loss: order.lossDetail || order.loss || null });
      if (lp.placed) {
        order.lossPortalPlaced = true;
        store.save();
      }
      if (lp.sent && bot.tellAgentLoss) bot.tellAgentLoss(order);
      res.json({ ok: Boolean(lp.sent || lp.placed), result: lp, status: order.status, soNumber: order.soNumber || null });
    } catch (e) {
      res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  });
  // TODAY'S BEAT, NOW (19 Oct: the beat route went live after 9 am). The live
  // bot sends it — once a day per agent, as at 9 am (core/beatRoute).
  app.post('/api/beat/send', async (req, res) => {
    try {
      const only = req.query && req.query.phones ? String(req.query.phones).split(',') : null;
      const n = await require('../core/beatRoute').run(bots.customer, { only });
      res.json({ ok: true, agents: n });
    } catch (e) {
      res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  });
  // AN ACCOUNT ALREADY APPROVED, CREATED NOW (15 Oct: WA-MV8D51SN was
  // approved by Prateek Sir while the portal was down). Runs his approval
  // again as his; the result is told in his chat, as on his own OK.
  app.post('/api/approvals/create-approved', async (req, res) => {
    try {
      const requestId = String((req.body && req.body.requestId) || '').toUpperCase();
      const by = store.normPhone((req.body && req.body.by) || '');
      if (!/^(WA|DSC|ORD)-/.test(requestId) || !by) return res.status(400).json({ error: 'requestId (WA-…, DSC-… or ORD-…) and by (the approver who said OK) are required' });
      if (req.body && req.body.answers && typeof req.body.answers === 'object') require('../core/customerCreate').amend(requestId, req.body.answers);
      // AN APPROVAL A RESTART CUT AFTER THE ACCOUNT WAS MADE (18 Nov, WA-MWLXOI6J): put back from the approval log with
      // what was already done ({ restore: { username, customerTold, tezTold } }), then the rest is run.
      if (req.body && req.body.restore && /^WA-/.test(requestId) && !require('../core/customerCreate').parked(requestId)) {
        const back = require('../core/customerCreate').restoreFromLog(requestId, req.body.restore);
        if (!back) return res.status(404).json({ error: 'not in the approval log, or no username given' });
      }
      const bot = bots.customer;
      const chatId = by + '@cloud';
      const said = [];
      const reply = async (text) => {
        said.push(text);
        const id = await bot.transport.sendToChat(chatId, text);
        bot.recordOutgoing(chatId, id, text);
        return true;
      };
      // A discount approved whose portal write failed (16 Oct, DSC-IWO6): the
      // same OK, run again.
      // An order's loss-billing OK the approver gave that never reached it (18 Nov, ORD-1951-ADV: taken by an open form).
      if (/^ORD-/.test(requestId)) await bot.decideOrder({ chatId, from: by, body: 'OK ' + requestId }, { requestId, yes: true }, reply, require('../core/lang').for(chatId));
      else if (/^DSC-/.test(requestId)) await bot.decideDiscount({ chatId, from: by, body: 'OK ' + requestId }, { requestId, yes: true }, reply, require('../core/lang').for(chatId));
      else await bot.decideNewCustomer({ chatId, from: by, body: 'OK ' + requestId }, { requestId, yes: true }, reply, require('../core/lang').for(chatId));
      res.json({ ok: true, said });
    } catch (e) {
      res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  });
  app.post('/api/actions/broadcast-offer', async (req, res) => {
    if (!req.body.text) return res.status(400).json({ error: 'text required' });
    try {
      res.json({ ok: true, sentTo: await bots.customer.broadcastOffer(req.body.text) });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/orders', (req, res) => res.json({ orders: [...store.orders()].reverse().slice(0, 50) }));
  // ---- Inbox: who is messaging the line, and what the bot answered ----
  // Reads core/chatLog, which every transport writes to. Roles come from
  // .env, so a number is shown as what it IS (admin, sales, helper) rather
  // than as ten digits nobody can place.
  const chatLog = require('../core/chatLog');
  // A number is often more than one thing - 9999492550 is the parts helper
  // AND an admin - so every role it holds is shown, not just the first.
  const roleOf = (phone) => {
    const p = store.normPhone(phone);
    if (!p) return '';
    const roles = [];
    if ((config.adminNumbers || []).includes(p)) roles.push('admin');
    if ((config.salesTeamNumbers || []).includes(p)) roles.push('sales team');
    if ((config.dataEntryAlertNumbers || []).includes(p)) roles.push('data entry');
    if (store.normPhone(config.escalationNumber) === p) roles.push('parts helper');
    if (store.normPhone(config.voiceEscalationNumber) === p) roles.push('voice helper');
    return roles.length ? roles.join(' · ') : 'customer';
  };
  // STAFF BY THEIR OWN NAME first (7 Oct, founder: Shubham Maurya's chat read
  // "Miya Ji Motors" — an account opened with his number); then the customer.
  const knownName = (phone) => {
    const p = store.normPhone(phone);
    const team = (config.creation && config.creation.team) || {};
    if (team[p]) return team[p];
    const hit = store.customers().find((c) => store.normPhone(c.phone) === p);
    return (hit && hit.name) || '';
  };
  const takeover = () => require('../core/takeover');
  const groupKinds = new Map(); // chat key -> { at, value }
  // EVERY CHAT THERE HAS EVER BEEN (founder, 31 Oct: "complete history of
  // chat from day one of all customer/agent") — core/chatLog's Postgres copy.
  // WHAT THE THREAD SHOWS (founder, 5 Nov): where each message's file is — our copy, else, in a
  // group, the group service's copy — and names in place of the ids in mentions.
  const whapiNames = () => require('../integrations/whapi');
  const forThread = async (rows) => {
    let onDisk = null;
    if (rows.some((e) => e.media)) {
      try {
        onDisk = new Set(require('fs').readdirSync(path.join(config.sharedDir, 'media')));
      } catch (_) {
        onDisk = new Set();
      }
    }
    return Promise.all(
      rows.map(async (e) => {
        const groupChat = /@whapi$/.test(String(e.chatId || ''));
        const hasFile = ['photo', 'voice', 'file'].includes(e.kind);
        const groupId = e.id || e.wamid || e.ref;
        const mediaUrl = e.media && onDisk.has(e.media) ? '/api/media/' + encodeURIComponent(e.media) : hasFile && groupChat && groupId ? '/api/chat-media/' + encodeURIComponent(groupId) : null;
        const text = e.group || groupChat ? await whapiNames().namesInText(e.text) : e.text;
        const del = groupChat && msgIdOf(e) ? deletedMsgs.get(e.chatId + '|' + msgIdOf(e)) : null;
        return { ...e, text, mediaUrl, msgId: groupChat && msgIdOf(e) && !/^wag-d+$/.test(msgIdOf(e)) ? msgIdOf(e) : null, ...(del ? { deletedBy: del.by, deletedAt: del.at } : {}) };
      }),
    );
  };
  // DELETE FOR EVERYONE, SUPER ADMIN ONLY (founder, 5 Dec). Only on the Whapi line (groups): Meta's WhatsApp Cloud API,
  // which carries the one-to-one chats, has no way to delete a message once sent. Kept: who, when, and the words.
  const deletedMsgs = require('../core/chatState').slot('console.deletedMsgs', { maxAgeMs: 400 * 24 * 60 * 60 * 1000 });
  const msgIdOf = (e) => String((e && (e.id || e.wamid)) || '');
  const canDelete = (chatId) => /@whapi$/.test(String(chatId || ''));
  app.post('/api/chats/:id/delete-message', requireSuper, express.json({ limit: '4kb' }), async (req, res) => {
    const chatId = req.params.id;
    const by = String((req.body && req.body.by) || '').trim().slice(0, 40);
    const msgId = String((req.body && req.body.msgId) || '').trim();
    if (!by) return res.status(400).json({ ok: false, error: 'your name is needed — it goes in the audit' });
    if (!msgId) return res.status(400).json({ ok: false, error: 'which message?' });
    if (!canDelete(chatId)) return res.status(400).json({ ok: false, error: 'WhatsApp does not let the business number delete a message in a one-to-one chat once it is sent — only group messages can be deleted' });
    const all = await chatLog.historyMessages(chatId, { limit: 5000 }).catch(() => chatLog.messages(chatId, { limit: 400 }));
    const m = all.find((e) => msgIdOf(e) === msgId);
    if (!m) return res.status(404).json({ ok: false, error: 'that message is not in this chat' });
    if (deletedMsgs.get(chatId + '|' + msgId)) return res.json({ ok: true, already: true });
    const r = await require('../integrations/whapi').deleteMessage(msgId);
    if (!r.ok) return res.status(502).json({ ok: false, error: 'WhatsApp did not delete it: ' + r.why + (r.status === 400 || r.status === 403 ? ' (only for about 2 days after sending, and another person’s message only where our number is a group admin)' : '') });
    deletedMsgs.set(chatId + '|' + msgId, { by, at: new Date().toISOString() });
    const words = String(m.text || '').replace(/s+/g, ' ').slice(0, 80);
    chatLog.note('customer', chatId, m.phone, `🗑 ${by} deleted a message for everyone${words ? ': "' + words + '"' : ''}`);
    store.log('console', `${by} deleted message ${msgId} in ${chatId} for everyone`);
    res.json({ ok: true });
  });

  // A group's photo, voice note or file, from the group service. Only what a browser can show
  // safely opens in the page; anything else downloads.
  app.get('/api/chat-media/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return res.sendStatus(400);
    try {
      const f = await whapiNames().messageMedia(id);
      if (!f) return res.sendStatus(404);
      const r = await fetch(f.url, { headers: f.headers, signal: AbortSignal.timeout(120000) });
      if (!r.ok || !r.body) return res.sendStatus(404);
      const mime = f.mime || String(r.headers.get('content-type') || 'application/octet-stream').split(';')[0];
      const inPage = /^(image\/(jpeg|png|webp|gif)|audio\/|video\/|application\/pdf$)/i.test(mime);
      res.setHeader('Content-Type', inPage ? mime : 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      const name = f.fileName.replace(/[^\w. ()-]+/g, '_').slice(0, 120);
      res.setHeader('Content-Disposition', (inPage ? 'inline' : 'attachment') + (name ? `; filename="${name}"` : ''));
      require('stream').Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
    } catch (_) {
      if (!res.headersSent) res.sendStatus(404);
    }
  });

  app.get('/api/chats', async (req, res) => {
    const rows = await chatLog.historyChats({ limit: Number(req.query.limit) || 5000 }).catch(() => chatLog.chats({ limit: 1000 }));
    const held = new Map(takeover().list().map((x) => [x.chat, x]));
    // CUSTOMER GROUPS (founder, 29 Oct: "add category … of group where all
    // staff and customer has"): a group linked to a customer's account, or one
    // where both our staff and someone else have written.
    const staffOf = (p) => require('../core/staffDirectory').whoIsSync(p).staff;
    const groupKindOf = async (c) => {
      const link = require('../core/groupCustomer').get(c.chatId);
      if (link && link.name) return { groupKind: 'customer', groupCustomer: link.name };
      // Read from the history once in 5 minutes: 55 groups were read at every
      // refresh, every 3 seconds.
      const known = groupKinds.get(c.key);
      if (known && Date.now() - known.at < 5 * 60 * 1000) return known.value;
      const senders = (await chatLog.historyMessages(c.chatId, { limit: 80 }).catch(() => [])).filter((x) => x.dir === 'in' && x.phone);
      const staff = senders.some((x) => staffOf(x.phone));
      const others = senders.some((x) => !staffOf(x.phone));
      const value = { groupKind: staff && others ? 'customer' : staff ? 'staff' : 'other', groupCustomer: null };
      groupKinds.set(c.key, { at: Date.now(), value });
      return value;
    };
    const kinds = new Map(await Promise.all(rows.filter((c) => c.group).map(async (c) => [c.key, await groupKindOf(c)])));
    // A GROUP WITH NO NAME SAVED (founder, 7 Nov: "WhatsApp group 333535 / +91 34373 33535 — why his group
    // name look like this?"; Paulco Motors X Cartrends, where only the bot had written): its name from Whapi.
    await Promise.all(rows.filter((c) => c.group && (!c.name || c.name === 'WhatsApp group')).map(async (c) => { c.name = (await groupTitle(c.chatId)) || c.name; }));
    await Promise.all(rows.filter((c) => c.group && c.last).map(async (c) => { c.last = await whapiNames().namesInText(c.last); }));
    res.json({
      chats: rows.map((c) => {
        const tk = held.get(takeover().key(c.chatId || c.phone));
        if (c.group) {
          const g = kinds.get(c.key);
          return { ...c, ...g, role: g.groupKind === 'customer' ? 'customer group' : 'group', name: c.name && c.name !== 'WhatsApp group' ? c.name : 'WhatsApp group ' + String(c.chatId || '').replace(/\D/g, '').slice(-6), ...(tk ? { takeover: tk.on, pending: tk.pending.length } : {}) };
        }
        return { ...c, role: roleOf(c.phone), name: ((config.creation && config.creation.team) || {})[store.normPhone(c.phone)] || c.name || knownName(c.phone), ...(tk ? { takeover: tk.on, pending: tk.pending.length } : {}) };
      }),
    });
  });
  // A Whapi group's own name, as WhatsApp shows it; '' when not a Whapi group or not known.
  async function groupTitle(chatId) {
    const m = String(chatId || '').match(/^wag-(\d+)@whapi$/);
    if (!m) return '';
    return await whapiNames().groupName(m[1]).catch(() => '');
  }
  app.get('/api/chats/:id', async (req, res) => {
    const id = req.params.id;
    const all = await chatLog.historyMessages(id, { limit: Number(req.query.limit) || 5000 }).catch(() => chatLog.messages(id, { limit: 400 }));
    res.json({
      id,
      role: roleOf(id),
      name: (() => { const k = knownName(id); return k && k !== 'WhatsApp group' ? k : null; })() || (await groupTitle(id)) || knownName(id),
      // In a group: who wrote each message, as on WhatsApp — their name, and
      // whether they are our staff or the customer.
      messages: await forThread(all.map((e) => (e.group && e.dir === 'in' ? { ...e, senderRole: roleOf(e.phone), senderName: e.sender || knownName(e.phone) || '' } : e))),
      takeover: takeover().view(id),
      superAdmin: isSuper(req),
    });
  });

  // HUMAN TAKEOVER (core/takeover, founder, 28 Oct). ON: the bot says nothing
  // to this chat and the admin replies from here. OFF: the bot answers the
  // latest customer message once, if it still needs an answer. `version` is
  // the state the page last showed — a toggle made on an older view (another
  // admin moved it since) is refused with 409 and the state as it is now.
  const adminOf = (req) => String((req.body && req.body.by) || '').trim().slice(0, 40);
  app.post('/api/chats/:id/takeover', express.json({ limit: '4kb' }), async (req, res) => {
    const by = adminOf(req);
    if (!by) return res.status(400).json({ ok: false, error: 'your name is needed — it is shown on the chat and in the audit' });
    const on = Boolean(req.body && req.body.on);
    // A GROUP IS THE SUPER ADMIN'S (founder, 2 Nov): 24 hours or permanent, chosen each time.
    const group = takeover().isGroup(req.params.id);
    if (group && !isSuper(req)) return res.status(403).json({ ok: false, error: 'Only the Super Admin controls AI takeover on a group', state: takeover().view(req.params.id) });
    const duration = String((req.body && req.body.duration) || '');
    if (group && on && !['24h', 'permanent'].includes(duration)) return res.status(400).json({ ok: false, error: 'choose 24 hours or permanent', state: takeover().view(req.params.id) });
    // A one-to-one chat may choose too (founder, 13 Nov: "it doesnot show perment takeoff fron ai option"); none chosen = permanent.
    const until = on ? (duration === '24h' ? Date.now() + 24 * 60 * 60 * 1000 : duration === 'permanent' || group ? null : undefined) : undefined;
    try {
      const r = on ? takeover().set(req.params.id, true, { by, version: req.body.version, until }) : await takeover().handBack(bots.customer, req.params.id, { by, version: req.body.version });
      res.status(r.conflict ? 409 : r.ok ? 200 : 400).json(r);
    } catch (e) {
      res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 160), state: takeover().view(req.params.id) });
    }
  });
  // THE ADMIN STARTS A CHAT (founder, 28 Oct: "admin can … initiate a msg to new
  // customer who never send msg … its by default in human hand but after that
  // admin can give takeover to ai bot"). The chat is taken over first, so the
  // bot says nothing on its own; the admin hands it back when they want.
  // WhatsApp lets a business write first only with an approved template: a
  // number that wrote to us in the last 24 hours gets the plain text, any
  // other gets the order_update template carrying the admin's words.
  app.post('/api/chats/start', express.json({ limit: '16kb' }), async (req, res) => {
    const by = adminOf(req);
    const text = String((req.body && req.body.text) || '').trim();
    const digits = String((req.body && req.body.phone) || '').replace(/\D/g, '');
    const ten = digits.slice(-10);
    if (!by) return res.status(400).json({ sent: false, error: 'your name is needed' });
    if (!/^[6-9]\d{9}$/.test(ten) || (digits.length > 10 && !/^(91|091|0)?[6-9]\d{9}$/.test(digits))) return res.status(400).json({ sent: false, error: 'an Indian mobile number, 10 digits' });
    if (!text) return res.status(400).json({ sent: false, error: 'write the first message' });
    const phone = '91' + ten;
    const transport = bots.customer && bots.customer.transport;
    if (!transport) return res.status(503).json({ sent: false, error: 'the WhatsApp line is not running' });
    takeover().set(phone, true, { by });
    const chatId = phone + '@cloud';
    const lastIn = chatLog.messages(phone, { limit: 400 }).filter((e) => e.dir === 'in').pop();
    const open = lastIn && Date.now() - new Date(lastIn.at).getTime() < 23.5 * 60 * 60 * 1000;
    try {
      let id;
      if (open) id = await takeover().asAdmin(by, () => transport.sendToChat(chatId, text));
      else {
        if (typeof transport.sendTemplate !== 'function') throw new Error('templates need the Cloud API line');
        // order_update: {{1}} a heading, {{2}} the words — one line, as Meta wants a parameter.
        const components = [{ type: 'body', parameters: [{ type: 'text', text: 'Cartrends' }, { type: 'text', text: text.replace(/\s*\n+\s*/g, ' · ').replace(/\s{4,}/g, ' ').slice(0, 900) }] }];
        id = await takeover().asAdmin(by, () => transport.sendTemplate(phone, 'order_update', 'en', components));
      }
      require('../core/conversation').record(chatId, 'admin', text, by);
      store.log('takeover', `${phone}: ${by} started the chat (${open ? 'text' : 'template'}) — ${text.slice(0, 80).replace(/\n/g, ' | ')}`);
      res.json({ sent: true, key: phone, as: open ? 'text' : 'template', id: id || null, state: takeover().view(phone) });
    } catch (e) {
      const why = String((e && e.message) || e);
      store.log('takeover', `${phone}: ${by}'s first message NOT sent — ${why.slice(0, 160)}`);
      res.status(502).json({ sent: false, key: phone, error: /131042|payment|billing/i.test(why) ? 'WhatsApp refused the template — the Meta account has a billing problem (131042). Fix billing in WhatsApp Manager.' : 'Not sent: ' + why.replace(/^CloudAPI:\s*/, '').slice(0, 160), state: takeover().view(phone) });
    }
  });

  // THE ADMIN'S OWN REPLY, through the bot's WhatsApp number. Only while the
  // chat is taken over — otherwise the bot is answering it too. Logged as the
  // admin's, kept in the bot's memory of the conversation, and it answers what
  // was pending only when WhatsApp took it.
  app.post('/api/chats/:id/send', express.json({ limit: '16kb' }), async (req, res) => {
    const by = adminOf(req);
    const text = String((req.body && req.body.text) || '').trim();
    if (!by) return res.status(400).json({ sent: false, error: 'your name is needed' });
    if (!text) return res.status(400).json({ sent: false, error: 'nothing to send' });
    if (takeover().isGroup(req.params.id) && !isSuper(req)) return res.status(403).json({ sent: false, error: 'Only the Super Admin replies by hand in a group' });
    if (!takeover().active(req.params.id)) return res.status(409).json({ sent: false, error: 'turn Human Takeover on first — the bot is answering this chat', state: takeover().view(req.params.id) });
    const transport = bots.customer && bots.customer.transport;
    if (!transport) return res.status(503).json({ sent: false, error: 'the WhatsApp line is not running' });
    const chatId = String(req.params.id).includes('@') ? req.params.id : takeover().key(req.params.id) + '@cloud';
    try {
      const id = await takeover().asAdmin(by, () => transport.sendToChat(chatId, text));
      require('../core/conversation').record(chatId, 'admin', text, by);
      store.log('takeover', `${takeover().key(chatId)}: ${by} replied by hand — ${text.slice(0, 80).replace(/\n/g, ' | ')}`);
      res.json({ sent: true, id: id || null, state: takeover().view(req.params.id) });
    } catch (e) {
      // Not sent: nothing pending is marked answered.
      const why = String((e && e.message) || e);
      store.log('takeover', `${takeover().key(chatId)}: ${by}'s reply NOT sent — ${why.slice(0, 160)}`);
      res.status(502).json({ sent: false, error: /131047|24 ?hour|re-engagement/i.test(why) ? 'Not delivered — more than 24 hours since the customer last wrote; WhatsApp allows only a template now.' : 'Not sent: ' + why.replace(/^CloudAPI:\s*/, '').slice(0, 160), state: takeover().view(req.params.id) });
    }
  });

  // A PHOTO, VIDEO, FILE OR VOICE NOTE BY HAND (founder, 5 Dec: "on ai takeover add option to send photo, file, voice
  // note in group like whatsapp do"). The same rules as a typed reply: Human Takeover on, a group only for the Super
  // Admin. A voice note recorded in the browser is put in WhatsApp's Ogg box first (core/oggOpus).
  const MEDIA_MAX = 16 * 1024 * 1024;
  app.post('/api/chats/:id/send-media', express.json({ limit: '24mb' }), async (req, res) => {
    const by = adminOf(req);
    const b = req.body || {};
    const kind = String(b.kind || '');
    const caption = String(b.caption || '').trim().slice(0, 1000);
    const mime = String(b.mime || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    const name = String(b.name || '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 120) || 'file';
    if (!by) return res.status(400).json({ sent: false, error: 'your name is needed' });
    if (!['photo', 'video', 'file', 'voice'].includes(kind)) return res.status(400).json({ sent: false, error: 'photo, video, file or voice note' });
    const buf = Buffer.from(String(b.data || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) return res.status(400).json({ sent: false, error: 'the file is empty' });
    if (buf.length > MEDIA_MAX) return res.status(413).json({ sent: false, error: 'too big — WhatsApp takes up to 16 MB' });
    if (kind === 'photo' && !/^image\/(jpeg|png|webp)$/.test(mime)) return res.status(400).json({ sent: false, error: 'a photo must be JPG, PNG or WEBP — send it as a file instead' });
    if (kind === 'video' && !/^video\/(mp4|3gpp)$/.test(mime)) return res.status(400).json({ sent: false, error: 'a video must be MP4 — send it as a file instead' });
    if (takeover().isGroup(req.params.id) && !isSuper(req)) return res.status(403).json({ sent: false, error: 'Only the Super Admin replies by hand in a group' });
    if (!takeover().active(req.params.id)) return res.status(409).json({ sent: false, error: 'turn Human Takeover on first — the bot is answering this chat', state: takeover().view(req.params.id) });
    const transport = bots.customer && bots.customer.transport;
    if (!transport) return res.status(503).json({ sent: false, error: 'the WhatsApp line is not running' });
    const chatId = String(req.params.id).includes('@') ? req.params.id : takeover().key(req.params.id) + '@cloud';
    let voice = null;
    if (kind === 'voice') {
      try {
        voice = require('../core/oggOpus').toOgg(buf);
      } catch (e) {
        return res.status(400).json({ sent: false, error: 'the recording could not be read: ' + String((e && e.message) || e).slice(0, 100) });
      }
    }
    const said = kind === 'voice' ? '[voice note]' : `[${kind}] ${kind === 'file' ? name : ''}${caption ? ' ' + caption : ''}`.trim();
    try {
      const id = await takeover().asAdmin(by, () =>
        kind === 'photo'
          ? transport.sendImage(chatId, buf, mime, caption || null)
          : kind === 'video'
            ? transport.sendMedia(chatId, buf, mime, caption || null, 'video')
            : kind === 'voice'
              ? transport.sendMedia(chatId, voice, 'audio/ogg; codecs=opus', null, 'voice')
              : transport.sendDocument(chatId, buf, name, mime, caption || null),
      );
      if (!id) throw new Error('the group service refused it');
      require('../core/conversation').record(chatId, 'admin', said, by);
      store.log('takeover', `${takeover().key(chatId)}: ${by} sent ${said.slice(0, 80)} by hand (${Math.round(buf.length / 1024)} KB)`);
      res.json({ sent: true, id, state: takeover().view(req.params.id) });
    } catch (e) {
      const why = String((e && e.message) || e);
      store.log('takeover', `${takeover().key(chatId)}: ${by}'s ${kind} NOT sent — ${why.slice(0, 160)}`);
      res.status(502).json({ sent: false, error: /131047|24 ?hour|re-engagement/i.test(why) ? 'Not delivered — more than 24 hours since the customer last wrote; WhatsApp allows only a template now.' : 'Not sent: ' + why.replace(/^CloudAPI:\s*/, '').slice(0, 160), state: takeover().view(req.params.id) });
    }
  });

  // A CUSTOMER'S OBSERVED HABITS (core/behavior): the profile counted from
  // their events, and the latest events it rests on. Signed in, like the chats.
  app.get('/api/behavior/:phone', async (req, res) => {
    try {
      const behavior = require('../core/behavior');
      const phone = behavior.norm(req.params.phone);
      const acct = Number(req.query.account) || (await require('../core/customers').resolve(phone).then((c) => (c && c.found ? c.buyerId : null)).catch(() => null));
      const profile = await behavior.profile.forCustomer({ phone, accountId: acct }, { fresh: true });
      const recent = (await behavior.list({ phone, accountId: acct }, { limit: 40 })).map((e) => ({ type: e.type, at: e.at, data: e.data }));
      res.json({ phone, accountId: acct || null, staff: behavior.isStaff(phone), profile, recent });
    } catch (e) {
      res.status(500).json({ error: String((e && e.message) || e).slice(0, 160) });
    }
  });

  // The photos and voice notes themselves. chatLog generates the name, so
  // anything that is not a plain file name is a probe, not a request.
  app.get('/api/media/:name', (req, res) => {
    const name = String(req.params.name || "");
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return res.sendStatus(400);
    res.sendFile(path.join(config.sharedDir, 'media', name), (err) => {
      if (err) res.sendStatus(404);
    });
  });

  app.get('/api/logs', (req, res) => res.json({ logs: store.load().logs.slice(-120).reverse() }));

  // ---- parked roles (ENABLE_EXTRA_BOTS=true) ----
  if (config.enableExtraBots) {
    app.get('/api/vendors', (req, res) =>
      res.json({ vendors: store.vendors().map((v) => ({ ...v, stock: store.vendorStock(v.id) })) })
    );
    app.post('/api/vendors', (req, res) => {
      const { name, phone, aliases } = req.body;
      if (!name || !phone) return res.status(400).json({ error: 'name and phone required' });
      res.json({ vendor: store.upsertVendor({ name, phone, aliases: aliases || [] }) });
    });
    app.get('/api/pos', (req, res) => res.json({ pos: [...store.pos()].reverse().slice(0, 50) }));
    app.get('/api/picklists', (req, res) =>
      res.json({ picklists: [...store.load().picklists].reverse().slice(0, 50) })
    );
    const actions = {
      broadcast: () => bots.purchase.broadcastStockRequest(),
      'ivr-followup': () => bots.purchase.ivrFollowupNonResponders(),
      'invoice-chase': () => bots.purchase.chasePendingInvoices(),
      'payment-reminders': () => bots.finance.sendPaymentReminders(),
    };
    app.post('/api/actions/:name', async (req, res) => {
      const fn = actions[req.params.name];
      if (!fn) return res.status(404).json({ error: 'unknown action' });
      try {
        await fn();
        res.json({ ok: true });
      } catch (e) {
        res.status(500).json({ error: e.message });
      }
    });
  }

  app.listen(config.consolePort, () => {
    store.log('console', `operations console running at http://localhost:${config.consolePort}`);
  });
  return app;
}

module.exports = { start, _startDashboard: startDashboard, _mountNotify: mountNotify };
