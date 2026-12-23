# Receipt Tracker V2 — Data Model & Migration Discipline

## Local IndexedDB Schema (`ReceiptTrackerLocalDB`, Dexie `version(2)`)

| Table | Primary & Indexed Keys | Purpose |
| --- | --- | --- |
| `expenses` | `id, ledger_id, user_id, account_id, type, merchant_name, transaction_date, category, category_id, currency, sync_status, updated_at, image_hash, perceptual_hash, is_warranty, is_deleted, parent_id, import_batch_id, *tags, [ledger_id+transaction_date], [account_id+transaction_date]` | Unified ledger table (`expense \| income \| transfer \| refund`) with locked historical FX (`fx_rate`, `base_amount`) |
| `accounts` | `id, ledger_id, type, archived` | Payment methods & accounts (HK-first defaults: Octopus, Cash, Bank, Credit, Alipay, WeChat) |
| `categories` | `id, ledger_id, parent_id, key, kind` | 2-level built-in & custom categories |
| `statement_txns` | `id, ledger_id, account_id, txn_time, external_id, match_status, import_batch_id` | Imported Alipay/WeChat/Bank CSV statement pool for reconciliation |
| `receipt_images` | `id, sha256, created_at` | Compressed WebP main blob + 400px thumbnail blob |
| `extraction_cache` | `key, prompt_version, created_at` | Local AI result cache (`sha256:promptVersion`) preventing duplicate API spend |
| `rules` | `id, priority, enabled` | Priority-ordered first-match-wins auto-categorization rules |
| `budgets` | `id, category, updated_at` | Monthly total & per-category budgets (with optional `rollover`) |
| `reports` | `id, period_type, created_at` | Cached AI weekly/monthly digests |
| `sync_queue` | `++id, entity_type, entity_id, action, created_at` | Offline push & extraction queue |

## Migration Rules
1. Never edit a published Dexie `version(n)` block — always add `version(n + 1)` with `.upgrade()`.
2. Always backfill new fields with safe defaults (`??=`) so existing local databases open seamlessly.
3. On Supabase (`supabase/schema.sql`), use additive `alter table ... add column if not exists` statements only.
