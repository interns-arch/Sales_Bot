'use strict';
// THE BOT'S HTTP API, DOCUMENTED (founder, 14 Nov: "install swagger api and make documentation of bot api").
//
// One OpenAPI 3 document for every route the console server (CONSOLE_PORT) and the dashboard server (DASHBOARD_PORT)
// answer, served as Swagger UI at /api-docs and as JSON at /api-docs/openapi.json — both behind the console's sign-in,
// like the rest of the console (src/console/server.js mountGate). Written by hand from the routes in server.js,
// kbRoutes.js and historyRoutes.js: when a route is added or changed there, add or change it here too.

const S = (type, extra = {}) => ({ type, ...extra });
const str = (description, extra = {}) => S('string', { description, ...extra });
const num = (description, extra = {}) => S('number', { description, ...extra });
const int = (description, extra = {}) => S('integer', { description, ...extra });
const bool = (description) => S('boolean', { description });
const obj = (properties, required = [], description) => ({ type: 'object', ...(description ? { description } : {}), properties, ...(required.length ? { required } : {}) });
const arr = (items, description) => ({ type: 'array', items, ...(description ? { description } : {}) });
const anyObj = (description) => ({ type: 'object', additionalProperties: true, ...(description ? { description } : {}) });

const path = (name, description, schema = str(description)) => ({ name, in: 'path', required: true, description, schema });
const query = (name, description, schema = str(description)) => ({ name, in: 'query', required: false, description, schema });

const ERR = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
const AUTH = {
  console: [{ consoleCookie: [] }, { dashboardKey: [] }],
  super: [{ superAdminKey: [] }, { consoleCookie: [] }],
  notify: [{ notifyKey: [] }],
  portalStatus: [{ portalStatusKey: [] }],
  kb: [{ kbToken: [] }],
  none: [],
};

// One operation: summary, tag, who may call it, its inputs and its answer.
function op(summary, { tag, auth = 'console', params = [], body = null, bodyType = 'application/json', description, ok = anyObj(), okType = 'application/json', status = 200, errors = [400, 401, 500] } = {}) {
  const o = { tags: [tag], summary, security: AUTH[auth] };
  if (description) o.description = description;
  if (params.length) o.parameters = params;
  if (body) o.requestBody = { required: true, content: { [bodyType]: { schema: body } } };
  o.responses = { [status]: { description: 'OK', content: okType ? { [okType]: { schema: ok } } : undefined } };
  for (const e of errors) o.responses[e] = { ...ERR, description: { 400: 'Bad request — a required field is missing or wrong', 401: 'Not signed in / wrong key', 403: 'Super Admin only', 404: 'Not found', 409: 'Changed by someone else meanwhile', 429: 'Too many wrong keys — wait 15 minutes', 500: 'Server error', 502: 'The Dealer Portal did not answer', 503: 'Not configured on this server' }[e] || 'Error' };
  return o;
}

const doc = {
  openapi: '3.0.3',
  info: {
    title: 'Cartrends AutoFlow — Bot API',
    version: '1.0.0',
    description: [
      'The HTTP API of the Cartrends WhatsApp sales bot: the operations console (chats, takeover, simulator, data), the',
      'dashboard (records, POC numbers, sales agents, approvals), the customer-notify endpoint for other apps, the Meta',
      'WhatsApp webhook, and the knowledge base.',
      '',
      '**Two servers.** The console listens on `CONSOLE_PORT`; every route there except the open ones (login, webhook,',
      'notify, the dashboard page and its data) needs a sign-in: the `cf_console` cookie from `POST /login`, or the',
      '`x-dashboard-key` header. The dashboard-only server on `DASHBOARD_PORT` serves the dashboard routes and the notify',
      'endpoint; its routes check the key themselves.',
      '',
      '**Roles.** The admin password opens everything below; the Super Admin key (`SUPER_ADMIN_KEY`) also opens the',
      'routes marked *Super Admin*. Ten wrong keys from one address lock it out for 15 minutes.',
      '',
      '**Careful:** many POST routes act on the live WhatsApp line and the Dealer Portal — they send real messages,',
      'resend approvals or change the bot\'s data. Use **Try it out** only where that is intended.',
    ].join('\n'),
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: [
    { name: 'Sign-in', description: 'Session cookie for the console and dashboard' },
    { name: 'Dashboard', description: 'The records the dashboard shows, and its helpers' },
    { name: 'Chats', description: 'Every WhatsApp conversation, as the console shows it' },
    { name: 'Takeover', description: 'A person takes a chat from the bot, and hands it back' },
    { name: 'Approvals', description: 'Customer, discount and loss-billing approvals' },
    { name: 'POC numbers', description: "A customer's other order numbers" },
    { name: 'Sales agents', description: 'Who the bot treats as our sales staff' },
    { name: 'Notify (other apps)', description: 'Another app sends a customer a WhatsApp template through the bot' },
    { name: 'WhatsApp webhook', description: 'Meta Cloud API callbacks' },
    { name: 'Bot data', description: "The bot's own records: orders, enquiries, customers, logs" },
    { name: 'Testing', description: 'Simulator and mock portal — offline testing only' },
    { name: 'Knowledge base', description: 'Self-learning answers (Bearer token)' },
    { name: 'History', description: 'Imported WhatsApp history: examples and part mappings (Bearer token)' },
    { name: 'Actions', description: 'One-off jobs: broadcasts, reminders, group tests' },
  ],
  components: {
    securitySchemes: {
      consoleCookie: { type: 'apiKey', in: 'cookie', name: 'cf_console', description: 'Set by POST /login (12 hours).' },
      dashboardKey: { type: 'apiKey', in: 'header', name: 'x-dashboard-key', description: 'The admin password (DASHBOARD_KEY) or the Super Admin key.' },
      superAdminKey: { type: 'apiKey', in: 'header', name: 'x-dashboard-key', description: 'The Super Admin key (SUPER_ADMIN_KEY); or the cf_super cookie it leaves.' },
      notifyKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'NOTIFY_API_KEY — for other apps.' },
      portalStatusKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'PORTAL_STATUS_API_KEY — for the Dealer Portal.' },
      kbToken: { type: 'http', scheme: 'bearer', description: 'KNOWLEDGE_API_TOKEN. With no token set, these routes are closed.' },
    },
    schemas: {
      Error: obj({ error: str('What went wrong, in a line'), ok: bool('false when it failed') }),
      Takeover: obj({
        on: bool('true: a person has the chat, the bot is quiet'),
        by: str('who took it'),
        since: str('ISO time it was taken'),
        until: str('ISO time it goes back to the bot by itself; null = permanent'),
        version: int('pass back with the next change; a change made on an older view gets 409'),
        pending: arr(anyObj(), 'customer messages waiting while it is taken over'),
      }),
      ChatSummary: obj({
        key: str('the chat id to open it with'),
        phone: str('the number (digits), empty for a group'),
        name: str('the customer, staff member or group name'),
        role: str('customer, sales team, admin, customer group …'),
        at: str('time of the last message'),
        last: str('the last message, cut short'),
        lastDir: str('in | out'),
        count: int('messages in the chat'),
        group: bool('a WhatsApp group'),
      }),
      Message: obj({
        at: str('ISO time'),
        dir: str('in | out | note'),
        text: str('the words'),
        kind: str('text | photo | voice | file …'),
        mediaUrl: str('where to fetch the file, when kept'),
        sender: str('bot | admin, for ours; the sender in a group'),
      }),
    },
  },
  paths: {},
};

const add = (p, method, operation) => {
  doc.paths[p] = doc.paths[p] || {};
  doc.paths[p][method] = operation;
};

// ---------------------------------------------------------------- sign-in
add('/login', 'get', op('The sign-in page (HTML)', { tag: 'Sign-in', auth: 'none', params: [query('next', 'where to go after signing in')], okType: 'text/html', ok: str('HTML page'), errors: [] }));
add('/login', 'post', op('Sign in — sets the session cookie', {
  tag: 'Sign-in', auth: 'none', bodyType: 'application/x-www-form-urlencoded',
  body: obj({ key: str('the admin password or the Super Admin key'), next: str('where to go after signing in') }, ['key']),
  description: 'Answers with a 303 redirect to `next` and the `cf_console` cookie (and `cf_super` for the Super Admin key).',
  status: 303, okType: null, errors: [429],
}));
add('/logout', 'get', op('Sign out — clears the cookies', { tag: 'Sign-in', auth: 'none', status: 303, okType: null, errors: [] }));
add('/api/me', 'get', op('Who is signed in', { tag: 'Sign-in', ok: obj({ role: str('admin | super') }), errors: [401] }));

// ---------------------------------------------------------------- dashboard
add('/api/dashboard', 'get', op('Every record the dashboard shows', {
  tag: 'Dashboard', auth: 'none',
  params: [query('key', 'the dashboard key, if not sent as x-dashboard-key')],
  description: 'Customers, orders, discounts, payments, cash, credit notes, MRP reports, advance orders, expert questions, cheques, reports, enquiries and loss billing, each with its rows, plus a summary. Answered at once from the last build; `X-Data-Age` says how old it is (seconds). Needs the dashboard key (query, header or cookie).',
  ok: anyObj('{ at, summary, customers[], orders[], … , superAdmin }'), errors: [401, 500],
}));
add('/api/dashboard/shop-photo/{id}', 'get', op("A customer request's shop photo", { tag: 'Dashboard', params: [path('id', 'the request id, e.g. WA-MWDCU692')], okType: 'image/jpeg', ok: str('image', { format: 'binary' }), errors: [401, 404] }));
add('/api/dashboard/payment-photo/{name}', 'get', op("A payment's photo from the payment register", { tag: 'Dashboard', params: [path('name', 'the photo file name from the Payments tab, e.g. PAY-D8XK-1-2026-11-14T13-35-45-324Z.jpg'), query('download', 'any value: sent as a file to save', str('download'))], okType: 'image/jpeg', ok: str('image', { format: 'binary' }), errors: [400, 401, 404] }));
add('/api/dashboard/order-pdf/{portalOrder}', 'get', op("A placed order's SO PDF from the portal", { tag: 'Dashboard', params: [path('portalOrder', 'the portal order number, e.g. 3753')], okType: 'application/pdf', ok: str('PDF', { format: 'binary' }), errors: [401, 404, 502] }));
add('/api/metrics', 'get', op("How the bot did — reply times, AI turns, portal errors", { tag: 'Dashboard', params: [query('hours', 'look back this many hours (1–720, default 24)', int('hours'))], ok: anyObj('{ replies:{n,p50,p90}, agentTurns:{n,outcomes}, portal:{n,p90,errors}, crashes }'), errors: [401] }));
add('/api/api-stats', 'get', op('How many API calls — to the Dealer Portal and to the bot\'s own API', {
  tag: 'Dashboard',
  params: [query('hours', 'look back this many hours (1–720, default 24); over 48 the series is per day', int('hours'))],
  description: 'Counted by the hour and kept 30 days. For each kind: calls, failures (a failed call or a 4xx/5xx answer), average time, the series per hour or day, and the busiest endpoints.',
  ok: obj({
    hours: int('hours looked back'),
    by: str('hour | day'),
    slots: arr(str('hour (YYYY-MM-DDTHH, UTC) or day')),
    portal: obj({ calls: int('calls'), errors: int('failures'), avgMs: int('average ms'), series: arr(obj({ n: int('calls'), err: int('failures') })), endpoints: arr(obj({ method: str('GET | POST …'), path: str('endpoint'), calls: int('calls'), errors: int('failures'), avgMs: int('average ms') })) }),
    bot: anyObj('the same, for the bot\'s own API'),
  }),
  errors: [401],
}));
add('/api/llm-usage', 'get', op('AI model use and cost, summed', { tag: 'Dashboard', params: [query('days', 'look back this many days', int('days'))], errors: [401] }));
add('/api/llm-usage/calls', 'get', op('The latest AI calls', { tag: 'Dashboard', params: [query('limit', 'how many', int('limit'))], ok: obj({ calls: arr(anyObj()) }), errors: [401] }));
add('/api/llm-usage/prompts', 'get', op('Prompt sizes per feature', { tag: 'Dashboard', errors: [401] }));

// ---------------------------------------------------------------- POC numbers
add('/api/poc/search', 'get', op('Find a customer account by name, phone or GST', { tag: 'POC numbers', params: [query('q', 'what to search for')], ok: obj({ accounts: arr(anyObj()) }), errors: [401, 502] }));
add('/api/poc/list', 'get', op('Every account with secondary numbers', { tag: 'POC numbers', ok: obj({ accounts: arr(anyObj()) }), errors: [401] }));
add('/api/poc/account/{id}', 'get', op("An account's profile and its secondary numbers", { tag: 'POC numbers', params: [path('id', 'the portal account id', int('account id'))], errors: [401, 502] }));
add('/api/poc/account/{id}/numbers', 'post', op('Add a secondary number to an account', {
  tag: 'POC numbers', params: [path('id', 'the portal account id', int('account id'))],
  body: obj({ phone: str('a 10-digit mobile number'), label: str('who it is, e.g. "son", "shop 2"') }, ['phone']),
  description: 'Orders from this number are then taken for this customer.', errors: [400, 401, 502],
}));
add('/api/poc/account/{id}/numbers/{phone}', 'delete', op('Remove a secondary number', { tag: 'POC numbers', params: [path('id', 'the portal account id', int('account id')), path('phone', 'the number to remove')], errors: [401, 404, 502] }));

// ---------------------------------------------------------------- sales agents
add('/api/agents', 'get', op('The sales agents, with how many customers each has', { tag: 'Sales agents', ok: anyObj('{ agents[], counts, portalLogins }'), errors: [401] }));
add('/api/agents', 'post', op('Add or change a sales agent', {
  tag: 'Sales agents',
  body: obj({ phone: str('their WhatsApp number'), name: str('their name'), username: str('their Dealer Portal login'), password: str('their Dealer Portal password (kept on the server, never shown)'), userId: int('their portal user id') }, ['phone']),
  errors: [400, 401],
}));
add('/api/agents/{phone}', 'delete', op('Remove a sales agent', { tag: 'Sales agents', params: [path('phone', 'their number')], description: 'The bot treats the number as a customer from then on.', errors: [401, 404] }));
add('/api/agents/sync-portal', 'post', op("Take each sales agent's mobile from the Dealer Portal", { tag: 'Sales agents', ok: anyObj('{ checked, changed[], skipped[], agents[] }'), description: "Each agent with a portal login gets the mobile the portal's user record has; the old number stops being an agent. Runs only when called.", errors: [401, 500, 502] }));
add('/api/bulk-discount/parts', 'get', op('Parts on the Dealer Portal, for a bulk discount', { tag: 'Discounts', params: [query('q', 'part number or name', str('text'))], errors: [401, 403] }));
add('/api/bulk-discount/rules', 'get', op("A part's discount rules: the all-customer ones, and the customer ones", { tag: 'Discounts', params: [query('part', 'part number', str('text'))], ok: anyObj('{ all: [rule], customers: [rule] }'), errors: [401, 403] }));
add('/api/bulk-discount', 'get', op('All-customer rules made from the dashboard, with their status on the portal', { tag: 'Discounts', errors: [401, 403] }));
add('/api/bulk-discount', 'post', op("A part's discount for every customer (the portal's rule with no customer); the part's existing all-customer rule is changed instead of a second one", { tag: 'Discounts', body: anyObj('{ partNo, partName, value, minQty, maxQty, minAmount, maxAmount, validFrom: YYYY-MM-DD, validTo: YYYY-MM-DD, priority, ruleName, active, replaceRuleId }'), errors: [400, 401, 403], description: 'Super Admin only. The portal holds it for its Super Admin.' }));
add('/api/beats', 'get', op("A sales agent's beat route, each customer matched to its Dealer Portal account", { tag: 'Sales agents', params: [query('agent', "the agent's number", str('phone'))], ok: anyObj('{ agents[], time: "HH:MM", beat: { source, importedAt, fromDashboard, customers: [{ name, phones, day, address, accountId, portalName, mappedAgent, match, warn, otherAgent }] } }'), errors: [401, 403], description: 'Super Admin only.' }));
add('/api/beats/template', 'get', op('The empty beat route template (CSV)', { tag: 'Sales agents', okType: 'text/csv', ok: str('Customer Name,Phone Number,Agent Name,Days,Full Address'), errors: [401, 403] }));
add('/api/beats/parse', 'post', op('Read an uploaded beat file (CSV or Excel) and match each customer to the portal', { tag: 'Sales agents', body: anyObj('{ agent, filename, file: base64 }'), ok: anyObj('{ rows: [...] }'), errors: [400, 401, 403] }));
add('/api/beats/customers', 'get', op('Customers to add to a beat, from the portal list', { tag: 'Sales agents', params: [query('q', 'name, number or account id', str('text'))], errors: [401, 403] }));
add('/api/beats', 'put', op("Save an agent's beat route", { tag: 'Sales agents', body: anyObj('{ agent, source, rows: [{ name, phones, day, address, accountId }] }'), errors: [400, 401, 403] }));
add('/api/beats', 'delete', op("Remove an agent's dashboard beat (the built-in one, if any, is used)", { tag: 'Sales agents', params: [query('agent', "the agent's number", str('phone'))], errors: [401, 403] }));
add('/api/beats/time', 'put', op('When the beat route goes each morning', { tag: 'Sales agents', body: anyObj('{ time: "HH:MM" }'), errors: [400, 401, 403] }));
add('/api/agent-change', 'get', op("A customer's agent change requests sent to the Super Admin, with their status", { tag: 'Sales agents', ok: anyObj('{ requests: [{ id, accountId, customer, from, agent, login, reason, by, at, status: sent|waiting|approved|rejected|failed, decidedAt, note }], agents: [{ phone, name, login }] }'), errors: [401, 403], description: 'Super Admin only.' }));
add('/api/agent-change/customers', 'get', op('Customers to choose for an agent change', { tag: 'Sales agents', params: [query('q', 'name, number or account id', str('text'))], ok: anyObj('{ customers: [{ id, name, phone, city, agent }] }'), errors: [401, 403] }));
add('/api/agent-change', 'post', op("Ask the Super Admin to change a customer's agent (the portal's data change request)", { tag: 'Sales agents', body: anyObj('{ accountId, agentPhone, reason }'), errors: [400, 401, 403], description: 'Super Admin only. The reason is required.' }));
add('/api/report-recipients', 'get', op('Who gets each report on WhatsApp, and when', { tag: 'Approvals', ok: anyObj('{ reports: { daySales | weeklyDemand: { name, days, time, to: { phone: name }, fromServer } }, agents[] }'), errors: [401, 403], description: 'Super Admin only.' }));
add('/api/report-recipients', 'put', op('Save who gets each report and when', { tag: 'Approvals', body: anyObj('{ reports: { daySales | weeklyDemand: { to: { phone: name }, time: "HH:MM" } } }'), errors: [400, 401, 403], description: 'Super Admin only. A report with nobody is not sent.' }));
add('/api/stock-lists', 'get', op("Today's stock list: date, parts, the full file and each brand", { tag: 'Stock lists', ok: anyObj('{ date, builtAt, subject, rows, warehouse, source, full: { name } | null, brands: [{ brand, parts }] }'), description: 'Made from the warehouse stock mail (BIJWASAN WAREHOUSE / Local DB row). Deleted at 10:29 IST each day until the day\'s report is in: then date is null.', errors: [401] }));
add('/api/stock-lists/full', 'get', op("Download today's complete stock file (CSV)", { tag: 'Stock lists', errors: [401, 404] }));
add('/api/stock-lists/brand/{brand}', 'get', op("Download one brand's stock list (PDF, or Excel with ?format=xlsx)", { tag: 'Stock lists', params: [path('brand', 'the brand, e.g. MARUTI'), query('format', 'xlsx for Excel; else PDF')], errors: [401, 404] }));
add('/api/customer-groups/defaults', 'get', op("Who joins every new customer's group", { tag: 'Customer groups', ok: anyObj('{ defaults: { members: { phone: name }, addAgent, fromEnv }, agents[] }'), errors: [401] }));
add('/api/customer-groups/defaults', 'put', op("Set who joins every new customer's group", { tag: 'Customer groups', body: anyObj('{ members: { phone: name } | [{ phone, name }], addAgent: boolean }'), description: 'The customer and their contact numbers always join. A number that is never put in a group is left out.', errors: [400, 401] }));
add('/api/customer-groups', 'get', op('Groups the group number is in', { tag: 'Customer groups', params: [query('q', 'name, customer or id to search'), query('fresh', '1 to read again now')], ok: anyObj('{ total, groups: [{ id, name, members, botRank, customer }] }'), errors: [401, 502] }));
add('/api/customer-groups/{id}/members', 'get', op("A group's members", { tag: 'Customer groups', params: [path('id', 'the group id (digits)')], ok: anyObj('{ id, name, botAdmin, members: [{ phone, name, rank, self }] }'), errors: [401, 502] }));
add('/api/customer-groups/{id}/members', 'post', op('Add someone to a group', { tag: 'Customer groups', params: [path('id', 'the group id (digits)')], body: anyObj('{ phone }'), description: 'Only where the group number is an admin.', errors: [400, 401] }));
add('/api/customer-groups/{id}/customer', 'post', op('Link a group to a customer account', { tag: 'Customer groups', params: [path('id', 'the group id (digits)')], body: anyObj('{ accountId }'), description: 'From then on the group is that customer, as a group the bot made is.', errors: [400, 401] }));
add('/api/customer-groups/{id}/members/{phone}', 'delete', op('Remove someone from a group', { tag: 'Customer groups', params: [path('id', 'the group id (digits)'), path('phone', 'their number')], description: 'Only where the group number is an admin; the group number itself is never removed.', errors: [400, 401] }));
add('/api/approval-routes', 'get', op('Approval routing: every category and sub-category, its approvers and who is told', { tag: 'Approvals', ok: anyObj('{ categories: { key: { name, builtIn, wired, approvers, notify, subs } }, agents[] }'), errors: [401, 403, 500], description: 'Super Admin only.' }));
add('/api/approval-routes', 'put', op('Save the approval routing', { tag: 'Approvals', body: anyObj('{ reports?: { daySales | weeklyDemand: { to: { phone: name }, time: \"HH:MM\" } }, categories: { key: { name, approvers: { phone: name }, notify: { phone: name }, tez (customer_creation only): { phone: name }, subs: { key: { name, approvers, notify, agents[] } } } } }'), description: 'The whole tree. Built-in categories (customer_creation, discount, loss_billing, credit_control) and their built-in sub-categories cannot be removed, and each needs an approver. Super Admin only.', errors: [400, 401, 403] }));
add('/api/approval-routes', 'delete', op('Put the approval routing back to the server settings', { tag: 'Approvals', description: 'Super Admin only.', errors: [401, 403] }));
add('/api/agents/customers', 'get', op('Every customer and their agent from the portal mapping, filtered: mapped / not mapped, GST, phone; format=csv for a file', { tag: 'Sales agents', errors: [401] }));
add('/api/agents/customers/refresh', 'post', op('Read the portal agent mapping again now (about a minute)', { tag: 'Sales agents', errors: [401] }));
add('/api/agents/unassigned', 'get', op('Customers with no agent, and the best agents for each by location', { tag: 'Sales agents', errors: [401, 500] }));
add('/api/agents/assign', 'post', op('Map a customer to an agent on the portal', { tag: 'Sales agents', body: obj({ accountId: int('portal account id'), customer: str('customer name'), agentPhone: str("the agent's number") }, ['accountId', 'agentPhone']), errors: [400, 401] }));
add('/api/agents/customers', 'get', op("One agent's customers from the portal's agent mapping", { tag: 'Sales agents', params: [query('phone', "the agent's number", str('phone'))], ok: obj({ customers: arr(obj({ id: int('portal account id'), name: str('name'), phone: str('10 digits'), city: str('city') })), at: str('when the mapping was read'), loading: bool('true until the mapping is read once') }), errors: [401, 404] }));
add('/api/agents/leaderboard', 'get', op('How each agent uses the bot — features used, not used, not finished', { tag: 'Sales agents', params: [query('days', 'look back (1–90, default 30)', int('days'))], errors: [401, 500] }));

// ---------------------------------------------------------------- approvals
add('/api/approvals/customer/{id}', 'get', op("A customer request's details, before approval (Super Admin)", { tag: 'Approvals', auth: 'super', params: [path('id', 'WA-… request id')], errors: [401, 403, 404] }));
add('/api/approvals/edit-customer', 'post', op("Change a customer request's details and send the approval again (Super Admin)", {
  tag: 'Approvals', auth: 'super',
  body: obj({ id: str('WA-… request id'), changes: anyObj('field → new value'), to: str("approver's number (default: the usual approver)") }, ['id', 'changes']),
  description: 'Sends a WhatsApp approval message.', errors: [400, 401, 403],
}));
add('/api/approvals/resend-one', 'post', op('Send one approval again (Super Admin)', { tag: 'Approvals', auth: 'super', body: obj({ id: str("'WA-…' | 'DSC-…' | 'DSB-…' | 'CLD-…'"), to: str("approver's number (optional)") }, ['id']), description: 'Sends a WhatsApp message.', errors: [400, 401, 403] }));
add('/api/approvals/resend', 'post', op('Send every open approval again', { tag: 'Approvals', body: obj({ to: str("approver's number (default: the first discount approver)") }), description: 'Sends WhatsApp messages.', errors: [401, 500] }));
add('/api/approvals/create-approved', 'post', op('Mark a customer request approved and open the account', { tag: 'Approvals', body: obj({ requestId: str('WA-… request id'), by: str("approver's number"), answers: anyObj('form answers to amend first (optional)') }, ['requestId']), errors: [400, 401, 500] }));
add('/api/loss/resend', 'post', op('Send a loss-billing request again', { tag: 'Approvals', body: obj({ orderId: str('ORD-… id') }, ['orderId']), errors: [400, 401, 404, 500] }));
add('/api/escalations/resend', 'post', op("Send a customer's open part questions to the parts person again", { tag: 'Approvals', body: obj({ match: str('customer or asker to match, e.g. "Anil Auto Spare"') }, ['match']), errors: [400, 401, 500] }));
add('/api/escalations/correct', 'post', op('Put a wrong part answer right', { tag: 'Approvals', body: obj({ held: anyObj('item → right answer'), drop: arr(str('question id'), 'questions to drop'), relearn: arr(obj({ phrase: str('words'), partNo: str('part number') }), 'phrases to learn again') }), errors: [401, 500] }));

// ---------------------------------------------------------------- notify
add('/api/notify/customer', 'post', op("Send a customer the approved WhatsApp template (for other apps)", {
  tag: 'Notify (other apps)', auth: 'notify',
  body: obj({ phone: str('Indian mobile number, 10 digits, optionally with 91'), name: str("the customer's name — the template's {{1}} when no params"), params: arr(str('value'), "the template's {{1}}, {{2}} … in order (up to 10)") }, ['phone']),
  description: 'Sends CUSTOMER_NOTIFY_TEMPLATE on the Cloud API. The bot then treats the number as a customer chat: their reply is answered by the bot. Open on both servers; needs `x-api-key`.',
  ok: obj({ sent: bool('true when sent'), messageId: str('WhatsApp message id') }), errors: [400, 401, 429, 503],
}));

add('/api/portal/balance-settled', 'post', op("The Dealer Portal tells the bot a customer's balance is settled (cheque, QR / UPI, cash)", { tag: 'Dealer Portal', auth: 'none', body: anyObj('{ payment_id, account_id, amount, mode: cheque|qr|upi|cash|card|bank, reference?, bank?, balance_after? }  or { events: [ … ] }'), description: 'Header x-api-key (PORTAL_STATUS_API_KEY). The payment is told with "balance settled" (group, else customer and agent), and the orders held for the payment go on at once. Each payment_id once.', errors: [400, 401, 429, 503] }));
add('/api/portal/payment-status', 'post', op('The Dealer Portal tells the bot a payment finance approved (card, UPI, bank, cash, cheque)', { tag: 'Dealer Portal', auth: 'none', body: anyObj('{ payment_id, account_id, amount, mode: upi|card|bank|neft|rtgs|imps|cash|cheque, reference?, bank?, status: approved }  or { events: [ … ] }'), description: 'Header x-api-key (PORTAL_STATUS_API_KEY). The customer’s WhatsApp group hears it, else the customer and their agent; each payment_id once.', errors: [400, 401, 429, 503] }));
add('/api/portal/loss-approval', 'post', op('The Dealer Portal sends the bot a loss billing request raised on the portal, for Prateek Sir to decide on WhatsApp', { tag: 'Dealer Portal', auth: 'none', body: anyObj('{ request_number, customer_name, dealer_id?, customer_mobile?, order_reference?, branch?, reason?, remarks?, total_loss?, raised_by_login?, raised_by_mobile?, lines: [{ part_no, part_name?, qty, mrp, sale_price, gst_percent?, purchase_cost, margin_percent?, min_price?, loss? }] }  or { events: [ … ] }'), description: 'Header x-api-key (PORTAL_STATUS_API_KEY). Prateek Sir gets LOSS-n with Approve / Reject; his answer is pressed on the portal with the Super Admin login, and raised_by_mobile is told. Each request_number once; one the bot raised itself is skipped.', errors: [400, 401, 429, 503] }));
add('/api/portal/discount-approval', 'post', op('The Dealer Portal sends the bot a discount rule raised on the portal, for Prateek Sir to decide on WhatsApp', { tag: 'Dealer Portal', auth: 'none', body: anyObj('{ rule_id, discount_percent, customer_name?, dealer_id?, all_customers?, brand?, part_no?, old_percent?, valid_from?, valid_to?, reason?, raised_by_login?, raised_by_mobile? }  or { events: [ … ] }'), description: 'Header x-api-key (PORTAL_STATUS_API_KEY). Prateek Sir gets DISC-n with Approve / Reject; his answer is pressed on the portal with the Super Admin login, and raised_by_mobile is told. Each rule_id once; one the bot made itself is skipped.', errors: [400, 401, 429, 503] }));
add('/api/portal/order-status', 'post', op("The Dealer Portal tells the bot an order's status (SO punched, invoiced, dispatched, delivered, POD)", {
  tag: 'Dealer Portal → bot', auth: 'portalStatus',
  body: obj({
    order_id: int('the portal order number'),
    status: str('what happened', { enum: ['confirmed', 'invoiced', 'dispatched', 'delivered', 'pod_uploaded', 'cancelled', 'returned'] }),
    parent_order_id: int('the parent order, when this is a part of one'),
    buyer_id: int("the customer's ACCOUNT id (the one /users/customer/mobile gives as dealer_portal_customer_id) — needed for an order punched on the portal itself"),
    buyer_dealer_id: int('the buyer dealer id — used only when buyer_id is not sent'),
    customer_name: str('the customer'), invoice_no: str('the bill number'), odoo_so_name: str('the ERP SO'),
    transporter: str('who carries it'), vehicle_no: str('vehicle number'), pod_id: str('the signed bill id'),
    dispatched_at: str('India time, e.g. 2026-11-20T11:44:00'), delivered_at: str('India time'), pod_uploaded_at: str('India time'),
  }, ['order_id', 'status']),
  description: 'The bot answers at once and then sends what it sends today: the SO PDF (confirmed), the bill PDF, dispatched, delivered with the signed bill in the customer group, the customer and their agent — each once, so a repeated call sends nothing. Also takes { "events": [ … ] } (up to 100). An event older than 48 hours is only noted. Open on both servers; needs `x-api-key`.',
  ok: obj({ ok: bool('true'), results: arr(obj({ order_id: str('the order'), accepted: bool('taken'), order: str("'bot' (punched by the bot) or 'portal'"), why: str('why it was not taken') })) }), errors: [400, 401, 429, 503],
}));
add('/api/portal/new-customer', 'post', op('The Dealer Portal tells the bot about a customer just created on the portal', {
  tag: 'Dealer Portal → bot', auth: 'portalStatus',
  body: obj({
    buyer_id: int("the new customer's ACCOUNT id (dealer_portal_customer_id)"),
    name: str('business name'), mobile: str('10-digit mobile number'), gst_no: str('GSTIN, when there is one'),
    contact_person: str('who to talk to'), email: str('email'), address: str('address'), city: str('city'), state: str('state'), pincode: str('PIN code'),
    home_branch_dealer_id: int('home branch'), agent: str("the sales agent's portal login (achead2name)"), agent_mobile: str("the agent's mobile, when known"),
    group_name: str('the portal group, e.g. "Agent Ronak- 98xxxxxxxx"'), created_by: str('who created it'), created_at: str('India time'),
  }, ['buyer_id', 'name', 'mobile']),
  description: 'Or { "customers": [ … ] } with 1 to 50. The bot answers at once, then: knows the customer by their number right away, makes their WhatsApp group (a dealer with a sales agent, at most 15 groups a day, else queued for 9 am) and tells their sales agent (or the no-agent person). Nothing is sent to the customer. The same account sent again is answered already: true and nothing is done twice.',
  ok: obj({ ok: bool('true'), results: arr(obj({ buyer_id: int('the account'), accepted: bool('taken'), already: bool('sent before'), why: str('why it was not taken') })) }), errors: [400, 401, 429, 503],
}));

// ---------------------------------------------------------------- webhook
add('/webhook/wa', 'get', op('Meta webhook verification handshake', { tag: 'WhatsApp webhook', auth: 'none', params: [query('hub.mode', 'subscribe'), query('hub.verify_token', 'must match the configured verify token'), query('hub.challenge', 'echoed back')], okType: 'text/plain', ok: str('the challenge'), errors: [] }));
add('/webhook/wa', 'post', op('Meta webhook — incoming messages and statuses', { tag: 'WhatsApp webhook', auth: 'none', body: anyObj('Meta Cloud API webhook payload'), description: 'Checked against the `X-Hub-Signature-256` header when an app secret is set. Answers 200 at once.', okType: null, errors: [] }));

// ---------------------------------------------------------------- chats
add('/api/chats', 'get', op('Every chat, newest first', { tag: 'Chats', params: [query('limit', 'how many', int('limit'))], ok: obj({ chats: arr({ $ref: '#/components/schemas/ChatSummary' }) }), errors: [401] }));
add('/api/chats/{id}', 'get', op("One chat's messages, with its takeover state", { tag: 'Chats', params: [path('id', 'the chat key from /api/chats'), query('limit', 'messages, newest last', int('limit'))], ok: obj({ name: str('name'), role: str('role'), messages: arr({ $ref: '#/components/schemas/Message' }), takeover: { $ref: '#/components/schemas/Takeover' }, superAdmin: bool('the caller is Super Admin') }), errors: [401] }));
add('/api/chats/start', 'post', op('Write first to a number (a person writes, the bot stays quiet)', {
  tag: 'Chats', body: obj({ phone: str('Indian mobile number'), text: str('the message'), by: str('your name — shown on the chat and in the audit') }, ['phone', 'text', 'by']),
  description: 'Sends a real WhatsApp message. Within 24 hours of their last message it goes as text; otherwise inside the approved order_update template. The chat starts taken over.',
  ok: obj({ sent: bool('sent'), chatId: str('the chat key') }), errors: [400, 401, 503],
}));
add('/api/chats/{id}/send', 'post', op('Send a message in a taken-over chat', { tag: 'Chats', params: [path('id', 'the chat key')], body: obj({ text: str('the message'), by: str('your name') }, ['text', 'by']), description: 'Sends a real WhatsApp message; only while the chat is taken over.', errors: [400, 401, 409] }));
add('/api/chat-media/{id}', 'get', op('A file from a group chat (photo, PDF, voice)', { tag: 'Chats', params: [path('id', 'the group id')], okType: 'application/octet-stream', ok: str('file', { format: 'binary' }), errors: [401, 404] }));
add('/api/media/{name}', 'get', op('A kept chat file by its stored name', { tag: 'Chats', params: [path('name', 'the stored file name')], okType: 'application/octet-stream', ok: str('file', { format: 'binary' }), errors: [401, 404] }));
add('/api/behavior/{phone}', 'get', op('What a customer usually does — counted from their messages and orders', { tag: 'Chats', params: [path('phone', 'their number'), query('account', 'portal account id (optional)')], errors: [401] }));

// ---------------------------------------------------------------- takeover
add('/api/chats/{id}/takeover', 'post', op('Take a chat from the bot, or hand it back', {
  tag: 'Takeover', params: [path('id', 'the chat key')],
  body: obj({
    on: bool('true = AI off (a person replies); false = hand back to the bot'),
    by: str('your name — shown on the chat and in the audit'),
    duration: str("'24h' (back to the bot by itself after a day) or 'permanent' (until handed back). Required for a group; optional for a one-to-one chat (default permanent).", { enum: ['24h', 'permanent'] }),
    version: int('the takeover version you last saw'),
  }, ['on', 'by']),
  description: "A group's AI control is the Super Admin's (403 otherwise). Handing back lets the bot answer the customer's latest message once, if it still needs an answer.",
  ok: obj({ ok: bool('done'), state: { $ref: '#/components/schemas/Takeover' }, result: str('what happened on hand-back') }), errors: [400, 401, 403, 409, 500],
}));

// ---------------------------------------------------------------- bot data
add('/api/status', 'get', op('Which bots run, and how', { tag: 'Bot data', errors: [401] }));
add('/api/orders', 'get', op('The latest 50 orders the bot made', { tag: 'Bot data', ok: obj({ orders: arr(anyObj()) }), errors: [401] }));
add('/api/inquiries', 'get', op('The latest 100 part enquiries', { tag: 'Bot data', ok: obj({ inquiries: arr(anyObj()) }), errors: [401] }));
add('/api/loss', 'get', op('Lost sales — parts asked for and not in stock', { tag: 'Bot data', params: [query('days', 'look back (default 7)', int('days'))], errors: [401] }));
add('/api/customers', 'get', op("The bot's own customer list", { tag: 'Bot data', ok: obj({ customers: arr(anyObj()) }), errors: [401] }));
add('/api/customers', 'post', op('Add or rename a customer in that list', { tag: 'Bot data', body: obj({ phone: str('their number'), name: str('their name') }, ['phone']), errors: [400, 401] }));
add('/api/credit-notes', 'get', op('The latest 50 credit notes', { tag: 'Bot data', ok: obj({ creditNotes: arr(anyObj()) }), errors: [401] }));
add('/api/credit-notes', 'post', op('Share a credit note with a customer', { tag: 'Bot data', body: obj({ customerPhone: str('their number'), cnNumber: str('the CN number'), amount: num('amount (Rs)'), reason: str('why') }, ['customerPhone', 'amount']), description: 'Sends a real WhatsApp message to the customer.', errors: [400, 401, 500] }));
add('/api/knowledge', 'get', op("The bot's learned phrases → part numbers", { tag: 'Bot data', errors: [401] }));
add('/api/knowledge', 'post', op('Teach a phrase → part number', { tag: 'Bot data', body: obj({ phrase: str('what customers write'), partNo: str('the part number it means') }, ['phrase', 'partNo']), errors: [400, 401] }));
add('/api/cross-sell', 'get', op('The cross-sell map (part → parts to offer with it)', { tag: 'Bot data', errors: [401] }));
add('/api/cross-sell', 'post', op('Replace the cross-sell map', { tag: 'Bot data', body: obj({ crossSell: anyObj('part number → [part numbers]') }, ['crossSell']), errors: [400, 401] }));
add('/api/groups', 'get', op('WhatsApp groups the bot made (Cloud API)', { tag: 'Bot data', errors: [401] }));
add('/api/groups', 'post', op('Make a WhatsApp group', { tag: 'Bot data', body: obj({ subject: str('group name'), customer: str('customer it is for'), participants: arr(str('number'), 'numbers to add (or a comma-separated string)') }, ['subject']), description: 'Creates a real WhatsApp group.', errors: [400, 401, 500] }));
add('/api/logs', 'get', op('The latest 120 activity log lines', { tag: 'Bot data', ok: obj({ logs: arr(obj({ ts: str('time'), tag: str('area'), msg: str('what happened') })) }), errors: [401] }));
add('/api/vendors', 'get', op('Vendors and their stock (purchase bot)', { tag: 'Bot data', errors: [401] }));
add('/api/vendors', 'post', op('Add or change a vendor (purchase bot)', { tag: 'Bot data', body: obj({ name: str('vendor name'), phone: str('their number'), aliases: arr(str('other name')) }, ['name', 'phone']), errors: [400, 401] }));
add('/api/pos', 'get', op('The latest 50 purchase orders (purchase bot)', { tag: 'Bot data', errors: [401] }));
add('/api/picklists', 'get', op('The latest 50 pick lists (warehouse bot)', { tag: 'Bot data', errors: [401] }));

// ---------------------------------------------------------------- testing
add('/api/sim/{bot}/message', 'post', op('Send the simulator a message as a customer', {
  tag: 'Testing', params: [path('bot', 'customer | purchase | warehouse | finance | helpdesk')],
  body: obj({ from: str('the sender number'), body: str('the message'), isGroup: bool('as a group message'), chatName: str('group name'), hasMedia: bool('a file is attached'), mediaBase64: str('the image, base64'), mediaMime: str('its type') }, ['from']),
  description: 'Only when that bot runs on the simulator; a LIVE bot answers 400.', errors: [400, 401, 404],
}));
add('/api/sim/{bot}/outbox', 'get', op("What the simulator's bot said", { tag: 'Testing', params: [path('bot', 'customer | purchase | …')], ok: obj({ outbox: arr(anyObj()) }), errors: [401, 404] }));
add('/api/portal', 'get', op('Dealer Portal connection', { tag: 'Testing', ok: obj({ enabled: bool('connected'), mock: bool('the mock portal'), baseUrl: str('where') }), errors: [401] }));
add('/api/portal/mock-stock', 'post', op('Seed what the MOCK portal answers', { tag: 'Testing', body: obj({ rows: arr(obj({ part_no: str('part number'), name: str('name'), quantity: int('stock'), price: num('price'), mrp: num('MRP'), vendor: str('branch') })) }, ['rows']), errors: [400, 401] }));
add('/api/portal/analyze', 'post', op('Stock and price for lines, as the bot reads them', { tag: 'Testing', body: obj({ lines: arr(obj({ item: str('part number or words'), qty: int('quantity') })) }, ['lines']), ok: obj({ resolved: arr(anyObj()) }), errors: [401] }));

// ---------------------------------------------------------------- actions
add('/api/actions/broadcast-offer', 'post', op('Send an offer to every customer', { tag: 'Actions', body: obj({ text: str('the offer') }, ['text']), description: 'Sends real WhatsApp messages to every customer.', ok: obj({ ok: bool('done'), sentTo: int('how many') }), errors: [400, 401, 500] }));
add('/api/actions/{name}', 'post', op('Run a back-office job now', { tag: 'Actions', params: [path('name', 'broadcast | ivr-followup | invoice-chase | payment-reminders', str('job', { enum: ['broadcast', 'ivr-followup', 'invoice-chase', 'payment-reminders'] }))], description: 'Only when the extra bots run (ENABLE_EXTRA_BOTS). Sends real messages.', errors: [401, 404, 500] }));
add('/api/group/test', 'post', op('Post a test message to the sales group', { tag: 'Actions', body: obj({ text: str('the message (default: a test line)') }), errors: [401] }));
add('/api/beat/send', 'post', op("Send the agents today's beat (visit list)", { tag: 'Actions', params: [query('phones', 'comma-separated agent numbers (default: all)')], description: 'Sends real WhatsApp messages.', errors: [401, 500] }));

// ---------------------------------------------------------------- knowledge base (Bearer)
const kbq = [query('status', 'pending | approved | rejected | archived'), query('limit', 'up to 200', int('limit')), query('offset', 'skip', int('offset'))];
add('/api/kb/health', 'get', op('Is the knowledge base up', { tag: 'Knowledge base', auth: 'kb', errors: [401, 503] }));
add('/api/kb/search', 'post', op('What the knowledge base would answer (sends nothing)', { tag: 'Knowledge base', auth: 'kb', body: obj({ question: str('the question'), customerId: str('customer (optional)'), agentId: str('agent (optional)') }, ['question']), errors: [400, 401, 503] }));
add('/api/kb', 'get', op('Knowledge entries', { tag: 'Knowledge base', auth: 'kb', params: kbq, errors: [401, 503] }));
add('/api/kb', 'post', op('Add a knowledge entry', { tag: 'Knowledge base', auth: 'kb', status: 201, body: obj({ question: str('question'), answer: str('answer'), category: str('category'), subcategory: str('subcategory'), keywords: arr(str('keyword')), scope: str('global | customer | agent'), customerId: str('for one customer'), agentId: str('for one agent') }, ['question', 'answer']), errors: [400, 401, 503] }));
add('/api/kb/analytics', 'get', op('How the knowledge base is used', { tag: 'Knowledge base', auth: 'kb', errors: [401, 503] }));
add('/api/kb/{id}', 'get', op('One knowledge entry', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'entry id')], errors: [401, 404] }));
add('/api/kb/{id}', 'put', op('Change a knowledge entry', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'entry id')], body: anyObj('fields to change'), errors: [401, 404] }));
add('/api/kb/{id}', 'delete', op('Delete a knowledge entry', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'entry id')], errors: [401, 404] }));
for (const verb of ['approve', 'reject']) add(`/api/kb/{id}/${verb}`, 'post', op(`${verb[0].toUpperCase() + verb.slice(1)} a knowledge entry`, { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'entry id')], body: obj({ by: str('who') }), errors: [401, 404] }));
add('/api/kb/{id}/archive', 'post', op('Archive a knowledge entry', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'entry id')], errors: [401, 404] }));
add('/api/escalations', 'get', op("Questions the bot could not answer", { tag: 'Knowledge base', auth: 'kb', params: kbq.slice(0, 2), errors: [401, 503] }));
add('/api/escalations/{id}', 'get', op('One such question', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'question id')], errors: [401, 404] }));
add('/api/escalations/{id}/answer', 'post', op('Answer it — and teach the knowledge base', { tag: 'Knowledge base', auth: 'kb', params: [path('id', 'question id')], body: obj({ answer: str('the answer'), by: str('who'), approve: bool('approve the new entry at once') }, ['answer']), errors: [400, 401, 404] }));
add('/api/parts/aliases', 'get', op('Learned part aliases', { tag: 'Knowledge base', auth: 'kb', params: [query('limit', 'up to 500', int('limit'))], errors: [401, 503] }));
add('/api/parts/aliases/search', 'post', op('Which part an alias recalls', { tag: 'Knowledge base', auth: 'kb', body: obj({ phrase: str('the words'), threshold: num('match threshold') }, ['phrase']), errors: [400, 401] }));
add('/api/parts/aliases', 'delete', op('Forget an alias', { tag: 'Knowledge base', auth: 'kb', params: [query('phrase', 'the alias (or in the body)')], errors: [400, 401] }));

// ---------------------------------------------------------------- history (Bearer)
add('/api/history/imports', 'get', op('Imported WhatsApp histories', { tag: 'History', auth: 'kb', errors: [401, 503] }));
add('/api/history/examples', 'get', op('Examples from the history', { tag: 'History', auth: 'kb', params: [query('status', 'pending | approved | rejected | archived'), query('intent', 'intent'), ...kbq.slice(1)], errors: [401, 503] }));
add('/api/history/intents', 'get', op('How many examples per intent', { tag: 'History', auth: 'kb', errors: [401, 503] }));
add('/api/history/mappings', 'get', op('Part mappings found in the history', { tag: 'History', auth: 'kb', params: [query('status', 'status'), query('applied', 'true | false'), ...kbq.slice(1)], errors: [401, 503] }));
add('/api/history/similar', 'post', op('Past conversations like this question', { tag: 'History', auth: 'kb', body: obj({ question: str('the question'), customerId: str('customer'), agentId: str('agent') }, ['question']), errors: [400, 401] }));
for (const kind of ['examples', 'mappings'])
  for (const verb of ['approve', 'reject', 'archive'])
    add(`/api/history/${kind}/{id}/${verb}`, 'post', op(`${verb[0].toUpperCase() + verb.slice(1)} a history ${kind.slice(0, -1)}`, { tag: 'History', auth: 'kb', params: [path('id', 'id')], errors: [401, 404] }));
add('/api/history/mappings/apply', 'post', op('Write every approved mapping into the bot', { tag: 'History', auth: 'kb', errors: [401, 503] }));

module.exports = doc;
