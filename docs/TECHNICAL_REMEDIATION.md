# Technical remediation (Beta P2)

The existing personal, local-first ledger remains the product. Small invite-by-sharing Beta: no new anti-abuse or invitation infrastructure. Preserve the existing baseline authentication, data isolation and request limits. Releases are incremental on `beta/0.2.0-rc.1`; do not merge to main until accepted.

## P2.1 — stability and reconciliation
- Independent optional text provider/model settings, with legacy routing when unset.
- Shared AI request handling: typed upstream errors, 20-second timeout, strict structured JSON, reject truncated completions instead of discarding rows. No automatic billable retry.
- Explicit warranty period only; unknown duration does not generate a reminder. Invalid quick-log dates are rejected for review.
- Client token-fetch coalescing; non-JSON gateway errors handled; stable query fallback references; local receipt previews use native asynchronous decoding.
- Reconciliation indexes dates and solves connected candidate groups independently, preserving one-to-one matching and historical confirmed links.
- Basic HTTP headers, no new anti-bot or access controls. No schema or secret changes.
- Acceptance: lint, TypeScript, unit/regression tests, production build, preview deployment. Live provider and account-specific flows require separate smoke tests.

## P2.2 — statement import
- Use explicit source-account and date-order selection (HK day-first / US month-first). CSV/TSV supports UTF-8, GBK and UTF-16 BOM, signed and split debit/credit columns, supported currencies, strict calendar dates, skipped-row details and direction review.
- Local OFX/QFX (bank or credit statement) and QIF (Bank, Cash, CCard). Single account per file; QIF date order is selected by the user. XLSX uses existing JSZip and browser XML parsing for one account worksheet, including date serials; formula cells, legacy XLS and multi-sheet files require conversion/splitting. No new dependencies.
- PDF statement import reads all pages (up to 20 per file), tries strictly signed 3-column text tables locally, otherwise processes one page at a time with vision. A failed page blocks partial import; explicitly empty pages are shown in coverage. Dense or unreadable pages may need CSV or splitting. Multi-page receipts are not treated as a single scan image: the scan page routes statement files to reconciliation; split receipt PDFs at actual receipt boundaries.
- Account-scoped idempotency, repeated equal-value rows preserved with occurrence IDs; legacy synthetic IDs matched conservatively. Preview confirmation and fresh DB duplicate check within the same transaction; transfers remain pending until both accounts are confirmed. Overlapping exports without provider IDs and visually similar OCR rows still require review.
- File cap: 20 MB; PDF cap: 20 pages, split larger files. No partial PDF import. User should reconcile row counts and totals against the original; OCR cannot prove every visible transaction was recognized.
- Added 9 regression tests for local CSV/date/amount/dedup, OFX, QIF and PDF aggregation/uncertainty. Synthetic XLSX file smoke-tested on deployed Beta: Excel serial date, signed debit, unsigned amount requiring direction confirmation, and live direction selection all worked in preview (no records saved). Actual PDF vision runs and bank-specific real files still require smoke tests. CI now includes Beta branch and Node 24 (pdfjs requires modern Node).

## P2.3 — optional cloud sync (planned)
Local-first ledger, account/settings metadata, images, statements, reconciliation and reports. Account/ledger isolation, batch operations, offline queue, idempotent retries, conflict policy and deletion handling. Test two devices and interrupted sync with synthetic records.

## P2.4 — backup and recovery (planned)
Versioned archive manifest, compatibility with legacy backups, validation before writes, atomic recovery, optional passphrase encryption, bounded memory use. Test corrupted archives, incorrect password, and round-trip restore.

## P2.5 — Beta release acceptance (planned)
Mobile PWA and desktop smoke/regression tests; login, manual transaction types, imports, review, reconciliation, sync, export/restore, AI error handling. Verify no synthetic reminders or real user data modifications. Document known limitations and rollback release.
