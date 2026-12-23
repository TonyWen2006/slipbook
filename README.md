# Slipbook

> **A local-first personal ledger where every transaction matches its proof.**  
> **一本能对上账、拿得出凭证的个人账本。**

Live PWA: **https://slipbook-tonywens-projects.vercel.app** (zero sign-up required — runs directly in your browser's IndexedDB)  
New here? Read the **[3-Minute Quickstart Guide (`docs/USER_GUIDE.md`)](docs/USER_GUIDE.md)** or visit `/help` inside the app.

---

## Why Slipbook?

Most expense trackers stop at logging numbers. Slipbook is built around **monthly reconciliation & proof of purchase**:

1. **Monthly Close (月结)** — One sentence on the home screen tells you how many transactions matched your receipts, how many are missing proof, and how much money is unaccounted for.
2. **Unified Photo & PDF Capture** — Drop a paper receipt photo, a multi-row Octopus / Alipay / WeChat screenshot, an electronic invoice PDF, or a Hong Kong bank PDF eStatement into the same pipeline.
3. **Reconciliation 2.0** — Two-way matching between imported statements (CSV / PDF) and your receipts, with explainable differences (10% service charge, tip, FX spread) and many-to-one combo matching (2–3 receipts summing to 1 bank charge).
4. **Receipt Math Self-Check** — Verifies `subtotal − discount + service_charge + tax + tip = total` and flags discrepancies over 0.01 before they pollute your ledger.
5. **True Local-First & Full Archive Backup** — All data and receipt images live in IndexedDB (`Dexie.js`) with `navigator.storage.persist()`. Export a single versioned ZIP archive containing `manifest.json` (SHA-256 verified), `data.json`, and all original receipt images + thumbnails. Restore with SHA-256 image deduplication.

---

## Why Slipbook vs Expensify / YNAB / Splitwise

| Dimension | **Slipbook** | **Expensify** | **YNAB** | **Splitwise** |
|---|---|---|---|---|
| **Core Focus** | Monthly close: statement ↔ receipt proof | Corporate expense reports | Zero-based envelope budgeting | Group IOUs & bill splitting |
| **Data Ownership** | **Local-first (IndexedDB) + full ZIP w/ images** | Cloud-only SaaS | Cloud-only SaaS | Cloud-only SaaS |
| **Sign-up Required** | **No** (optional Supabase sync) | Yes (paid seat) | Yes ($109/yr) | Yes (freemium limits) |
| **PDF eStatements & HK/CN Bills** | **Built-in** (Alipay/WeChat CSV + PDF eStatement) | US/EU corporate cards | US/EU bank feeds | Manual entry |
| **Two-Way Reconciliation & Combo Match** | **Yes** (1-to-1, 10% service charge, N-to-1 combo) | Corporate card only | Manual reconcile | No |
| **Reimbursement Package (CSV + Images ZIP)** | **1-click client-side ZIP** | Paid workspace | No | No |
| **Offline PWA** | **Full offline queue + Network-First SW** | Limited | Limited | Limited |
| **Price & License** | **Free & Open Source (MIT)** | Paid | Paid | Freemium |

---

## Tech Stack

- **Framework**: Next.js 16 (App Router) + React 19 + TypeScript
- **UI & Charts**: Tailwind CSS v4 + shadcn/ui + Recharts
- **Local-First Storage**: Dexie.js (IndexedDB) + `navigator.storage.persist()` + JSZip
- **Client-Side PDF Rendering**: `pdfjs-dist` (self-hosted worker in `/public/pdf.worker.min.mjs`)
- **Optional Cloud Sync**: Supabase (PostgreSQL v2 schema with `deleted_at` tombstones, versioned conflict detection, private Storage bucket with RLS)
- **Receipt Parsing**: OpenAI-compatible Vision API (DeepSeek / DashScope) with client-side SHA-256 + dHash deduplication and local extraction cache

---

## Quick Start

```bash
git clone https://github.com/TonyWen2006/slipbook.git
cd slipbook
npm install
cp .env.local.example .env.local
# Fill in your VISION_PROVIDER & API key (Supabase is optional for local-only mode)
npm run dev
```

Run tests & production build:

```bash
npm test
npm run build
```

If you enable optional **Supabase Cloud Sync**, execute [`supabase/schema.sql`](supabase/schema.sql) in your Supabase SQL Editor.

---

## Privacy & Data Handling

See [`PRIVACY.md`](PRIVACY.md) for full details:
- By default, Slipbook runs in **Local-Only Mode** — your ledger and receipt images never leave your browser.
- Images/PDF pages are sent to the server OCR endpoint **only** when you explicitly scan a file; nothing is persisted on the server.
- You can use manual entry or CSV import 100% offline with zero external requests.

---

## Roadmap

- [x] **V1–V2**: Local-first IndexedDB ledger, multi-currency FX lock, Alipay/WeChat CSV import, offline queue, PWA Share Target
- [x] **V3 Foundation**: Monthly Close workflow, unified PDF + photo OCR, Reconciliation 2.0 (explainable diffs + N-to-1 combo match), receipt math self-check, full ZIP backup/restore with SHA-256 manifest, tombstone soft-delete sync & conflict queue
- [ ] **Reimbursement Receivable Tracker**: Draft → Submitted → Approved → Reimbursed lifecycle with incoming payment matching
- [ ] **30–60 Day Cashflow Calendar**: Upcoming credit card due dates, subscriptions, rent, and minimum balance alerts
- [ ] **Merchant Normalization**: Map `STARBUCKS #123` / `Starbucks HK` to a canonical merchant while preserving raw statement text
- [ ] **Encrypted Backup Archives**: Optional passphrase-encrypted ZIP exports (`AES-GCM` via Web Crypto API)

---

## License

MIT — see [`LICENSE`](LICENSE).
