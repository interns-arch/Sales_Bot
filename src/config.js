'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

// THE ONE GEMINI MODEL (founder, 8 Oct: "make gemini 3.5 flash lite as
// permanent model for every input and output"). Chat, staff, summaries,
// photos, reply reading, voice notes and web search all use it; no .env
// setting overrides it. Embeddings (EMBEDDING_MODEL) are a different kind of
// model and stay separate.
const GEMINI_MODEL = 'gemini-3.5-flash-lite';

function digits(v) {
  return String(v || '').replace(/\D/g, '');
}
function list(v) {
  return String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
function times(v, fallback) {
  const out = list(v).filter((t) => /^\d{1,2}:\d{2}$/.test(t));
  return out.length ? out : fallback;
}
// "919810238966:NK Jain, 919999492550:Prateek Jain" -> { 919810238966: 'NK Jain', … }
// A name against a number, so an approval reads "Prateek Sir ne approve kiya"
// rather than a twelve-digit number nobody recognises.
function nameMap(v) {
  const out = {};
  for (const pair of list(v)) {
    const i = pair.indexOf(':');
    const phone = digits(i < 0 ? pair : pair.slice(0, i));
    if (!phone) continue;
    out[phone] = (i < 0 ? '' : pair.slice(i + 1).trim()) || phone;
  }
  return out;
}

// EACH AGENT'S OWN PORTAL LOGIN, by the mobile he writes from (founder,
// 30 Sep: "when agent ronak punch order then access his account and punch
// order only for order request come from his number").
//   919217030415|ronak_sales|ronak@123
// One entry per agent, separated by a newline or a comma; the fields by "|",
// because a portal password may itself hold a ":". An optional fourth field
// is that agent's portal USER id, for the account whose mobile the portal
// does not hold (GET /PUSH_ORDER/order-for-user answers 404):
//   919217030415|ronak_sales|ronak@123|1512
// -> { '9217030415': { username, password, userId } }, keyed by the LAST TEN
// digits so "+91 92170 30415", "0921703..." and "919217030415" are one number.
function staffLogins(v) {
  const out = {};
  for (const row of String(v || '').split(/[\n,]+/)) {
    const entry = row.trim();
    if (!entry || entry.startsWith('#')) continue;
    const [phoneRaw, user, pass, userIdRaw] = entry.split('|').map((s) => (s == null ? '' : s.trim()));
    const phone = digits(phoneRaw).slice(-10);
    if (phone.length !== 10 || !user || !pass) continue;
    out[phone] = { username: user, password: pass, userId: parseInt(digits(userIdRaw), 10) || null };
  }
  return out;
}

function bool(v, dflt = false) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return dflt;
  return s === 'true' || s === '1' || s === 'yes';
}

// SCOPE (Aneeq sir, current phase): only the customer/sales bot is in play.
// purchase / warehouse / finance / helpdesk are PARKED — their code is kept
// but they are not started unless ENABLE_EXTRA_BOTS=true. Vendor stock now
// lives in the Dealer Portal (pushed there by ProcureHub), so this process
// no longer collects stock, places POs, or chases invoices.
const SALES_BOTS = ['customer'];
const EXTRA_BOTS = ['purchase', 'warehouse', 'finance', 'helpdesk'];

const config = {
  tz: process.env.TZ || 'Asia/Kolkata',
  // Render (and most PaaS) inject PORT. CONSOLE_PORT stays as the local name.
  consolePort: parseInt(process.env.PORT || process.env.CONSOLE_PORT || '3010', 10),
  // DATA_DIR lets the state file live on a mounted persistent disk in
  // production (Render disk), instead of inside the deploy directory which
  // is wiped on every deploy.
  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
  // A directory BOTH containers mount (docker-compose: /shared), only for the
  // few things one of them writes and the other reads: the data-entry desk's
  // open "naam ye rakhun?" questions and the part names it confirmed. Never
  // state.json, which each container rewrites whole on every save.
  sharedDir: process.env.SHARED_DIR || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'shared'),

  // Parked bots stay off unless explicitly switched on.
  enableExtraBots: bool(process.env.ENABLE_EXTRA_BOTS, false),

  bots: {
    purchase: { number: digits(process.env.PURCHASE_BOT_NUMBER), label: 'Purchase Bot (414)' },
    customer: { number: digits(process.env.CUSTOMER_BOT_NUMBER), label: 'Customer Bot (421)' },
    warehouse: { number: digits(process.env.WAREHOUSE_BOT_NUMBER), label: 'Warehouse Bot' },
    finance: { number: digits(process.env.FINANCE_BOT_NUMBER), label: 'Finance Bot' },
    helpdesk: { number: digits(process.env.HELPDESK_BOT_NUMBER), label: 'HR/IT Helpdesk Bot' },
  },

  // DM whitelist: sirf in numbers (ya LID digits) ke DMs process honge;
  // khali = koi DM nahi; "all" = sab DMs (sirf testing ke liye)
  customerDms: list(process.env.CUSTOMER_DMS).map(digits).filter(Boolean),
  customerDmsAll: list(process.env.CUSTOMER_DMS).some((v) => v.toLowerCase() === 'all'),
  warehouseTeamNumbers: list(process.env.WAREHOUSE_TEAM_NUMBERS).map(digits).filter(Boolean),
  // Numbers added to EVERY customer group the bot creates (dealer, customer
  // care, monitoring...). The customer's own number is added on top.
  groupDefaultMembers: list(process.env.GROUP_DEFAULT_MEMBERS).map(digits).filter(Boolean),
  // NEVER PUT IN A GROUP the bot makes, whatever list names them (founder,
  // 29 Oct: "bot never add prateek sir (+91 99994 92550) in any group").
  neverInGroups: list(process.env.NEVER_IN_GROUPS || '919999492550').map(digits).filter(Boolean),
  // The same check every group-making call uses (last 10 digits compared).
  notBarredFromGroups: (p) => {
    const ten = String(p || '').replace(/\D/g, '').slice(-10);
    return Boolean(ten) && !list(process.env.NEVER_IN_GROUPS || '919999492550').map(digits).some((n) => n.slice(-10) === ten);
  },
  groupSubjectPrefix: (process.env.GROUP_SUBJECT_PREFIX || 'Cartrends').trim(),
  // GROUPS_ANSWER_ALL=true: answer customers in ANY group the bot's number is
  // in - one it was added to, not only one it created. Off by default: an
  // unrelated group would otherwise hear from it. (On the Cloud API the
  // number is only ever in groups it created, so this matters for the linked
  // WhatsApp transport.)
  groupsAnswerAll: String(process.env.GROUPS_ANSWER_ALL || '').toLowerCase() === 'true',
  // ETA_OFFERS=true: after an order is punched with parts not in stock, offer
  // those parts to the customer as an advance order with their ETA
  // (core/advanceOrders), and tell whoever placed it. OFF for now (founder,
  // 29 Sep).
  etaOffers: String(process.env.ETA_OFFERS || '').toLowerCase() === 'true',
  // The parts an order could not punch: whoever placed it is asked "advance
  // order?" and their yes books it on the dealer portal (core/etaConsent).
  // On unless ADVANCE_ASK_FIRST=false, which goes back to the ETA offer above.
  // Nothing goes to ProcureHub either way (founder, 31 Oct).
  advanceAskFirst: String(process.env.ADVANCE_ASK_FIRST || '').toLowerCase() !== 'false',
  internalWarehouseName: process.env.INTERNAL_WAREHOUSE_NAME || 'Bijwasan',

  stockBroadcastTimes: times(process.env.STOCK_BROADCAST_TIMES, ['09:30', '16:00']),
  ivrFollowupTimes: times(process.env.IVR_FOLLOWUP_TIMES, ['11:30', '17:30']),
  invoiceChaseCron: process.env.INVOICE_CHASE_CRON || '0 * * * *',

  // ---- Dealer Portal: the ONLY source of stock and the ONLY place orders
  // are punched. Vendor stock reaches it from ProcureHub, not from here.
  dealerPortal: {
    baseUrl: (process.env.DEALER_PORTAL_BASE_URL || '').trim().replace(/\/$/, ''),
    username: (process.env.DEALER_PORTAL_USERNAME || '').trim(),
    // Cloudflare Access service token in front of the portal (29 Oct). Both or neither.
    cfClientId: (process.env.DEALER_PORTAL_CF_CLIENT_ID || '').trim(),
    cfClientSecret: (process.env.DEALER_PORTAL_CF_CLIENT_SECRET || '').trim(),
    password: (process.env.DEALER_PORTAL_PASSWORD || '').trim(),
    // Permanent / refresh token. When set, no interactive login is performed.
    token: (process.env.DEALER_PORTAL_TOKEN || '').trim(),
    // Endpoint paths are env-configurable ON PURPOSE: /auth/login is verified,
    // but the analyze/confirm paths are still to be confirmed with Aneeq sir.
    // When he shares them this is a .env change, not a code change.
    loginPath: (process.env.DEALER_PORTAL_LOGIN_PATH || '/auth/login').trim(),
    // The access token lasts 8 hours. Renewing it a few minutes early costs
    // one request; discovering it expired costs a customer a failed message
    // and a retry. Verified 21 Sep against the live portal.
    refreshPath: (process.env.DEALER_PORTAL_REFRESH_PATH || '/auth/refresh-token').trim(),
    // DISCOVERED from the live OpenAPI spec (vagmine.vagminetech.com), 1 Sep 2026:
    //   analyze -> POST /api/v1/PUSH_ORDER/analyze      { items:[{part_no,quantity}] }
    //   confirm -> POST /api/v1/purchase-orders/confirm { user_id, lines:[...] }
    // Paths here are relative to DEALER_PORTAL_BASE_URL (which ends in /api/v1).
    analyzePath: (process.env.DEALER_PORTAL_ANALYZE_PATH || '/PUSH_ORDER/analyze').trim(),
    confirmPath: (process.env.DEALER_PORTAL_CONFIRM_PATH || '/purchase-orders/confirm').trim(),
    // confirm requires user_id; analyze needs a dealer-linked token. The
    // branch id scopes allocation to a Cartrends warehouse (e.g. 103 =
    // Bijwasan Hub HO, 23 = Bijwasan Warehouse).
    userId: parseInt(process.env.DEALER_PORTAL_USER_ID || '0', 10) || null,
    // commercial-analyze prices against an ACCOUNT. For a customer the portal
    // knows we use theirs, and they get their own discount. For everyone else
    // — a number not registered yet — this account is used to read the
    // portal's MRP, and ONLY the MRP: the discount on it belongs to this
    // account, not to the person asking. Unset = no portal price for an
    // unregistered customer, and the Odoo MRP is used as before.
    listPriceAccountId: parseInt(process.env.DEALER_PORTAL_ACCOUNT_ID || '0', 10) || null,
    sourceBranchDealerId: parseInt(process.env.DEALER_PORTAL_BRANCH_ID || '0', 10) || null,
    timeoutMs: parseInt(process.env.DEALER_PORTAL_TIMEOUT_MS || '20000', 10),
    // A long list's stock and price calls (core/patience).
    listBatch: Math.max(1, parseInt(process.env.DEALER_PORTAL_LIST_BATCH || '5', 10)),
    listTimeoutMs: parseInt(process.env.DEALER_PORTAL_LIST_TIMEOUT_MS || '60000', 10),
    // THE PUNCH WAITS LONGER (founder, 12 Oct: "Give the punch call up to 300
    // seconds instead of 20"). 12 Oct, live: The MANIC MECHANIC's order was
    // made on the portal (2160) while the bot gave up at 20 s and said it
    // had failed.
    punchTimeoutMs: parseInt(process.env.DEALER_PORTAL_PUNCH_TIMEOUT_MS || '300000', 10),
    // A quoted quantity goes stale: another order may take the same stock.
    // Past TTL a confirm re-checks and asks again; past MAX_AGE the draft is
    // abandoned and the customer is asked to resend.
    quoteTtlMinutes: parseInt(process.env.QUOTE_TTL_MINUTES || '60', 10),
    quoteMaxAgeHours: parseInt(process.env.QUOTE_MAX_AGE_HOURS || '24', 10),

    // MASTER SWITCH for punching real sales orders. While testing against the
    // live portal every stray "yes" creates a real order someone has to cancel
    // by hand, so this defaults to OFF: the bot quotes, drafts and answers
    // exactly as it will in production, and stops at the last step.
    // Set ORDER_CONFIRM_ENABLED=true in .env to go live.
    confirmEnabled: String(process.env.ORDER_CONFIRM_ENABLED || '').trim().toLowerCase() === 'true',
    // AN ORDER THAT WOULD GO FOR APPROVAL is confirmed by the customer / the
    // agent instead (founder, 7 Oct): the full order to them, and their OK
    // punches it. Loss billing still goes to Prateek Sir. ORDER_SELF_CONFIRM=
    // false sends orders to the Sales Heads again.
    selfConfirm: String(process.env.ORDER_SELF_CONFIRM || 'true').trim().toLowerCase() !== 'false',

    // SEPARATE admin identity for the data-entry script. The sales bot must not
    // hold the right to create users or move product prices — it runs all day
    // on messages from outside the company. Blank = fall back to the sales
    // account, which then fails on create with a clear permission error.
    adminUsername: (process.env.DEALER_PORTAL_ADMIN_USERNAME || '').trim(),
    adminPassword: (process.env.DEALER_PORTAL_ADMIN_PASSWORD || '').trim(),
    adminToken: (process.env.DEALER_PORTAL_ADMIN_TOKEN || '').trim(),

    // THE LOGIN THAT APPROVES DISCOUNT RULES on the portal. The admin login
    // writes the rule, and the portal answers 403 when that same login then
    // approves it (28 Sep, live: rules 2872 created and updated, both left
    // PENDING, so order punch gave 0%). A second user holding the portal's
    // discount-approval permission goes here. Blank = the admin login.
    approverUsername: (process.env.DEALER_PORTAL_APPROVER_USERNAME || '').trim(),
    approverPassword: (process.env.DEALER_PORTAL_APPROVER_PASSWORD || '').trim(),
    approverToken: (process.env.DEALER_PORTAL_APPROVER_TOKEN || '').trim(),

    // ONE AGENT, HIS OWN LOGIN. An order that comes from a number listed here
    // is punched on THAT agent's portal account, not on the bot's shared sales
    // account — so the portal's own records show Ronak's orders as Ronak's
    // work, under his user, with nothing else about his messages changed.
    // Stock and rates are still read on the bot's login: only the punch moves.
    // A number not listed here punches exactly as before.
    staffLogins: staffLogins(process.env.DEALER_PORTAL_STAFF_LOGINS),

    // PRATEEK SIR'S OWN ORDERS ON THE SUPER ADMIN LOGIN (founder, 30 Nov: "using super admin login can prateek
    // sir punch order by it own number?" -> "Yes, set it up"; then "makesure bot never use super admin login for
    // other agent admin order punch"). ONLY his number, fixed here: SUPER_ADMIN_PUNCH=off switches it off, and no
    // setting can add another number.
    superAdminPunchers: /^off$/i.test(String(process.env.SUPER_ADMIN_PUNCH || '').trim()) ? [] : ['9999492550'],

    // Token lifecycle: the portal's access_token expires; these control
    // proactive refresh so no customer request ever hits an expired token.
    tokenLifetimeMs: parseFloat(process.env.DEALER_PORTAL_TOKEN_LIFETIME_HOURS || '8') * 60 * 60 * 1000,
    refreshBeforeMs: parseFloat(process.env.DEALER_PORTAL_REFRESH_BEFORE_MIN || '5') * 60 * 1000,
  },

  // Official WhatsApp Cloud API (Meta) — customer line ka production transport
  cloud: {
    token: (process.env.WA_CLOUD_TOKEN || '').trim(),
    phoneNumberId: (process.env.WA_PHONE_NUMBER_ID || '').trim(),
    wabaId: (process.env.WA_WABA_ID || '').trim(),
    verifyToken: (process.env.WA_VERIFY_TOKEN || 'cartrends-autoflow-verify').trim(),
    // Meta signs every webhook POST with this (App Settings -> Basic ->
    // App Secret). Unset = signatures are not checked, which is how it was
    // until 12 Sep: anyone who knew the public URL could post as a customer.
    appSecret: (process.env.WA_APP_SECRET || '').trim(),
  },
  // 'linked' (QR wala, default) ya 'cloud' (official API) — customer bot ke liye
  customerTransport: (process.env.CUSTOMER_TRANSPORT || 'linked').trim().toLowerCase(),

  // Render par chal raha webhook relay (incoming Cloud API messages ka rasta)
  relay: {
    url: (process.env.WEBHOOK_RELAY_URL || '').trim().replace(/\/$/, ''),
    secret: (process.env.WEBHOOK_RELAY_SECRET || '').trim(),
    // 3s poll meant a customer could wait 3s before the bot even SAW the
    // message — the slowest part of the whole round trip. 1.2s halves the
    // felt delay and also keeps the free Render instance awake.
    pollMs: parseInt(process.env.WEBHOOK_RELAY_POLL_MS || '1200', 10),
    // A CUSTOMER'S BURST IS ONE MESSAGE (QA review Phase 3): plain typed
    // messages from one customer arriving within this long of each other are
    // answered together, once — "brake pad", "swift ka", "2 set" is one
    // question. 0 = off. Never for staff, photos, swipe-replies or groups.
    burstMs: parseInt(process.env.WEBHOOK_BURST_MS || '2200', 10),
    burstMaxMs: parseInt(process.env.WEBHOOK_BURST_MAX_MS || '6000', 10),
  },

  // A GROUP'S LONG MEMORY AND HOW PEOPLE TALK IN IT (core/groupMemory; founder, 13 Nov). off | shadow | on.
  // shadow: kept, and what the bot would read is only logged. on: it goes in front of every group reply.
  groupMemory: {
    mode: ['shadow', 'on'].includes(String(process.env.GROUP_MEMORY || '').toLowerCase()) ? String(process.env.GROUP_MEMORY).toLowerCase() : 'off',
  },

  // THE GLOBAL CONVERSATION ENGINE (core/convo; founder, 3 Nov). off | shadow | on. It only
  // stores messages for now; nothing the bot says or does reads it.
  conversationEngine: {
    mode: ['shadow', 'on'].includes(String(process.env.CONVERSATION_ENGINE || '').toLowerCase()) ? String(process.env.CONVERSATION_ENGINE).toLowerCase() : 'off',
    idleHours: Number(process.env.CONVERSATION_IDLE_HOURS) > 0 ? Number(process.env.CONVERSATION_IDLE_HOURS) : 12,
    // Module 2: what it would decide about each message, written down and acted on by nothing. off | shadow.
    intelligence: String(process.env.CONVERSATION_INTELLIGENCE || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Module 3: which task each message belongs to, written down and acted on by nothing. off | shadow.
    tasks: String(process.env.CONVERSATION_TASKS || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Module 4: what a verified customer has asked for, across days. off | shadow. Needs Module 3.
    memory: String(process.env.CONVERSATION_MEMORY || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Search by meaning: embeds summaries, which costs credit. Off unless asked for.
    memoryEmbed: String(process.env.CONVERSATION_MEMORY_EMBED || '').toLowerCase() === 'on',
    // Module 5: what the part search rules would show. off | shadow. Needs Module 3.
    partSearch: String(process.env.CONVERSATION_PART_SEARCH || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // An exact number in stock: 'family' keeps its Maruti revisions beside it (founder, 2 Nov); 'only' shows it alone.
    partExact: String(process.env.CONVERSATION_PART_EXACT || '').toLowerCase() === 'only' ? 'only' : 'family',
    // Step 9: one decision per message, beside what the bot did. off | shadow. Needs Modules 2 and 6.
    decisions: String(process.env.CONVERSATION_DECISIONS || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Module 6: who is handling each conversation. off | shadow. Needs Module 2.
    handover: String(process.env.CONVERSATION_HANDOVER || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Quiet minutes after a staff reply before the bot would take it back up.
    handoverHoldMin: Number(process.env.CONVERSATION_HANDOVER_HOLD_MIN) > 0 ? Number(process.env.CONVERSATION_HANDOVER_HOLD_MIN) : 30,
    // Module 7: what the portal says of an order, and of what the bot says of one. off | shadow. Needs Module 2.
    orderStatus: String(process.env.CONVERSATION_ORDER_STATUS || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Module 8: the private loss approval, beside what really happens. off | shadow.
    loss: String(process.env.CONVERSATION_LOSS || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // Module 9: each SO and bill PDF, and how a bill would reply to its SO. off | shadow.
    docLinks: String(process.env.CONVERSATION_DOC_LINKS || '').toLowerCase() === 'shadow' ? 'shadow' : 'off',
    // The model for the intents the rules leave open. Costs credit: off unless asked for.
    intelligenceModel: String(process.env.CONVERSATION_INTELLIGENCE_MODEL || '').toLowerCase() === 'on',
  },

  // THE PYTHON PORT, IN SHADOW (founder, 25 Oct: "user msg is send to both code
  // and send to customer by JS code for now"). BOT_MIGRATION_MODE:
  //   js_only (default) - nothing leaves this bot
  //   shadow            - every inbound message and every text we send is
  //                       copied to the Python bot, which checks its own
  //                       reading against ours. JS alone answers and acts.
  // Any other value is refused at boot and treated as js_only: later stages
  // (Python answering) do not exist yet and are never switched on by accident.
  migration: {
    mode: (process.env.BOT_MIGRATION_MODE || 'js_only').trim(),
  },
  pyMirror: {
    url: (process.env.PY_MIRROR_URL || '').trim().replace(/\/$/, ''),
    secret: (process.env.PY_MIRROR_SECRET || '').trim(),
    timeoutMs: parseInt(process.env.PY_MIRROR_TIMEOUT_MS || '2000', 10),
    // Copies waiting for a Python that is restarting: at most this many, for at
    // most this long, tried at most this often. Past any of these, dropped.
    queueMax: parseInt(process.env.PY_MIRROR_QUEUE_MAX || '500', 10),
    maxAgeMs: parseInt(process.env.PY_MIRROR_MAX_AGE_MIN || '15', 10) * 60 * 1000,
    maxAttempts: parseInt(process.env.PY_MIRROR_MAX_ATTEMPTS || '6', 10),
  },

  adminNumbers: list(process.env.ADMIN_NUMBERS).map(digits).filter(Boolean),
  // WHO MAY HAVE A CUSTOMER'S WHATSAPP GROUP MADE, besides the admins (founder, 18 Nov: "make prateek sir and N.K.Jain
  // sir can create group like shubham maurya doing"). N.K. Jain Sir by default.
  groupMakers: list(process.env.GROUP_MAKER_NUMBERS || '919810238966').map(digits).filter(Boolean),

  // Who hears about a Data Entry request that could NOT be completed. Kept
  // separate from ADMIN_NUMBERS on purpose: the people who run the bot are
  // not the people who chase an incomplete request form.
  dataEntryAlertNumbers: list(process.env.DATA_ENTRY_ALERT_NUMBERS).map(digits).filter(Boolean),
  // Numbers that only ever ASK. They get a straight availability answer and
  // nothing else: no cart, no "confirm?", no order. Founder's line — "vo
  // kabhi order karenge hi nahi, to unka draft bhi mat banana."
  inquiryOnlyNumbers: list(process.env.INQUIRY_ONLY_NUMBERS).map(digits).filter(Boolean),
  // Numbers the bot never answers in a group (founder, 7 Dec: Himanshu's old …9429 in SAI CAR DECOR). An agent's
  // number the portal moved to a new one is on it by itself (salesAgents.movedAway).
  neverReplyNumbers: list(process.env.NEVER_REPLY_NUMBERS).map(digits).filter(Boolean),
  // Salesmen: the numbers that may order FOR a customer ("Kalra Motors ka SO
  // bana do"). Written 91XXXXXXXXXX - normPhone() never adds the prefix.
  salesTeamNumbers: list(process.env.SALES_TEAM_NUMBERS).map(digits).filter(Boolean),
  // PDF reading shells out to Python. It can be switched off without touching
  // the rest of the bot — it degrades to "ask a person", which is what
  // happened before it existed.
  // How long an out-of-stock part takes. The portal gives no lead time of
  // its own (every allocation comes back with tatDays: null), so this is the
  // founder's rule, written once. Shown to the customer as "ETA = 7 days".
  onOrderEtaDays: Math.max(1, parseInt(process.env.ON_ORDER_ETA_DAYS || '7', 10)),
  // How staff find a customer: 'any' (28 Sep - mobile, GSTIN or name) or
  // 'mobile' (the 26 Sep rule - the mobile number only).
  customerSearchBy: (process.env.CUSTOMER_SEARCH_BY || 'any').trim().toLowerCase(),
  documents: {
    pdf: (process.env.PDF_READING || 'on').toLowerCase() !== 'off',
  },
  dailyReportTime: (process.env.DAILY_REPORT_TIME || '20:00').trim(),
  // The CSV report to the Sales Heads: customers created, sales, approvals.
  approvalReportTime: (process.env.APPROVAL_REPORT_TIME || '18:00').trim(),
  // THE DAY-END PENDENCY (founder, 3 Oct): which orders stalled today because
  // the payment did not come, and every enquiry still held — agent by agent,
  // with the customer and what they owe — to Arun Sir and Prateek Sir.
  pendencyReportTime: (process.env.PENDENCY_REPORT_TIME || '19:00').trim(),
  pendencyReportTo: nameMap(process.env.PENDENCY_REPORT_TO || '919773900582:Arun Sir,919999492550:Prateek Sir'),
  // THE MORNING OUTSTANDING (founder, 3 Oct: "Morning mei ... kitna customer
  // ka outstanding hai ... complete customer total to prateek sir and arun
  // sir" — "Every ledger should be fetched with Agent mapping Only"): every
  // customer's outstanding, grouped by the agent the portal maps them to.
  // EACH AGENT'S OWN day-end pendency (founder, 3 Oct: "agent mapping jis bhi
  // customer ke saath hai agent gets the data"), sent to the number in their
  // portal group. AGENT_WHATSAPP corrects one that is not the number they use
  // on WhatsApp: "6204992523:919217030418" (portal number : WhatsApp number).
  // AGENT_PENDENCY=false switches the agents' messages off.
  agentPendency: bool(process.env.AGENT_PENDENCY, true),
  agentWhatsapp: (() => {
    const out = {};
    for (const pair of String(process.env.AGENT_WHATSAPP || '').split(',')) {
      const [a, b] = pair.split(':').map((s) => String(s || '').replace(/\D/g, ''));
      if (a && b) out[a.slice(-10)] = b.length === 10 ? '91' + b : b;
    }
    return out;
  })(),
  // WHO APPROVES A CREDIT NOTE an agent asks for (founder, 3 Oct): the
  // request goes to these AND the accounts team (payments.accountants), who
  // issue it in Odoo after the OK.
  // Who else gets every credit note request (founder, 5 Oct): the accounts
  // team beyond the payment accountants (Anurag is one) — they make it in
  // Odoo and reply "done" — and the warehouse, told so the goods are expected.
  creditNoteAccounts: nameMap(process.env.CREDIT_NOTE_ACCOUNTS || '919312464667:Sunny'),
  creditNoteWarehouse: nameMap(process.env.CREDIT_NOTE_WAREHOUSE || '919250940977:Thakur Das,918210045690:Rahul Sinha'),
  // Nobody by default (founder, 5 Oct: "don't send to Prateek Sir, Arun Sir
  // credit note"): the accounts team makes it and replies "done" with no OK
  // first. Numbers here bring back the approval step for them.
  creditNoteApprovers: nameMap(process.env.CREDIT_NOTE_APPROVERS || ''),
  // A customer whose home branch is Mansarovar: the request goes to Surender ji
  // too (founder, 10 Oct: "in credit note if customer has home branch
  // mansarover then bot send the credit note request to surender ji").
  creditNoteMansarovar: nameMap(process.env.CREDIT_NOTE_MANSAROVAR || '918741835695:Surender'),
  outstandingReportTime: (process.env.OUTSTANDING_REPORT_TIME || '09:00').trim(),
  // THE DAILY SALES REPORT PDF (core/dayReport; founder, 18 Nov: "this report daily goes to prateek sir and arun sir")
  // and the weekly parts in demand, Monday morning.
  dayReportTime: (process.env.DAY_REPORT_TIME || '21:00').trim(),
  dayReportTo: nameMap(process.env.DAY_REPORT_TO || '919999492550:Prateek Sir,919773900582:Arun Sir'),
  weeklyDemandTime: (process.env.WEEKLY_DEMAND_TIME || '09:00').trim(),
  // The month's part trend (core/monthTrend), on the last day of the month.
  monthlyTrendTime: (process.env.MONTHLY_TREND_TIME || '20:00').trim(),
  outstandingReportTo: nameMap(process.env.OUTSTANDING_REPORT_TO || '919999492550:Prateek Sir,919773900582:Arun Sir'),
  // Payment reminders, two days before the collection date (core/collectionReminders).
  // REMINDER_TIME=off turns them off.
  reminderTime: (process.env.REMINDER_TIME || '10:00').trim(),
  // 9 am: each field agent's beat for the day (core/beatRoute).
  beatTime: (process.env.BEAT_TIME || '09:00').trim(),
  // 6 pm: each agent's order updates of the day (core/orderUpdates).
  orderSummaryTime: (process.env.ORDER_SUMMARY_TIME || '18:00').trim(),
  // Back-in-stock alerts (core/restockWatch): when, each day. RESTOCK_TIMES=off turns them off.
  // 9 am: each customer group's morning — its own greeting, parts asked in the last 7 days that have come in, and the
  // last ask on an earlier day's cart (core/morningFollowup). MORNING_FOLLOWUP_TIME=off turns it off.
  morningFollowupTime: (process.env.MORNING_FOLLOWUP_TIME || '09:00').trim(),
  restockTimes: String(process.env.RESTOCK_TIMES || '11:00,17:00')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,2}:\d{2}$/.test(s)),
  // OUR OWN GROUPS (founder, 2 Nov: "CarTrends Sales Order is a group of internal
  // members, but customer payment images come here too"): never one customer's group;
  // a payment photo there is for the customer written with it. Comma-separated ids.
  internalGroups: String(process.env.INTERNAL_GROUP_IDS ?? '120363426275074403').split(',').map((g) => g.replace(/\D/g, '')).filter(Boolean),
  // The dashboard (/dashboard): its data is shown only with this key. Unset = off.
  dashboardKey: (process.env.DASHBOARD_KEY || '').trim(),
  // SUPER ADMIN (founder, 30 Oct): signing in to the dashboard with THIS key also
  // opens the super-admin features (editing a customer request before it is
  // approved). Unset = nobody is super admin.
  superAdminKey: (process.env.SUPER_ADMIN_KEY || '').trim(),
  // ANOTHER APP ASKS US TO MESSAGE A CUSTOMER (founder, 10 Oct): it calls
  // POST /api/notify/customer with the customer's number, and the bot sends
  // them this approved WhatsApp template. Its own key — never the dashboard's.
  // THE DEALER PORTAL TELLS THE BOT AN ORDER'S STATUS (founder, 20 Nov): its own key, header x-api-key, on
  // POST /api/portal/order-status (console/server mountNotify, core/orderUpdates.onPortalEvent). Unset = the API is off.
  portalStatus: {
    apiKey: (process.env.PORTAL_STATUS_API_KEY || '').trim(),
  },
  notify: {
    apiKey: (process.env.NOTIFY_API_KEY || '').trim(),
    template: (process.env.CUSTOMER_NOTIFY_TEMPLATE || '').trim(),
    lang: (process.env.CUSTOMER_NOTIFY_TEMPLATE_LANG || 'en').trim(),
  },
  // A second port that serves ONLY the dashboard (console/server.startDashboard),
  // for opening to the team. 0 / unset = off.
  dashboardPort: parseInt(process.env.DASHBOARD_PORT || '0', 10) || 0,

  // human-confirm escalation: confusion par is number ko DM, itni der jawab
  // ka intezar, phir customer ko fallback reply. Helper ka jawab PERMANENTLY
  // seekha jaata hai (core/knowledge.js) — wahi sawal dobara nahi poocha jaata.
  escalationNumber: digits(process.env.ESCALATION_NUMBER || '919999492550'),
  // Copied on enquiries, loss billing, credit notes, payment and cheque photos and credit-control
  // blocks, for information only (core/fyi; founder, 5 Nov: Anik Sir). "" copies nobody.
  fyiNumbers: String(process.env.FYI_NUMBERS ?? '919873261929').split(',').map((p) => digits(p)).filter(Boolean),
  // Voice notes go to their OWN person. Nothing else about escalation
  // changes: part questions, documents, rates and everything else still go
  // to escalationNumber exactly as before.
  voiceEscalationNumber: digits(
    process.env.VOICE_ESCALATION_NUMBER || process.env.ESCALATION_NUMBER || '919999492550',
  ),
  escalationTimeoutMs: Math.max(10, parseFloat(process.env.ESCALATION_TIMEOUT_MIN || '5') * 60) * 1000,

  ivr: {
    provider: (process.env.IVR_PROVIDER || 'mock').trim().toLowerCase(),
    twilio: {
      sid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
      token: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
      from: (process.env.TWILIO_FROM_NUMBER || '').trim(),
    },
  },

  // The IT-support mailbox the approved Data Entry requests land in.
  // IMAP + a Google App Password: no OAuth client, no Cloud project, nothing
  // that needs a second person to set up.
  // The IT-support mailbox the approved Data Entry requests land in.
  // Reuses the Gmail OAuth credentials already in .env. The token is scoped
  // gmail.readonly, so this can read mail and nothing else — it cannot mark,
  // move or delete anything.
  mailbox: {
    clientId: (process.env.GMAIL_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GMAIL_CLIENT_SECRET || '').trim(),
    refreshToken: (process.env.GMAIL_REFRESH_TOKEN || '').trim(),
    // Gmail search syntax — the same string you can paste into Gmail's own
    // search box to see exactly what the bot will pick up.
    // newer_than keeps a first live run from trying to create every account in
    // the mailbox's history — there are ~200 of them, all long since entered
    // by hand. Widen it deliberately, never by accident.
    query: (process.env.MAIL_QUERY || 'subject:("Creation Request") newer_than:2d').trim(),
    pollMinutes: parseInt(process.env.GMAIL_POLL_INTERVAL_SECONDS || '300', 10) / 60,
    // OFF by default, like order confirmation: reading mail is safe, creating
    // accounts in the live portal is not something a default should enable.
    autoCreate: String(process.env.MAIL_AUTO_CREATE || '').trim().toLowerCase() === 'true',
  },

  // Odoo (erp.cartrends.co.in): read-only, for the ledger and credit notes
  // behind a customer's balance. ODOO_URL may be pasted with the web
  // client's /odoo path; integrations/odoo.js uses its origin.
  odoo: {
    url: (process.env.ODOO_URL || '').trim(),
    db: (process.env.ODOO_DB || '').trim(),
    username: (process.env.ODOO_USERNAME || '').trim(),
    apiKey: (process.env.ODOO_API_KEY || '').trim(),
    timeoutMs: Number(process.env.ODOO_TIMEOUT_MS || 30000),
  },

  ai: {
    // Phase 3 of the pipeline review: the Understand model runs beside the bot
    // and writes what it WOULD have decided to /shared/shadow.jsonl. It answers
    // nobody. AI_SHADOW=true switches it on (pipeline/shadow).
    shadow: (process.env.AI_SHADOW || '').toLowerCase() === 'true',
  },

  // GSTIN -> the firm (integrations/gst, gstinapi.in). Fills in the half of
  // the customer form nobody should have to type. NOTE the URL has no /api
  // in it — /api/v1/gstin answers "Route not found" for every key, which
  // looks exactly like a bad one. Blank key = the form asks by hand.
  gst: {
    apiKey: (process.env.GST_API_KEY || '').trim(),
    url: (process.env.GST_API_URL || 'https://gstinapi.in/v1/gstin').trim(),
    timeoutMs: parseInt(process.env.GST_TIMEOUT_MS || '15000', 10),
  },

  // NEW CUSTOMER, asked for over WhatsApp.
  //
  // The paper form is "filled by the sales person, goes to Sales Head for
  // approval, then to the data team". This is the same form asked one
  // question at a time in chat — and the approval step is kept, because the
  // fields it gates are credit and discount. Nothing reaches the portal
  // until an approver says yes.
  //
  // The phone:name lists were already in .env and read by nothing; this is
  // what finally uses them.
  // PAYMENT BEFORE A NEW ORDER (founder, 25 Sep). A customer with a due
  // balance of Rs 1 or more is asked to settle it first, with a payment QR;
  // the accountant confirms what came in (core/payments).
  payments: {
    // "919971194578:Anurag" — who confirms a payment arrived.
    accountants: nameMap(process.env.ACCOUNTANT_NUMBERS || '919971194578:Anurag'),
    // THE COLLECTION GROUP (founder, 30 Oct): every payment photo — a UPI
    // screenshot, a cheque, a phone showing the payment — goes there with the
    // customer's details, and no longer to the accountants one by one. The
    // Whapi group number is a member. "" sends them to the accountants as before.
    collectionGroup: String(process.env.COLLECTION_GROUP_ID ?? '120363429330854010').replace(/\D/g, ''),
    // The QR: built for the exact amount from a UPI id, or a fixed image.
    upiId: (process.env.PAYMENT_UPI_ID || '').trim(),
    upiName: (process.env.PAYMENT_UPI_NAME || 'Cartrends').trim(),
    qrImage: (process.env.PAYMENT_QR_IMAGE || '').trim(),
    // The cheque-leaf photo with our account number and IFSC, sent with the QR (founder, 3 Nov).
    bankImage: (process.env.PAYMENT_BANK_IMAGE ?? 'payment-bank.jpg').trim(),
    // Below this, a balance counts as settled.
    settledBelow: Number(process.env.PAYMENT_SETTLED_BELOW || 1),
    // ORDER ON CREDIT WHILE THERE IS ROOM (founder, 7 Oct): an amount due does
    // not hold a new order while the order fits in the credit limit still
    // free and no bill is past its collection days. CREDIT_ROOM=false holds
    // on any amount due, as before.
    creditRoom: String(process.env.CREDIT_ROOM || 'true').toLowerCase() !== 'false',
    // How often held orders are re-checked against the portal's balance, so
    // a payment made straight to the bank releases the order by itself.
    heldCheckMinutes: Number(process.env.HELD_ORDER_CHECK_MINUTES || 15),
  },

  // LOSS BILLING (founder, 30 Sep): an order line sold below our purchase
  // cost is punched only after Prateek Sir's OK (core/lossBilling).
  lossBilling: {
    approvers: nameMap(process.env.LOSS_APPROVER_NUMBERS || '919999492550:Prateek Sir'),
    // The portal's base_price is our purchase cost; the customer's price
    // includes GST. Compared ex-GST unless the cost is said to include it.
    costIncludesGst: String(process.env.LOSS_COST_INCLUDES_GST || '').toLowerCase() === 'true',
    defaultTaxPercent: Number(process.env.LOSS_DEFAULT_TAX_PERCENT || 18),
    // THE PORTAL'S RULE, NOT JUST "BELOW COST" (13 Oct, live: ORD-1201
    // passed our check and the portal refused it — LOSS_BILLING_DETECTED;
    // 10 Oct it said "No line is below the required 2% FIFO margin"). A line
    // is a loss when it sells under cost plus this margin.
    minMarginPercent: Number(process.env.LOSS_MIN_MARGIN_PERCENT || 2),
    enabled: String(process.env.LOSS_BILLING_CHECK || 'true').toLowerCase() !== 'false',
  },

  creation: {
    // Who may be asked to fill one in, and what to call them.
    team: nameMap(process.env.CREATION_TEAM_NUMBERS),
    // Who says yes. Without one of these the flow still collects, but
    // nothing can be created — deliberately.
    approvers: nameMap(process.env.CREATION_APPROVER_NUMBERS),
    // Told when an account is made, so the desk is not surprised by it.
    notify: nameMap(process.env.CREATION_NOTIFY_NUMBERS),
    // NEW-CUSTOMER APPROVAL (founder, 29 Sep): the request goes ONLY to these,
    // and only they can approve or reject it. The approvers above keep every
    // other request (orders, the daily report).
    accountApprovers: nameMap(process.env.ACCOUNT_APPROVER_NUMBERS || '919773900582:Arun Sir'),
    // A CUSTOMER OPENING THEIR OWN ACCOUNT is approved by these instead
    // (founder, 5 Oct: customer creation done by the customer -> Prateek Sir
    // only; done by an agent -> Arun Sir only).
    selfAccountApprovers: nameMap(process.env.SELF_ACCOUNT_APPROVER_NUMBERS || '919999492550:Prateek Sir'),
    // Told when a new customer is approved or rejected (besides the agent who
    // opened it and the customer).
    accountDecisionNotify: nameMap(process.env.ACCOUNT_DECISION_NOTIFY || '919999492550:Prateek Sir'),
    // WHO GETS THE NEW CUSTOMER'S DETAILS once the account is open (founder,
    // 29 Sep: Tez Expert - Alam ji and Shubham Kumar). "phone:name,...".
    accountCreatedTeam: nameMap(process.env.ACCOUNT_CREATED_TEAM || '919217030408:Alam ji,919122781913:Shubham Kumar'),
    // WHO CHECKS AND FIXES A WRONG MRP (founder, 3 Oct: "if any field sales
    // person or customer identify a MRP issue ... it should go to Shubham
    // Kumar, Alam Sir, Ujjwal to check and fix MRP"). Every report goes to all
    // of them; the first to mark it done closes it for the rest.
    mrpTeam: nameMap(process.env.MRP_TEAM || '919122781913:Shubham Kumar,919217030408:Alam Sir,918178412512:Ujjwal'),
    // Told when an agent sets up or changes a discount. A notice only: the
    // rule is approved or rejected on the Dealer Portal by a Super Admin.
    discountSetupNotify: nameMap(process.env.DISCOUNT_SETUP_NOTIFY || '919999492550:Prateek Sir'),
    // WHO APPROVES A DISCOUNT ON WHATSAPP before it goes to the portal
    // (founder, 30 Sep: Arun Sir). Only these may say OK / NO to a DSC-…;
    // their decision goes to discountSetupNotify (Prateek Sir), who then
    // approves or rejects the rule on the Dealer Portal as Super Admin.
    discountApprovers: nameMap(process.env.DISCOUNT_APPROVER_NUMBERS || '919773900582:Arun Sir'),
    // ONE AGENT'S APPROVALS TO SOMEONE ELSE (founder, 14 Nov: "make himanshu sale agent all approval(customer
    // creation , discount approval ) goes to prateek sir" -> only Himanshu's requests). The new accounts and the
    // discounts (and collection days) an agent asks for go to these approvers instead of Arun Sir; everyone else's
    // are unchanged. "agentPhone>approverPhone:Name;approverPhone:Name,agentPhone>...".
    approversForAgent: (() => {
      const out = {};
      for (const pair of list(process.env.APPROVERS_FOR_AGENT || '919599989429>919999492550:Prateek Sir')) {
        const i = pair.indexOf('>');
        if (i < 0) continue;
        const agent = digits(pair.slice(0, i));
        const who = nameMap(pair.slice(i + 1).split(';').join(','));
        if (agent && Object.keys(who).length) out[agent] = who;
      }
      return out;
    })(),
    // The commercial terms a CUSTOMER is never asked for. A person being
    // onboarded does not set their own credit limit.
    defaultCreditDays: parseInt(process.env.CREATION_DEFAULT_CREDIT_DAYS || '1', 10),
    defaultCreditLimit: parseFloat(process.env.CREATION_DEFAULT_CREDIT_LIMIT || '100000'),
  },

  // Number plate -> what the car is (integrations/vahan). Cashfree's
  // verification suite wraps the VAHAN registry; the key is their client
  // SECRET and the client id rides in VAHAN_API_HEADERS as x-client-id.
  // Their production API refuses any IP not whitelisted in their dashboard,
  // so a new server needs its IP added there before this works at all.
  // Blank key = mock mode, reading data/mock-vehicles.json.
  vahan: {
    apiKey: (process.env.VAHAN_API_KEY || '').trim(),
    url: (process.env.VAHAN_API_URL || 'https://api.cashfree.com/verification/vehicle-rc').trim(),
    // Their reference field differs between products, so it is named in env.
    refParam: (process.env.VAHAN_API_REF_PARAM || 'verification_id').trim(),
    timeoutMs: parseInt(process.env.VAHAN_TIMEOUT_MS || '20000', 10),
    headers: (() => {
      try {
        const h = JSON.parse(process.env.VAHAN_API_HEADERS || '{}');
        return h && typeof h === 'object' ? h : {};
      } catch (e) {
        // A broken JSON blob here must not stop the bot booting — the
        // lookup simply goes without the header and says why.
        return {};
      }
    })(),
  },

  // OUR WEBSITE'S PRODUCT PHOTOS (founder, 3 Oct: "It should fetch the
  // Products Photograph from website, so that Products are recognized
  // Properly"). cartrends.in is a Shopify store; its sitemaps list every
  // product with its photo and a title ending "#PARTNO". The bot keeps a
  // local copy of the photographed ones (integrations/siteCatalog), refreshed
  // weekly, and uses it two ways: a photo of a bare part with no number on it
  // is compared against these (core/photoMatch), and the website photo of a
  // part is shown to the customer to confirm it is the one they mean.
  site: {
    baseUrl: (process.env.SITE_URL || 'https://cartrends.in').trim().replace(/\/$/, ''),
    // THE SHOPIFY APP (founder, 3 Oct: "i wanto fetch the images from the
    // shopify i am developing a app"). With a custom app's Admin API token
    // (scope read_products, nothing else) the catalogue is read in one bulk
    // operation: exact SKUs from the variants, unpublished products too.
    // Without one, the public sitemaps are read instead.
    shopifyStore: (process.env.SHOPIFY_STORE || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, ''),
    shopifyToken: (process.env.SHOPIFY_ADMIN_TOKEN || '').trim(),
    // ...or the app's client ID and secret (founder, 3 Oct): a token is minted
    // from them by the client-credentials grant, lives 24 hours, and a NEW
    // one is minted for every lookup (integrations/shopify).
    shopifyClientId: (process.env.SHOPIFY_CLIENT_ID || '').trim(),
    shopifyClientSecret: (process.env.SHOPIFY_CLIENT_SECRET || '').trim(),
    shopifyApiVersion: (process.env.SHOPIFY_API_VERSION || '2025-07').trim(),
    // Off = no crawl, no comparison, no photos shown; the bot works as before.
    enabled: bool(process.env.SITE_CATALOG, true),
    refreshHours: parseFloat(process.env.SITE_CATALOG_REFRESH_HOURS || '168'),
    // The model comparing a customer's photo with the website's - one extra
    // call per photo of a bare part (two with describing it). Off = the
    // website photos are still offered to the customer, by name, to pick from.
    photoMatchAi: bool(process.env.PHOTO_MATCH_AI, true),
    // How many website photos are put beside the customer's in one comparison.
    compareMax: parseInt(process.env.PHOTO_MATCH_MAX || '6', 10),
  },

  // THE MODEL: every photo, free-text parse, reply and name the bot asks for
  // goes to Gemini (core/ai.model). Same GEMINI_API_KEY as the voice notes
  // use, but its own model: reading a label is not transcribing audio.
  gemini: {
    apiKey: (process.env.GEMINI_API_KEY || '').trim(),
    // gemini-2.5-flash is RETIRED (404 "no longer available to new users").
    // 3.5-flash read the test label correctly in 3s on 21 Sep.
    visionModel: GEMINI_MODEL,
    timeoutMs: parseInt(process.env.GEMINI_VISION_TIMEOUT_MS || '30000', 10),
  },

  // How long an answer that is not a part number stays good for.
  knowledgeMemory: {
    // "We do not carry that" is true of a catalogue, not forever. After this
    // many days the question goes back to a person once, in case it is now
    // stocked. A wrong "not available" costs a sale; one extra question does
    // not.
    notCarriedDays: parseInt(process.env.NOT_CARRIED_MEMORY_DAYS || 30, 10),
  },

  // The catalogue index: which PART the customer means. Never what it costs
  // or whether we have it - see core/parts.
  // THE AGENT.
  //
  // One agent, every tool, a docstring on each so the model chooses rather
  // than a router deciding for it. Flash Lite because routing accuracy is
  // what matters here and it measured 94% at a fraction of the latency.
  agent: {
    // The name it answers to and signs off as. Appears in the system prompt
    // and nowhere else, so changing it here changes it everywhere.
    name: process.env.AGENT_NAME || 'Prateek',
    model: GEMINI_MODEL,
    // ON unless switched off. The agent is the ONLY way a customer is
    // answered now — there is no template path behind it — so "off" means
    // every customer message goes straight to a person with one fixed line
    // (bots/customerBot.agentUnavailable). AGENT_ENABLED=false does that on
    // purpose; a missing Gemini key does it too (agent/index.enabled).
    //
    // AGENT_ALLOW_FROM is gone: with no template path, a list could only
    // decide who gets no answer at all.
    enabled: String(process.env.AGENT_ENABLED || 'true').toLowerCase() !== 'false',
    // The STAFF agent (agent/staff): sales team, agents and admins are
    // understood and answered by the model, which drives the desk. Off =
    // the desk answers them directly, as before.
    staffEnabled: String(process.env.AGENT_STAFF || 'true').toLowerCase() !== 'false',
    // A runaway loop costs money and makes a customer wait. Measured: a
    // normal part-and-price turn is 2 to 4 tool calls.
    maxToolCalls: parseInt(process.env.AGENT_MAX_TOOL_CALLS || '10', 10),
    // RELIABILITY (QA review, 7 Oct). One turn may not run longer than this —
    // there was no deadline, and LangChain retries a model call six times.
    // 90 s: a list of parts searched on the web, one by one in parallel,
    // needs it (8 Oct, live test: six parts ran past 60 s). The customer has
    // had "ek minute" at 15 s.
    // 150 s (was 90): room for the price check's second 45 s when the portal is slow (founder, 30 Nov).
    turnTimeoutMs: parseInt(process.env.AGENT_TURN_TIMEOUT_MS || '150000', 10),
    modelRetries: parseInt(process.env.AGENT_MODEL_RETRIES || '2', 10),
    // How many agent turns (customer + staff) run at once on this box; the
    // rest wait their turn (each chat already runs one at a time).
    maxConcurrent: parseInt(process.env.AGENT_MAX_CONCURRENT || '6', 10),
    // How long a turn may wait for one of those places before it gives up (21 Nov: waiting had no limit).
    queueWaitMs: parseInt(process.env.AGENT_QUEUE_WAIT_MS || '120000', 10),
    // A turn still running after this gets one "ek minute" line (customers).
    holdingAfterMs: parseInt(process.env.AGENT_HOLDING_AFTER_MS || '15000', 10),
    // A reply a guard stopped gets ONE rewrite with the reason, before the
    // fixed fallback answers.
    repair: String(process.env.AGENT_REPAIR || 'true').toLowerCase() !== 'false',

    // THE CONTEXT — a running summary, and the last K messages word for word.
    // The thread itself keeps everything; this only decides what is SENT. See
    // agent/memory.js.
    //
    // K counts messages, tool calls included, and the cut always lands on a
    // customer message so no turn is split — so the window holds AT LEAST K.
    contextKeepMessages: parseInt(process.env.AGENT_CONTEXT_KEEP_MESSAGES || '20', 10),
    // How many messages leave the window before the summary is rewritten.
    // One at a time would be a summarising call on every turn.
    summaryBatch: parseInt(process.env.AGENT_SUMMARY_BATCH || '6', 10),
    // Writing a summary is reading, not judgement: the cheap model does it.
    summaryModel: GEMINI_MODEL,
    // The backstop: a summary that keeps failing, or one turn that went round
    // and round, never makes the request longer than this.
    contextMaxMessages: parseInt(process.env.AGENT_CONTEXT_MAX_MESSAGES || '60', 10),
    // THE OPEN WEB, for finding a part number our own sources do not have.
    // Grounded search runs through Gemini on the key the bot already holds,
    // so there is no second vendor and no second bill. Flash rather than
    // Flash Lite: this call reads search results, which is the one job in
    // the loop where the bigger model earns its latency.
    webSearchModel: GEMINI_MODEL,
    webSearchTimeoutMs: parseInt(process.env.AGENT_WEB_SEARCH_TIMEOUT_MS || '25000', 10),
    // How long a question may sit with the specialist before the paused
    // conversation is given up on. Longer than escalation's own five-minute
    // nudge on purpose: a hard part can take him an afternoon, and the
    // customer has already been told someone is looking.
    hitlHours: parseInt(process.env.AGENT_HITL_HOURS || '48', 10),
  },

  parts: {
    // Lower than the knowledge threshold on purpose. A part name is a short,
    // dense string and the customer writes a different short, dense string;
    // "Cartend wiper blade 16 number" against "Wiper Blade | 16 Inches | All
    // Cars" is a real match that scores nothing like a paraphrased sentence.
    // Tune with /api/parts/search before trusting it.
    threshold: parseFloat(process.env.PARTS_SIMILARITY_THRESHOLD || '0.60'),
    topK: parseInt(process.env.PARTS_TOP_K || '5', 10),
    // How far clear the best match must be from the runner-up. Two parts a
    // whisker apart is the wiper case - right size, wrong brand, sitting
    // next to each other - and a near-tie is shown rather than chosen.
    margin: parseFloat(process.env.PARTS_MATCH_MARGIN || '0.03'),
    // Within one model code ("66r"), how close in MEANING a part's name must
    // be when the words do not match ("disc plate" / "Clutch Plate"). The code
    // has already narrowed it to one car family.
    codeMeaningThreshold: parseFloat(process.env.PARTS_CODE_MEANING_THRESHOLD || '0.68'),
    // A part number from the WEB is taken to the portal only when the search
    // is at least this sure of it, 0-100 (founder, 6 Oct: "above 90").
    webMinConfidence: parseFloat(process.env.PART_WEB_MIN_CONFIDENCE || '90'),
    // Recalling a PHRASE a person already answered (core/parts/aliases), not a
    // catalogue row. Both sides are a customer's own words here — "swift ka
    // clutch plate chahiye" against "clutch plate for swift dzire" — and two
    // sentences about the same part score higher than a sentence against a
    // catalogue line, so this is held above the catalogue threshold. The brand
    // check still has the last word on anything it lets through.
    aliasThreshold: parseFloat(process.env.PARTS_ALIAS_THRESHOLD || '0.72'),
  },

  // ---------------------------------------------------------------- knowledge
  // The self-learning knowledge base: what a person has told us that is worth
  // telling the next customer who asks the same thing. Postgres + pgvector,
  // separate from data/state.json on purpose — see core/kb/db.js.
  //
  // With DATABASE_URL unset the whole feature is OFF and the bot behaves
  // exactly as it did before: it asks a person. Nothing degrades silently.
  // LLM CALLS, COUNTED AND PRICED (core/llmUsage, priced by LiteLLM in
  // scripts/llm/llm_cost.py). LLM_PRICES (JSON, USD per 1M tokens) prices a
  // model LiteLLM does not know yet; LLM_USD_TO_INR shows the cost in rupees.
  llmUsage: {
    // Fallback only: the day's rate is read from frankfurter.app (ECB) once a day (core/llmUsage.inrRate).
    usdToInr: Number(process.env.LLM_USD_TO_INR || 84),
    // The bot's own price table (USD per 1M tokens), used when the LiteLLM helper does not answer (9 Dec); LLM_PRICES
    // adds or overrides models. "cached" = prompt tokens served from Google's cache.
    prices: (() => {
      const base = { 'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cached: 0.03 }, 'gemini-embedding-001': { input: 0.15, output: 0 } };
      try {
        return { ...base, ...JSON.parse(process.env.LLM_PRICES || '{}') };
      } catch (_) {
        return base;
      }
    })(),
    // GOOGLE SEARCH IN A GROUNDED CALL (web search tool): billed per search query beyond a free monthly allowance.
    // Google's rates for this model were not confirmed (9 Dec) — set both in .env when the bill shows them.
    searchUsdPer1k: Number(process.env.LLM_SEARCH_USD_PER_1K || 14),
    searchFreePerMonth: Number(process.env.LLM_SEARCH_FREE_PER_MONTH || 5000),
  },

  kb: {
    databaseUrl: (process.env.DATABASE_URL || '').trim(),
    ssl: /^(1|true|yes)$/i.test(process.env.DATABASE_SSL || ''),
    poolMax: parseInt(process.env.DATABASE_POOL_MAX || '5', 10),
    connectTimeoutMs: parseInt(process.env.DATABASE_CONNECT_TIMEOUT_MS || '4000', 10),
    statementTimeoutMs: parseInt(process.env.DATABASE_STATEMENT_TIMEOUT_MS || '60000', 10),

    // Gemini's embedding endpoint, using the key the vision and voice paths
    // already use.
    //
    // text-embedding-004 was the default here and answers 404 on this key —
    // the same way gemini-2.5-flash was retired under the vision path. The
    // models this account can actually call are gemini-embedding-001 and
    // gemini-embedding-2; -001 is the one measured against real questions.
    // It returns 3072 floats by default and is asked for 768 via
    // outputDimensionality, which MUST match the vector(768) column in
    // migrations/001 — change one without the other and every search fails.
    embeddingModel: (process.env.EMBEDDING_MODEL || 'gemini-embedding-001').trim(),
    embeddingDim: parseInt(process.env.EMBEDDING_DIM || '768', 10),
    embeddingTimeoutMs: parseInt(process.env.EMBEDDING_TIMEOUT_MS || '10000', 10),

    // How close a stored question must be before it is even considered.
    //
    // 0.85 came from the specification and was WRONG for this model: measured
    // against the real endpoint, a stored return-policy entry scores 0.80
    // against "Can I return this part?" and 0.76 against "Ye part wapas ho
    // sakta hai?" — so nothing ever matched and nothing was ever recalled.
    // Unrelated questions sit at 0.46-0.53, so the gap is wide and real; the
    // threshold just has to be inside it. Measured 22 Sep on
    // gemini-embedding-001 at 768 dims. Re-measure with /api/kb/search if the
    // model or the dimension ever changes.
    similarityThreshold: parseFloat(process.env.KNOWLEDGE_SIMILARITY_THRESHOLD || '0.65'),
    topK: parseInt(process.env.KNOWLEDGE_TOP_K || '5', 10),
    // Below this the model's own "yes this answers it" is not trusted either.
    minConfidence: parseFloat(process.env.KNOWLEDGE_MIN_CONFIDENCE || '0.75'),
    // Two stored entries this close are the same question, and the second one
    // updates the first instead of becoming a duplicate.
    //
    // Measured on gemini-embedding-001, comparing whole entries (question +
    // answer + keywords, which is what duplicate detection compares):
    //   0.976  same question, answer corrected 7 days -> 15 days
    //   0.976  reworded question, same answer
    //   0.946  Hinglish question, same answer
    //   0.799  a different subject entirely
    // 0.93 left the Hinglish case clearing by 0.016 - one phrasing away from
    // silently creating a second copy. 0.90 sits between the two groups.
    duplicateThreshold: parseFloat(process.env.KNOWLEDGE_DUPLICATE_THRESHOLD || '0.90'),

    // Who may call the knowledge-management API. Unset = the endpoints refuse
    // every request rather than standing open.
    apiToken: (process.env.KNOWLEDGE_API_TOKEN || '').trim(),
  },

  // Voice notes -> text, for the HELPER to read. Audio needs a model that takes it,
  // so this is Google. Blank key = the whole feature is off and voice notes
  // reach a person exactly as they did before.
  //
  // Use a BILLED key: Google's pricing page says free-tier content is "used to
  // improve our products". These are real customers' voices. The bill is
  // nothing either way — audio counts at 32 tokens/second, so a 15-second note
  // is about 480 tokens.
  speech: {
    apiKey: (process.env.GEMINI_API_KEY || '').trim(),
    // gemini-2.5-flash was the default and Google RETIRED it: on 12 Sep the
    // API answered 404 "no longer available to new users", so every voice
    // note in the Kalra replay went to a person instead of being read.
    // gemini-3.5-flash transcribes the same file fine. (gemini-3.5-transcribe
    // exists and is cheaper, but returned an empty transcript for our opus.)
    model: GEMINI_MODEL,
    timeoutMs: parseInt(process.env.GEMINI_TIMEOUT_MS || '15000', 10),
    // Inline audio has to fit in the request. A WhatsApp voice note is opus at
    // roughly 1KB/second, so 8MB is minutes of speech — far past anything a
    // customer sends about an order.
    maxBytes: parseInt(process.env.GEMINI_MAX_AUDIO_BYTES || '8000000', 10),
  },
};

config.isLive = (botKey) => Boolean(config.bots[botKey] && config.bots[botKey].number);
config.SALES_BOTS = SALES_BOTS;
config.EXTRA_BOTS = EXTRA_BOTS;
// Bots actually booted this run.
config.BOTS = config.enableExtraBots ? [...SALES_BOTS, ...EXTRA_BOTS] : [...SALES_BOTS];

module.exports = config;
