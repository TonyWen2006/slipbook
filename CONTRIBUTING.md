# Contributing to Slipbook

Thank you for improving Slipbook. This is a personal finance Beta; correctness and recoverability take priority over adding features.

1. Start from `beta/0.2.0-rc.1`; create a separate feature/fix branch. Keep each change focused.
2. Use Node 24 and `npm ci`. Use fabricated records and a separate test database, never a real ledger or receipt.
3. Run `npx tsc --noEmit`, `npm test`, `npm run lint`, and `npm run build`.
4. Include reproduction, expected behaviour, failing/passing regression test and migration/rollback notes if applicable.
5. Never change released Dexie migrations in place; use additive versions. Preserve locked FX, transfer direction, refund bounds, conflict bases, tombstones and receipt references. Do not hide errors or replace an unknown financial amount with a guessed value.
6. Never commit environment files, provider tokens, account IDs, backups, user data, or screenshots with personal information. Use confidential responsible disclosure for vulnerabilities; do not publish exploit details or keys in an issue.
7. Submit a PR describing the change, testing evidence and limitations. Feature work targeting the production branch requires separate acceptance.

By contributing, you agree that your contribution may be distributed under the project MIT license, while third-party materials keep their original licenses.
