# Privacy and data handling

Last updated: 25 December 2026 (P2.6 Beta)

## Local-first

Manual bookkeeping, receipt blobs, accounts, categories, imported statements, rules, budgets, reports and preferences are primarily stored in the browser (IndexedDB and localStorage). Login is optional. Browser storage can be cleared, and offline use requires previously loaded/cached routes; export a verified backup regularly.

## Network use

- **AI processing:** explicitly submitted images/PDF pages or text may be transmitted through Next.js API endpoints to the selected AI provider. AI summaries may transmit aggregate ledger information; review the provider's policies before using personal financial data. Receipt uploads for extraction are not designed to be permanently stored on the application server. Hosting and provider infrastructure can maintain their own operational logs.
- **Cloud sync:** email login and enabling cloud sync are separate actions. When enabled, eligible ledger records, metadata and receipt images sync to the configured Supabase account/project. Auth and Row-Level Security are used; sync is not end-to-end encrypted. Disabling sync or deleting local data does not automatically purge existing cloud records or receipt blobs.
- **Other requests:** exchange rate fetching, authentication, application assets and hosting/network services can generate network requests. Local-first does not mean every use is network-free.

## Export and deletion

A full verified ZIP includes eligible ledger data and referenced evidence; optional passphrase encryption protects the archive contents. Unencrypted ZIPs contain financial data and must be kept private. Reset and replace operations require explicit confirmation; restore pauses sync until re-enabled. Sign-out keeps local data. Cloud deletion markers and evidence storage have separate retention behaviour.

## Public repository

Use synthetic data when filing issues or sharing screenshots. Never include private receipts, backups, account identifiers, authentication tokens or model provider secrets. The public source repository does not grant access to the private data of a deployment.
