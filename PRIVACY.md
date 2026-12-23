# Privacy Policy — Slipbook

Last updated: 2026-12-24

## 1. Local-First by Default
Slipbook stores your expenses, accounts, rules, budgets, monthly close snapshots, and receipt images locally in your browser's **IndexedDB** (`ReceiptTrackerLocalDB`). You do not need to create an account to use Slipbook.

## 2. When Data Leaves Your Device
Data is sent over the network only in the following explicit cases:
- **Receipt / PDF Scanning**: When you upload a receipt photo or PDF for automatic extraction, the compressed image is sent to Slipbook's `/api/receipts/extract` route and forwarded to the configured vision model provider (DeepSeek or Alibaba Cloud DashScope) solely to return structured JSON. Slipbook does **not** store uploaded receipt images on the application server.
- **Natural-Language Query / Quick Entry**: Only the text query or aggregated summary numbers are sent to parse filter parameters or structure a single entry.
- **Optional Cloud Sync**: Only if you explicitly sign in with Supabase and enable Cloud Sync are your ledger records and receipt images synced to your own Supabase project / account with Row-Level Security (RLS).

## 3. Offline & Pure Local Use
You can disable cloud sync at any time in **Settings** and use manual entry, CSV statement import, reconciliation, and full ZIP backup/restore completely offline.

## 4. Export & Deletion
- Export your entire ledger — including all original receipt images and a SHA-256 verified `manifest.json` — at any time via **Settings → Full Backup (ZIP + Images)**.
- Clear all local data permanently via **Settings → Advanced Options → Reset Local Data**.
