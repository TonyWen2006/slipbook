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

## P2.2 — statement import (planned)
PDF text-first with explicit page coverage and vision fallback; CSV/XLSX/OFX/QIF detection, date and currency normalization, direction and source-account validation, duplicate detection, review before write. No silently skipped pages or fabricated amounts/dates. Regression fixtures per format.

## P2.3 — optional cloud sync (planned)
Local-first ledger, account/settings metadata, images, statements, reconciliation and reports. Account/ledger isolation, batch operations, offline queue, idempotent retries, conflict policy and deletion handling. Test two devices and interrupted sync with synthetic records.

## P2.4 — backup and recovery (planned)
Versioned archive manifest, compatibility with legacy backups, validation before writes, atomic recovery, optional passphrase encryption, bounded memory use. Test corrupted archives, incorrect password, and round-trip restore.

## P2.5 — Beta release acceptance (planned)
Mobile PWA and desktop smoke/regression tests; login, manual transaction types, imports, review, reconciliation, sync, export/restore, AI error handling. Verify no synthetic reminders or real user data modifications. Document known limitations and rollback release.
