# Dealer ordering service

The old process is unchanged when `DEALER_BOT_ENABLED` is absent or false.
Run this as one separate instance per dealer, with a dedicated WhatsApp
business number, a dedicated PostgreSQL database, a separate Portal key and
a separate console password. Do not share the legacy bot's data or relay.

## Provision and deploy

1. A Dealer Portal Super Admin calls
   `PUT /api/v1/dealer-bot/bindings/{dealer_id}` with their normal auth:
   `{"account_id":123,"user_id":456,"whatsapp_number":"919000000001","approver_phone":"919000000002"}`.
   Replace the examples with the dealer's active Portal account, the dealer's
   active Portal order user, its new business number, and the person's
   separate WhatsApp number. The response contains `dealer_bot_key` once.
   PUT again rotates the key; DELETE disables it. Do not use a Super Admin
   password or bearer token in the bot.
2. Configure `.env.dealer` from `.env.dealer.example`. Use the scoped key and
   the Meta Cloud phone number ID, access token, app secret and Graph API version
   from the WhatsApp setup. Optional Cloudflare headers are for the service's
   API ingress. Do not commit this file. The dedicated PostgreSQL user must
   be able to create its `dealer_bot` schema on first boot.
3. Run `docker compose --env-file .env.dealer -p dealer-example -f docker-compose.dealer.yml up -d --build`.
   Use a distinct project, host port and public hostname for each dealer.
   Outside Docker use `node --env-file=.env.dealer src/index.js` with Node 20+.
4. Route HTTPS to the loopback listener. Meta subscribes to `/webhook`
   with the configured verify token. Keep the console behind access control
   as well as Basic auth. Make `/orders/csv/*` accessible to recipients
   without console credentials; the expiring URL is the bearer credential.
   Disable request-path logging for these links at the public proxy.
5. Configure an approved WhatsApp utility template with one body parameter
   for dealer notifications outside the messaging window. The body may
   include a protected CSV link. Without a template such notifications can
   fail; they are shown in the console. No CSV MIME pretending to be Excel.
6. Sign into the dealer screen, enter the bound business number, then upload
   the first full stock CSV with header `part_no,available_qty`. Stock is free
   stock at upload time after all earlier local commitments. The bot deducts
   subsequent approvals from the snapshot. A new upload replaces it entirely.

## Verify the pilot

Send a direct message: first line `ORDER Buyer Name`, followed by
`PART123,10` on its own line, then `CONFIRM`. View the split in the dealer
console or receive it on the designated approver number. The approver can
reply `APPROVE <order-id>` for short lists, or approve exact per-line stock
in the console. Review again if stock changed; no approval works with stale
stock. The customer does not need a Portal account.

After approval the dealer receives a protected CSV link for the entire order.
Only the short quantity goes to Portal against the dealer account. Check the
same order reference when reconciling timeouts; do not create a new reference
for a Portal submission in processing or review. Full-network shortages use
the Portal's advance-order and PO-GRP flow. Existing reusable procurement
may be assigned instead of duplicating a PO-GRP.

V1 accepts text orders with exact part numbers and stock upload via the console.
If the dealer cannot receive a WhatsApp message, use the verified console
record and download. The CSV is available there even after the 24-hour link expires.

Tests: `node --test scripts/dealer-mode.test.js` and `npm run test:order-privacy`.
For the integration test set `DEALER_BOT_TEST_DATABASE_URL` to a disposable
`dealer_bot_test_*` database, then run
`node --test scripts/dealer-mode.integration.test.js`. No live Portal writes
or WhatsApp sends are used by that test.
