# WhatsApp Groups API — eligibility issue report

**Neither bot number can use the WhatsApp Cloud API Groups API.** `POST /{phone-number-id}/groups` returns `(#131215) This phone number is not eligible to access Groups APIs` on both. Meta's live status for each number (read 24 Oct 2026) shows why:

- **+91 92890 15775 (live bot number):** `is_official_business_account: false`, display name `DECLINED`.
- **+91 92170 30421 (new number):** `is_official_business_account: false`, no display name (`NON_EXISTS`), and `is_on_biz_app: true` — it is also in the WhatsApp Business app (coexistence).

Meta's Groups API needs an **Official Business Account** on a number used **only** on the Cloud API. Each number fails at least one of these, so 131215 is expected. The bot's group code is built and live; nothing on our side blocks it.

> Correction to earlier notes: on 17 and 23 Oct the new number was reported as having the blue tick (read from WhatsApp Manager). Meta's API says `false` today, from both WABAs that list it.

Audience: senior developer. Every curl command — the ones we ran and the ones still to run — is in section 5. No token or secret is in this report; `TOKEN` is the system-user access token.

---

## 1. Setup

| Item | Value |
|---|---|
| Graph API | `https://graph.facebook.com` — bot code uses `v23.0`, the checks here `v21.0` (same answers) |
| Meta business | `641162569023166` (verified) |
| App | "cartrendsWorkflow bot" `1364975131891046` — the token's app; subscribed to all WABAs below |
| Token | system user `cartrends_autoflow_B2b`, never expires, `whatsapp_business_management` + `whatsapp_business_messaging` |
| Inbound path | Meta → Render relay `https://autoflow-main.onrender.com/webhook/wa` (checks `X-Hub-Signature-256` with `APP_SECRET`) → bot on EC2 pulls `GET /pull?lease=1`, acks `POST /ack` (`src/wa/relayPoller.js`) |
| Server settings | `WA_PHONE_NUMBER_ID`, `WA_WABA_ID`, `WA_CLOUD_TOKEN`, `WA_APP_SECRET`, `CUSTOMER_BOT_NUMBER` in `~/cartrends-autoflow/.env` on EC2 |
| New-number settings saved | `~/cartrends-autoflow/.env.bak-20261020-newnumber-try2` (switch = swap these, restart) |
| Group code | `src/wa/cloudTransport.js` (`createGroup`, `listGroups`, `sendToGroup`, group-id parsing of inbound webhooks), `src/core/groups.js` (registry), admin command `GROUP <name> \| <numbers>`, console `POST /api/groups` |

## 2. The two numbers — live status, 24 Oct 2026

| Field (Graph API) | **+91 92890 15775** | **+91 92170 30421** |
|---|---|---|
| Phone number ID | `1328878983638516` | `1182198118313472` (`1208856082319018` = stuck duplicate registration, never use) |
| WABA | `1332473012292578` "CartrendsSales" | listed under both `887224737072636` "Cartrends" and `2084149342195401` (name "unknown"); `.env` uses `2084149342195401` |
| Bot runs on it | **Yes** (live) | No — switches on 17 and 20 Oct rolled back: no inbound webhook arrived |
| `status` / `quality_rating` | CONNECTED / GREEN | CONNECTED / GREEN |
| `verified_name` / `name_status` | CartrendsSales / **DECLINED** | Cartrends / **NON_EXISTS** |
| **`is_official_business_account`** | **false** | **false** |
| **`is_on_biz_app`** | false | **true** |
| `platform_type` / `account_mode` | CLOUD_API / LIVE | CLOUD_API / LIVE |
| `messaging_limit_tier` | (not returned) | TIER_250 |
| `code_verification_status` | EXPIRED | NOT_VERIFIED |
| `health_status.can_send_message` | LIMITED — "display name has not been approved yet" | LIMITED — same |
| WABA review / business verification | APPROVED / verified | APPROVED / verified (both WABAs) |
| Apps subscribed to the WABA | cartrendsWorkflow bot | `2084149342195401`: cartrendsWorkflow bot · `887224737072636`: cartrendsWorkflow bot **+ "Business Agent" `1143680903703001`** (WhatsApp's own app; goes with coexistence) |
| `GET /{id}/groups` | `{"data":[]}` | `131000 Something went wrong` |
| `POST /{id}/groups` | **131215 not eligible** (20 + 23 Oct) | **131215 not eligible** (23 Oct) |

## 3. Meta's eligibility rules vs. each number

From Meta's Groups API "Get started" guide (read 13, 17, 23 Oct). All must hold:

| # | Rule | 92890 15775 | 92170 30421 |
|---|---|---|---|
| 1 | **Official Business Account** | ❌ false | ❌ false (API) |
| 2 | **Number on Cloud API only, not the WhatsApp Business app** | ✅ | ❌ `is_on_biz_app: true` |
| 3 | Webhook server set up for Cloud API | ✅ relay | ✅ relay (WABA override set 19 Oct) |
| 4 | App subscribed to the number's WABA | ✅ | ✅ |
| 5 | App has `whatsapp_business_messaging` | ✅ | ✅ |
| 6 | App subscribed to webhook fields `group_lifecycle_update`, `group_participants_update`, `group_settings_update`, `group_status_update` | ❌ not set | ❌ not set |

Rule 6 is ours and would not by itself cause 131215 on create (it only affects receiving group events). **Rules 1 and 2 are the blockers.** OBA requires an approved display name in practice, and neither number has one.

Other points from the guide: groups are invite-only (`GET /{group-id}/invite_link`, people join by the link); a business number **cannot be added to a group created on a phone**; sending uses `/messages` with `recipient_type: "group"`.

## 4. Root cause

1. **No OBA on either number.** 92890 15775: name `DECLINED`, OBA never granted (`oba_status NOT_STARTED` on 6 Oct). 92170 30421: no display name submitted/approved, API says OBA false.
2. **92170 30421 is in coexistence** (`is_on_biz_app: true`, WhatsApp "Business Agent" app subscribed on WABA `887224737072636`). This blocks the Groups API, and in our two switches **no inbound message reached the webhook** (sending worked). Coexistence normally needs `messages` plus `smb_message_echoes` / `history` subscriptions on the app; we did not test that, since groups need the number off the app anyway.
3. **Business verification is not the issue** — done 12 Oct; all WABAs `verified`.

---

## 5. Curl commands

Every call, ready to copy. Set these first (bash):

```bash
TOKEN="<system-user access token>"          # never paste it in chat or a file
G="https://graph.facebook.com/v21.0"
OLD=1328878983638516                        # +91 92890 15775
NEW=1182198118313472                        # +91 92170 30421
WABA_OLD=1332473012292578
WABA_NEW=2084149342195401                   # also listed under 887224737072636
APP_ID=1364975131891046
```

**A. Calls we ran (results in 5.1–5.5)**

| # | Purpose | Command |
|---|---|---|
| A1 | Number status (OBA, coexistence, name, health) | `curl -s "$G/$NEW?fields=display_phone_number,verified_name,name_status,status,quality_rating,messaging_limit_tier,is_official_business_account,platform_type,code_verification_status,is_on_biz_app,account_mode,health_status" -H "Authorization: Bearer $TOKEN"` |
| A2 | Same for the old number | `curl -s "$G/$OLD?fields=verified_name,name_status,status,quality_rating,is_official_business_account,is_on_biz_app,platform_type,health_status" -H "Authorization: Bearer $TOKEN"` |
| A3 | WABA details | `curl -s "$G/887224737072636?fields=id,name,account_review_status,business_verification_status,ownership_type" -H "Authorization: Bearer $TOKEN"` |
| A4 | Numbers in a WABA | `curl -s "$G/887224737072636/phone_numbers?fields=id,display_phone_number,verified_name,is_official_business_account,is_on_biz_app,status" -H "Authorization: Bearer $TOKEN"` |
| A5 | Apps subscribed to a WABA | `curl -s "$G/$WABA_NEW/subscribed_apps" -H "Authorization: Bearer $TOKEN"` |
| A6 | List groups | `curl -s "$G/$OLD/groups?limit=5" -H "Authorization: Bearer $TOKEN"` |
| A7 | **Create group (returns 131215)** | `curl -s -X POST "$G/$NEW/groups" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"messaging_product":"whatsapp","subject":"Cartrends - Internal Group","join_approval_mode":"auto_approve"}'` |
| A8 | Token check | `curl -s "$G/debug_token?input_token=$TOKEN" -H "Authorization: Bearer $TOKEN"` |

**B. Calls still to run, in order (after the number is off the WhatsApp Business app)**

B1 — ask for a verification code by SMS (only if registration asks for it):
```bash
curl -s -X POST "$G/$NEW/request_code" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"code_method":"SMS","language":"en_US"}'
```
B2 — enter the code that arrives on the SIM:
```bash
curl -s -X POST "$G/$NEW/verify_code" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"code":"<6-digit code>"}'
```
B3 — register the number on the Cloud API only (same as `scripts/register_cloud_number.js`):
```bash
curl -s -X POST "$G/$NEW/register" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"messaging_product":"whatsapp","pin":"<6-digit PIN>"}'
```
B4 — confirm it left the app (`is_on_biz_app` must be `false`; `is_official_business_account` should be `true` once Meta grants OBA):
```bash
curl -s "$G/$NEW?fields=is_on_biz_app,is_official_business_account,name_status,status,platform_type" -H "Authorization: Bearer $TOKEN"
```
B5 — make sure our app receives this WABA's webhooks:
```bash
curl -s -X POST "$G/$WABA_NEW/subscribed_apps" -H "Authorization: Bearer $TOKEN"
```
B6 — subscribe the app to messages + the 4 group webhook fields (needs the app token `APP_ID|APP_SECRET`; or tick them in App Dashboard → WhatsApp → Configuration):
```bash
curl -s -X POST "$G/$APP_ID/subscriptions" \
  -d "object=whatsapp_business_account" \
  -d "callback_url=https://autoflow-main.onrender.com/webhook/wa" \
  -d "verify_token=<VERIFY_TOKEN>" \
  -d "fields=messages,group_lifecycle_update,group_participants_update,group_settings_update,group_status_update" \
  -d "access_token=$APP_ID|<APP_SECRET>"
```
B7 — after switching the bot to the new number, send a test message (then reply "hi" from that phone and check the bot receives it):
```bash
curl -s -X POST "$G/$NEW/messages" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"messaging_product":"whatsapp","to":"91XXXXXXXXXX","type":"text","text":{"body":"Test from the bot"}}'
```
B8 — create the group (should now return a group id instead of 131215):
```bash
curl -s -X POST "$G/$NEW/groups" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"messaging_product":"whatsapp","subject":"Cartrends - Internal Group","description":"Cartrends internal","join_approval_mode":"auto_approve"}'
```
B9 — get the group's invite link (send it to 7355374975, 9122781913, 6388059016):
```bash
curl -s "$G/<GROUP_ID>/invite_link" -H "Authorization: Bearer $TOKEN"
```
B10 — send a message into the group:
```bash
curl -s -X POST "$G/$NEW/messages" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"messaging_product":"whatsapp","recipient_type":"group","to":"<GROUP_ID>","type":"text","text":{"body":"Hello group"}}'
```
B11 — check the groups the number has:
```bash
curl -s "$G/$NEW/groups" -H "Authorization: Bearer $TOKEN"
```

Not possible by curl: approving the display name and requesting Official Business Account — both are done in WhatsApp Manager.

**C. Meta's replies to the calls in A**

### 5.1 Number status (read) — run 24 Oct
```bash
curl -s "https://graph.facebook.com/v21.0/1182198118313472?fields=display_phone_number,verified_name,name_status,status,quality_rating,messaging_limit_tier,is_official_business_account,platform_type,code_verification_status,is_on_biz_app,account_mode,health_status" \
  -H "Authorization: Bearer TOKEN"
```
```json
{ "display_phone_number": "+91 92170 30421", "verified_name": "Cartrends", "name_status": "NON_EXISTS",
  "status": "CONNECTED", "quality_rating": "GREEN", "messaging_limit_tier": "TIER_250",
  "is_official_business_account": false, "platform_type": "CLOUD_API",
  "code_verification_status": "NOT_VERIFIED", "is_on_biz_app": true, "account_mode": "LIVE",
  "health_status": { "can_send_message": "LIMITED", "entities": [ { "entity_type": "PHONE_NUMBER",
    "additional_info": ["Your display name has not been approved yet. Your message limit will increase after the display name is approved."] },
    { "entity_type": "WABA", "id": "887224737072636", "can_send_message": "AVAILABLE" } ] },
  "id": "1182198118313472" }
```
Same call for `1328878983638516`: `"verified_name":"CartrendsSales","name_status":"DECLINED","is_official_business_account":false,"is_on_biz_app":false,"code_verification_status":"EXPIRED"`, health LIMITED (display name). (Both also report SIP calling errors 138024/138025 — unrelated.)

### 5.2 WABA and its numbers (read) — run 24 Oct
```bash
curl -s "https://graph.facebook.com/v21.0/887224737072636?fields=id,name,account_review_status,business_verification_status,ownership_type" -H "Authorization: Bearer TOKEN"
curl -s "https://graph.facebook.com/v21.0/887224737072636/phone_numbers?fields=id,display_phone_number,verified_name,is_official_business_account,is_on_biz_app,status" -H "Authorization: Bearer TOKEN"
curl -s "https://graph.facebook.com/v21.0/887224737072636/subscribed_apps" -H "Authorization: Bearer TOKEN"
```
`887224737072636`: name "Cartrends", APPROVED, verified, SELF; lists `1182198118313472` (OBA false, `is_on_biz_app` true); apps: cartrendsWorkflow bot + **Business Agent `1143680903703001`**.
`2084149342195401`: name "unknown", APPROVED, verified; lists the same number; app: cartrendsWorkflow bot.

### 5.3 List groups (read)
```bash
curl -s "https://graph.facebook.com/v21.0/1328878983638516/groups?limit=5" -H "Authorization: Bearer TOKEN"
```
`{"data":[]}` on 92890 15775 — listing works on a non-eligible number, so it proves nothing. On 92170 30421 (24 Oct): `{"error":{"message":"(#131000) Something went wrong","code":131000}}`.

### 5.4 Create group — the decisive test (20 and 23 Oct)
```bash
curl -s -X POST "https://graph.facebook.com/v21.0/<PHONE_NUMBER_ID>/groups" \
  -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" \
  -d '{"messaging_product":"whatsapp","subject":"Cartrends - Internal Group","join_approval_mode":"auto_approve"}'
```
Both numbers:
```json
{ "error": { "message": "(#131215) This phone number is not eligible to access Groups APIs",
  "code": 131215, "type": "OAuthException",
  "error_data": { "messaging_product": "whatsapp",
    "details": "Groups APIs are only available for eligible phone numbers. Please check eligibility for Groups APIs in our documentation - https://developers.facebook.com/docs/whatsapp/cloud-api/groups/getting-started" } } }
```
fbtrace_id: 92890 15775 `A6kNKyA0-XehsU6ttej9jjr` · 92170 30421 `AVnsI99MIyGkKz2Ig0zpzPe`.
On 7 Oct the same create (via the bot's `GROUP testing | 8800556388`) returned "Authorization Error".

### 5.5 Token check (read, 7 Oct)
```bash
curl -s "https://graph.facebook.com/v21.0/debug_token?input_token=TOKEN" -H "Authorization: Bearer TOKEN"
```
`type SYSTEM_USER`, app `1364975131891046`, `expires_at 0`, `is_valid true`, both WhatsApp scopes.

## 6. Timeline

| Date | Action | Result |
|---|---|---|
| 18–29 Sep | Group support built: create, route inbound by group id, reply in group, per-customer conversations in a group (`5827a97`) | Live |
| 6 Oct | 92890 15775 status | OBA `NOT_STARTED`, 0 groups |
| 7 Oct | Create via `GROUP testing \| 8800556388` (×2) | "Authorization Error"; name DECLINED found |
| 13 Oct | Read Meta Groups guide | Rules in §3 |
| 17 Oct | Bot switched to 92170 30421 (`.env` only) | Sends OK, **no inbound** → rolled back after 45 min |
| 19 Oct | WABA webhook override → relay; template API refused (2388339); health BLOCKED 141006/141007 | Billing/time zone pending |
| 20 Oct | Billing + time zone fixed; app subscribed; second switch | **No inbound in 8 min** → rolled back |
| 20 Oct | Create on 92890 15775 | 131215 |
| 23 Oct | Create on 92890 15775, then on 92170 30421 | 131215 both |
| 24 Oct | Live status of both numbers and WABAs (§2) | OBA false on both; new number in coexistence |

## 7. What is complete

- **Code (live on EC2):** group create / list / send; inbound group-message routing; per-customer state in a group (cart, account form, memory keyed `<group>~<phone>`); orders punched only on that customer's own "yes" on their own portal account; `GROUP` admin command; `GROUPS_ANSWER_ALL` setting; group registry.
- **Meta:** business verified (12 Oct); all WABAs APPROVED; billing and time zone set on the new number's WABA; app `1364975131891046` subscribed to all three WABAs; webhook override on `2084149342195401` → relay; never-expiring system-user token.
- **Server:** new-number settings ready in `.env.bak-20261020-newnumber-try2`; rollback is restoring `.env` and `docker compose up -d --no-deps --no-build autoflow dataentry`.

## 8. What still has to be done

| # | Step | Owner | Call / where |
|---|---|---|---|
| 1 | Take 92170 30421 **off the WhatsApp Business app** (back up chats → Settings → Account → Delete my account) | Business (Pratik's phone) | — |
| 2 | Get a **display name approved** on 92170 30421 ("Cartrends") | Business, WhatsApp Manager | name_status must leave `NON_EXISTS` |
| 3 | **Request Official Business Account** for 92170 30421 (and/or 92890 15775 after its name is resubmitted) | Business, WhatsApp Manager → Phone numbers → ⚙ → Profile → Official business account | Meta decides; days–weeks |
| 4 | Re-register the number for Cloud API only | Dev | `POST /1182198118313472/register` `{"messaging_product":"whatsapp","pin":"<6 digits>"}` (or `scripts/register_cloud_number.js`); OTP may be needed |
| 5 | Decide the WABA: confirm whether `2084149342195401` or `887224737072636` is canonical; set `WA_WABA_ID` accordingly; check the "Business Agent" app subscription goes once coexistence ends | Dev | `GET /{waba}/phone_numbers`, `GET /{waba}/subscribed_apps` |
| 6 | Subscribe the app to the 4 group webhook fields (+ `messages`) | Dev | App Dashboard → WhatsApp → Configuration, or `POST /1364975131891046/subscriptions` with `object=whatsapp_business_account`, `fields=messages,group_lifecycle_update,group_participants_update,group_settings_update,group_status_update`, app access token |
| 7 | Switch the bot to 92170 30421 (swap `.env`, restart), send "hi", confirm it reaches `/pull`; roll back in 2 min if not | Dev | — |
| 8 | Create the group and send the invite link | Dev | `POST /1182198118313472/groups`, then `GET /{group-id}/invite_link` |
| 9 | Create the `order_update` template on the new WABA | Business, WhatsApp Manager | template API is refused for this WABA (2388339) |
| 10 | If create still returns 131215 after 1–3: Meta support ticket with the fbtrace_ids above | Business | Business Suite → Help → Contact support → WhatsApp Business Platform |

**Shortest path to groups:** steps 1 → 2 → 3 on 92170 30421, then 4–8. Steps 1 and 3 are outside our control; OBA approval is Meta's decision.

## 9. Open questions for review

1. The new number was read as OBA in WhatsApp Manager on 17/23 Oct, but the API says `false` from both WABAs. Was the UI showing something else (eligibility, or a different number)?
2. Why is `1182198118313472` listed under two WABAs (`887224737072636` "Cartrends" and `2084149342195401` "unknown")? Which one should `WA_WABA_ID` and the webhook override use?
3. `GET /1182198118313472/groups` returns 131000, not 131215 — is that the coexistence state, or a WABA mismatch?
4. Is Meta's groups access also gated by an allowlist for direct (non-BSP) Cloud API users? Meta's public guide does not say so; Meta AI suggested it might be.
5. For internal groups only, is a separate spare number in the bot's linked (WhatsApp Web) mode acceptable meanwhile? It works in any group but is unofficial and the number can be banned.
