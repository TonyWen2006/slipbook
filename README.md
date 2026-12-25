# Slipbook

**A local-first personal finance ledger that connects transactions to their evidence.**

[简体中文](README.zh-CN.md) · [Latest Beta source](https://github.com/TonyWen2006/slipbook/tree/beta/0.2.0-rc.1) · [Development history](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

Slipbook helps people record income and spending, reconcile bank and wallet statements against receipts, and understand where their money went. Designed for personal use, especially Hong Kong and cross-currency workflows, it treats a receipt as evidence—not merely an image attached to a number. Core bookkeeping does not require registration; cloud synchronization and AI processing are optional.

> **Release status:** 0.2.0-rc.1 / P2.6 (small-group Beta, 25 December 2026). The latest implementation is on `beta/0.2.0-rc.1`; the default `main` branch retains an earlier application baseline. The hosted Beta is for invited acquaintances, not an unrestricted public AI service. Try the local setup below; a public hosted demo is planned separately.

## Features

| Capability | What it does and why |
| --- | --- |
| Unified ledger | Expenses, income, refunds and transfers share one ledger. Transfers explicitly move funds from a source to a destination account, without inflating income or spending; refunds reduce net expense. |
| Receipt capture | Camera, photo gallery, images/PDFs and supported PWA share targets; compressed originals, thumbnails, hashes, duplicate warnings, structured AI extraction, editable review and receipt arithmetic checks. |
| Quick entry | Manual input, text and supported browser speech input. AI structures a natural-language entry; low-confidence and offline drafts require review. |
| Accounts and currencies | Cash, bank, credit card, Octopus, Alipay and WeChat defaults; custom accounts, income categories, two-level expense categories, rules, tags, locked historical FX and estimated balances. |
| Statement reconciliation | Import signed CSV/TSV, XLSX (single worksheet), OFX/QFX, QIF, and PDFs. Explicit source accounts and date conventions; review direction, duplicate detection, one-to-one and limited combined matching, discrepancy review and receipt attachment. |
| Monthly close | Identify missing evidence, unmatched transactions and amount differences; review and reconcile rather than invent missing records. |
| Insights and assistant | Spending/income breakdowns, budgets, trend estimates, local-filter-first natural-language querying, optional AI summaries, reimbursement/export tools. |
| Reminders | Real credit-card due dates, explicitly recorded subscriptions and warranty dates, with calendar export; no inferred reminder dates without evidence. |
| Offline and backup | IndexedDB, queued receipt extraction, installable PWA, optional account sync, explicit conflict resolution, ZIP archive with SHA-256 checks and optional password encryption; verify before merging or replacing. |
| Usability | English/Chinese UI, light/dark mode, help, onboarding and separate sandbox ledger. |

## Workflow

1. **Capture** a receipt or enter a transaction; review its amount, currency, type, account and evidence.
2. **Organize** accounts, categories and tags; use transfer direction and refund relationships correctly.
3. **Reconcile** an imported statement against the ledger, review suggested matches and attach missing proof.
4. **Understand** cash flow, spending, budgets and upcoming verified reminders.
5. **Protect** the ledger using a verified archive or explicitly enable authenticated cloud sync.

## Architecture

```mermaid
flowchart TD
    U[User: browser / PWA] --> UI[Next.js App Router / React]
    UI --> L[(Dexie / IndexedDB)]
    UI --> A[Next.js server API]
    A --> V[Configured vision and text providers]
    A --> Q[Signed request / quota checks]
    L --> R[Receipt store / queue / reconciliation]
    L --> Z[ZIP archive / Web Crypto]
    L <-->|Opt-in sync + revisions| S[Supabase Auth / PostgreSQL / Storage]
    S --> C[Conflict review / tombstones]
    SW[Service worker] --> UI
```

The browser ledger is the primary working copy. AI reads inputs submitted for extraction or query; server-side provider secrets never belong in browser code. Manual bookkeeping and local statement processing continue without the AI provider. Cloud synchronization is opt-in and account-scoped, with revision checks, explicit conflict resolution, metadata bases and durable deletion markers. SHA-256 verifies archive integrity; encrypted archives use PBKDF2-HMAC-SHA-256 and AES-256-GCM. Unencrypted hashes alone do not authenticate a maliciously rewritten file.

| Layer | Implementation |
| --- | --- |
| Frontend | Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4, Radix UI, Recharts |
| Local data | Dexie / IndexedDB, JSZip, Web Crypto, pdfjs-dist, Service Worker |
| Backend | Next.js route handlers, Zod, OpenAI-compatible provider adapters |
| Optional cloud | Supabase Auth, PostgreSQL, Row-Level Security, private receipt storage |
| Delivery | GitHub Actions, Node 24, Vitest, TypeScript, ESLint, Vercel preview deployments |

## Getting started

Use Node.js 24 (the CI version) and Git. No real financial data is necessary.

```bash
git clone --branch beta/0.2.0-rc.1 https://github.com/TonyWen2006/slipbook.git
cd slipbook
npm ci
npm run dev
```

Open `http://localhost:3000`. Manual/local mode works without AI or cloud credentials. Use sandbox onboarding or synthetic receipts for evaluation. When enabling optional integrations, copy `.env.local.example` to `.env.local` and remove placeholder values for unconfigured services.

### Optional AI

- Set `VISION_PROVIDER` to a supported adapter (`deepseek` or `dashscope`) and configure its corresponding API key, base URL and compatible vision model. Model availability depends on your provider account; verify image support before use.
- Set a strong random `API_SIGNING_SECRET`. Optional `TEXT_PROVIDER`, `DEEPSEEK_TEXT_MODEL` and `DASHSCOPE_TEXT_MODEL` allow separate text routing.
- For production paid calls, configure a Supabase-backed quota with `SUPABASE_SERVICE_ROLE_KEY`, database URL and `DAILY_API_CALL_CAP` after applying the base SQL. Never expose server secrets in `NEXT_PUBLIC_*`, screenshots, logs or Git. A request signature is not user authentication or a guarantee against abuse.
- Receipt images and explicitly submitted text may be sent to the configured provider; use synthetic data first and do not expose a funded anonymous endpoint on an unbounded public demo.

### Optional cloud sync

1. Create a separate Supabase project. For a fresh database apply [base schema](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/supabase/schema.sql), then [cloud sync v3 migration](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/supabase/cloud_sync_v3.sql). Back up an existing database before migration.
2. Configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or the supported anon key fallback). Server-only service role key is for quota processing, not client code.
3. Set Supabase Auth Site URL and allowed redirect URLs to your own local/hosted origin and callback. Email authentication is supported; Google login was removed in the Beta.
4. Sign in, then explicitly enable cloud sync in Settings. Login alone does not enable it. Confirm that conflict and receipt recovery work with synthetic data before using a real ledger.

### Verification

```bash
npx tsc --noEmit
npm test
npm run lint
npm run build
```

The P2.6 acceptance baseline passed **118 tests across 13 test files**, TypeScript and ESLint, GitHub CI and Vercel preview build. Live desktop verification covered independent browser profiles, cloud conflict resolution and deletion propagation, image OCR and backup restoration, and network-disconnected manual entry followed by reconnect sync. Mobile widths of 360/390px were checked; physical iOS and Android standalone PWA execution is not yet fully verified.

## Project map

| Path | Responsibility |
| --- | --- |
| `app/(app)/` | Dashboard, capture, ledger, review inbox, assistant, insights, monthly reconciliation, settings, help |
| `app/api/` | Token, extraction, natural-language entry/query/digest and quick ingest endpoints |
| `components/` | Receipt forms, batch review, capture, navigation, UI primitives, onboarding and PWA integration |
| `lib/` | Ledger arithmetic, provider adapters, parsing, matching, reminders, exports and analytics |
| `lib/db/` | Local schema, versioning, cloud sync, metadata merge and mapping |
| `supabase/` | SQL schema, permissions, quota and cloud metadata migration |
| `public/` | Manifest, service worker, icons and vendored PDF worker |
| `__tests__/` | Automated regression tests |
| `docs/` | User guide, data model and engineering acceptance notes |

## Trade-offs & roadmap

- Beta, not a bank feed, licensed financial service or audited financial system. Imported/AI-derived amounts, categories and matches require user review.
- Manual/offline use depends on browser storage and cached routes; first-time uncached pages require connectivity. Back up regularly.
- PDF imports are limited to 20 pages and 20 MB per file; unsupported layouts, multi-sheet XLSX or unusual bank exports may need conversion and manual review.
- Cloud conflict history and evidence blobs are retained rather than automatically purged. Archive creation still assembles data in browser memory; large mobile backups need further validation.
- Next: physical iOS/Android acceptance, a privacy-safe synthetic demo, merchant normalization, accessibility tests, more real statement fixtures, improved personal cash-flow and insights.
- See [technical remediation and evidence](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/docs/TECHNICAL_REMEDIATION.md) and [user guide](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/docs/USER_GUIDE.md).

## License and privacy

Original project code is distributed under [MIT](LICENSE); third-party components retain their own licenses, including the Apache-2.0 PDF.js worker (see [third-party notices](THIRD_PARTY_NOTICES.md)). See [privacy and data handling](PRIVACY.md). Do not commit private ledgers, secrets, live screenshots, or personal receipt images.
