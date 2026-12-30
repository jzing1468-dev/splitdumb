# Shared UI browser regressions

These tests render the real React components with in-memory adapters. They do not connect to the production API or open any database.

After installing `client` dependencies, run from the repository root:

```sh
BROWSER_BIN=/path/to/chromium npm run test:ui
```

`BROWSER_BIN` may point to Chrome or Chromium. If omitted, the runner searches `PATH`. It uses Node's native WebSocket/CDP support (Node 22+), starts a loopback-only Vite server and a fresh headless profile under `TMPDIR`, runs all suites below, and cleans up.

- `info-regressions.html` — Stay, travel, and list create payloads, 409 conflicts, revision snapshots, draft preservation, and field limits.
- `notes-regressions.html` — Notes draft snapshots, conflicts, delayed/duplicate/failed saves, discard/reopen, remote deletion, linkification, and tombstones.
- `group-refresh-regressions.html` — Real `Group` page and API adapter with reordered HTTP responses.
- `itemized-regressions.html` — Dollar tax/tip itemized splits, validation warnings, Quick Add draft handoff, and Chinese mode checks.
- `tier12-regressions.html` — Receipt image compression and auth cache invalidation / logout checks.
- `trip-notes-regressions.html` — Trip subtab badges, quick-jot/templates, markdown checklist reader/editor, and Chinese localization.
- `readiness-regressions.html` — Settlement readiness phases, dependent auto-coverage, already-done prompts, and balance header tiers.
- `wave12-regressions.html` — Wave 1 & Wave 2 copy, decimal typing, creditor settlement flow, Travel notes, Settle urgency ordering, destructive pills, and modal `Escape` guards.
- `wave3-regressions.html` — Wave 3 100-member scaling across `IdentityPicker`, Quick Add, `AddExpense`, People, Readiness, `AddSettlement`, and `MoneyFlowAudit`.

For interactive Notes debugging only:

```sh
node ui/test/notes-regressions-server.mjs
```
