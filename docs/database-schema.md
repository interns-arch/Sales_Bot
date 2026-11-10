# AutoFlow bot — database schema (AWS)

PostgreSQL 17 with pgvector, in the container `cartrends-autoflow-db` on the EC2 server.
Extensions: `vector` (embeddings, 768 dimensions), `pg_trgm` (fuzzy text search).

Built from the code (`migrations/001`–`009` and the tables the bot creates itself), 23 Oct 2026.
The bot's live working state (carts, open forms, queues) is in `/data/state.json`, not in this database.

| # | Table | What it holds |
|---|---|---|
| 1 | `bot_knowledge` | Business answers the bot learned and may reuse |
| 2 | `bot_escalations` | Every question a person answered for the bot |
| 3 | `bot_knowledge_misses` | Questions the bot could not answer |
| 4 | `historical_imports` | One row per WhatsApp chat export imported |
| 5 | `historical_chat_examples` | Question → staff-answer pairs from old chats |
| 6 | `historical_part_mappings` | Customer words → part number, learned from old chats |
| 7 | `bot_parts` | The parts catalogue, searchable by meaning |
| 8 | `bot_parts_imports` | One row per catalogue import |
| 9 | `bot_part_aliases` | Words a person taught for a part |
| 10 | `bot_poc_numbers` | A customer's secondary (POC) phone numbers |
| 11 | `bot_customer_events` | Customer behaviour events |
| 12 | `bot_orders_archive` | Closed orders older than 30 days |
| 13 | `bot_order_map` | Bot order (ORD-…) ↔ portal order ↔ Odoo SO |
| 14 | `bot_llm_calls` | Every AI call: tokens, cost, time |
| 15 | `bot_slang` | Slang/local words taught by Shubham Maurya |
| 16 | `_migrations` | Which migration files have been applied |

---

## 1. bot_knowledge

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| canonical_question | text | not null |
| answer | text | not null |
| category | text | |
| subcategory | text | |
| keywords | text[] | not null, default `{}` |
| scope | text | not null, default `global`; one of global, customer, agent, customer_agent |
| customer_id | text | required when scope is customer / customer_agent |
| agent_id | text | required when scope is agent / customer_agent |
| source | text | not null, default `prateek`; one of manual, prateek, system, historical_chat |
| source_message_id | text | |
| status | text | not null, default `pending_review`; one of pending_review, approved, rejected, archived |
| embedding | vector(768) | |
| usage_count | integer | not null, default 0 |
| last_used_at | timestamptz | |
| supersedes_id | bigint | **FK** → bot_knowledge.id (on delete set null) |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |
| approved_at | timestamptz | |
| approved_by | text | |

Indexes: embedding (ivfflat, cosine), (status, scope), customer_id, agent_id, category, keywords (gin).

## 2. bot_escalations

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| local_ref | text | the question id inside the bot |
| customer_id | text | |
| agent_id | text | |
| conversation_id | text | |
| customer_message_id | text | |
| question | text | not null |
| reason | text | |
| status | text | not null, default `pending`; one of pending, answered, converted_to_knowledge, closed |
| assigned_to | text | |
| prateek_response | text | |
| response_message_id | text | |
| knowledge_id | bigint | **FK** → bot_knowledge.id (on delete set null) |
| created_at | timestamptz | not null, default now() |
| answered_at | timestamptz | |

Indexes: (status, created_at desc), local_ref, customer_id.

## 3. bot_knowledge_misses

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| question | text | not null |
| customer_id | text | |
| agent_id | text | |
| best_score | real | |
| reason | text | |
| created_at | timestamptz | not null, default now() |

Index: created_at desc.

## 4. historical_imports

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| file_name | text | not null |
| file_hash | text | not null, **unique** (sha256 of the ZIP) |
| chats | integer | not null, default 0 |
| messages | integer | not null, default 0 |
| examples | integer | not null, default 0 |
| mappings | integer | not null, default 0 |
| duplicates | integer | not null, default 0 |
| stats | jsonb | |
| imported_at | timestamptz | not null, default now() |

## 5. historical_chat_examples

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| import_id | bigint | **FK** → historical_imports.id (on delete cascade) |
| conversation_id | text | not null |
| message_id | text | |
| content_hash | text | not null, **unique** |
| customer_id | text | |
| employee_id | text | |
| customer_message | text | not null |
| employee_response | text | not null |
| response_pattern | text | the answer with prices/stock/ETA removed |
| normalized_part_no | text | |
| resolved_part_no | text | |
| intent | text | |
| employee_action | text | |
| category | text | |
| scope | text | not null, default `global`; one of global, customer, agent, customer_agent |
| source | text | not null, default `historical_chat` |
| confidence | real | not null, default 0.5 |
| review_status | text | not null, default `pending_review`; one of pending_review, approved, rejected, archived |
| has_dynamic_facts | boolean | not null, default false |
| embedding | vector(768) | |
| usage_count | integer | not null, default 0 |
| last_used_at | timestamptz | |
| message_at | timestamptz | |
| created_at | timestamptz | not null, default now() |

Indexes: embedding (ivfflat), (review_status, scope), normalized_part_no, intent, customer_id.

## 6. historical_part_mappings

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| phrase | text | not null |
| normalized_phrase | text | not null |
| resolved_part_no | text | not null |
| normalized_part_no | text | not null |
| evidence_count | integer | not null, default 1 |
| competing_parts | jsonb | not null, default `[]` |
| confidence | real | not null, default 0.5 |
| portal_verified | boolean | |
| portal_name | text | |
| portal_checked_at | timestamptz | |
| review_status | text | not null, default `pending_review`; one of pending_review, approved, rejected, archived |
| applied | boolean | not null, default false |
| source_conversations | jsonb | not null, default `[]` |
| first_seen_at | timestamptz | |
| last_seen_at | timestamptz | |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |

Unique: (normalized_phrase, normalized_part_no). Indexes: normalized_phrase, (review_status, applied).

## 7. bot_parts

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| part_no | text | not null (as the catalogue spells it) |
| norm_part_no | text | not null, **unique** (letters and digits only) |
| name | text | not null |
| brand | text | |
| fitment | text | |
| category | text | |
| searchable | text | not null (number + name + brand + fitment) |
| embedding | vector(768) | |
| source | text | not null, default `catalogue_export` |
| source_file | text | |
| active | boolean | not null, default true |
| usage_count | integer | not null, default 0 |
| last_used_at | timestamptz | |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |

No price, MRP, stock or ETA — those are always read live from the Dealer Portal.
Indexes: embedding (ivfflat), norm_part_no, norm_part_no (gin trigram), brand, active, lower(name).

## 8. bot_parts_imports

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| file_name | text | not null |
| file_hash | text | not null |
| rows_read | integer | not null, default 0 |
| inserted | integer | not null, default 0 |
| updated | integer | not null, default 0 |
| skipped | integer | not null, default 0 |
| embedded | integer | not null, default 0 |
| stats | jsonb | |
| imported_at | timestamptz | not null, default now() |

Index: file_hash.

## 9. bot_part_aliases

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| phrase | text | not null (the customer's own words) |
| norm_phrase | text | not null, **unique** |
| part_no | text | not null |
| norm_part_no | text | not null |
| part_name | text | |
| source | text | not null, default `helper`; helper, portal or manual |
| taught_by | text | |
| embedding | vector(768) | |
| hits | integer | not null, default 0 |
| last_used_at | timestamptz | |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |

Indexes: embedding (ivfflat), norm_phrase, norm_part_no.

## 10. bot_poc_numbers

| Column | Type | Rules |
|---|---|---|
| phone | text | **PK** (91XXXXXXXXXX) |
| account_id | bigint | not null (Dealer Portal account id) |
| account_name | text | |
| account_phone | text | the account's main mobile |
| branch_id | integer | |
| gst_no | text | |
| label | text | e.g. "Ramesh — shop manager" |
| added_at | timestamptz | not null, default now() |
| added_by | text | |

Index: account_id.

## 11. bot_customer_events

| Column | Type | Rules |
|---|---|---|
| id | bigserial | **PK** |
| phone | text | never a staff number |
| account_id | bigint | |
| type | text | not null (message, part_enquiry, order_placed, …) |
| chat_id | text | |
| data | jsonb | not null, default `{}` |
| at | timestamptz | not null, default now() |

Indexes: (phone, at desc), (account_id, at desc).

## 12. bot_orders_archive

| Column | Type | Rules |
|---|---|---|
| id | text | **PK** (ORD-…) |
| chat_id | text | |
| status | text | |
| created_at | timestamptz | |
| closed_at | timestamptz | |
| data | jsonb | not null (the whole order) |
| archived_at | timestamptz | not null, default now() |

Index: created_at desc.

## 13. bot_order_map

| Column | Type | Rules |
|---|---|---|
| bot_order_id | text | **PK** (ORD-…) |
| portal_order_id | text | not null |
| unallocated_order_id | text | |
| odoo_so | text | |
| account_id | bigint | |
| customer_name | text | |
| chat_id | text | |
| punched_by | text | |
| punched_at | timestamptz | not null, default now() |

Index: portal_order_id.

## 14. bot_llm_calls

| Column | Type | Rules |
|---|---|---|
| id | bigserial | **PK** |
| at | timestamptz | not null, default now() |
| feature | text | not null |
| model | text | |
| input_tokens | integer | not null, default 0 |
| output_tokens | integer | not null, default 0 |
| cost_usd | double precision | |
| priced_by | text | |
| ms | integer | |
| ok | boolean | not null, default true |
| chat | text | |

Index: at desc.

## 15. bot_slang

| Column | Type | Rules |
|---|---|---|
| id | bigint identity | **PK** |
| term | text | not null |
| norm_term | text | not null, **unique** |
| meaning | text | not null |
| examples | text[] | not null, default `{}` |
| taught_by | text | |
| embedding | vector(768) | |
| uses | integer | not null, default 0 |
| last_used_at | timestamptz | |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |

Index: embedding (hnsw, cosine).

## 16. _migrations

| Column | Type | Rules |
|---|---|---|
| name | text | **PK** |
| applied_at | timestamptz | not null, default now() |

## Links between tables

- `bot_knowledge.supersedes_id` → `bot_knowledge.id`
- `bot_escalations.knowledge_id` → `bot_knowledge.id`
- `historical_chat_examples.import_id` → `historical_imports.id`

Every other table stands alone. Accounts, orders and parts are joined by value: the Dealer Portal account id, the ORD-/portal order number and the normalised part number.
