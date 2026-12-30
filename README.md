# SplitDumb

Group expense splitting app with two frontends sharing `@splitdumb/core` and `@splitdumb/ui`:

- **Server** (`server/` + `client/`): Express API backed by native `node:sqlite` (WAL mode), invite-link access control, admin panel, multi-currency expenses and settlements, household subgroups, settlement readiness, Trip Hub (Notes, Stay, Lists, Arrivals), receipt/proof uploads, local OCR member import, and bilingual `zh`/`en` UI (default `zh`).
- **P2P** (`p2p/`): Peer-to-peer version using Yjs + Trystero (WebRTC). No server needed.

## Shared Packages

- `core/` — Pure debt simplification, split calculations (equal, exact, shares, percentage, nights, itemized), currencies, colors, categories, and validators (dual ESM `.js` and CommonJS `.cjs`).
- `ui/` — Shared React components (`GroupPage`, `AddExpense`, `AddSettlement`, `IdentityPicker`, `ProfileEdit`, `GroupInfoSheet`, `NotesWorkspace`, `MoneyFlowAudit`, `Icons`, `i18n`, `styles.css`).

## Scripts

Run from the repository root:

```bash
npm test                  # Core + isolated HTTP/persistence test suite
BROWSER_BIN=/path/to/chromium npm run test:ui  # Headless React browser regressions
npm run build:dev         # Build client with VITE_AUTH_SERVICE=/splitdumb/dev-auth
npm run build:prod        # Build client for production
npm run backup:db         # Online SQLite WAL backup
npm run migrate:dry-run   # Dry-run schema migration against a DB copy
```

## Server Version Setup

```bash
cd server && npm install
cp .env.example .env      # Edit with your settings
npm start
```

The client is served via `proxy.js` or built statically from `client/`.

## P2P Version

```bash
cd p2p && npm install
npm run dev
npm run build
npx vite build --config vite.config.single.js
```

## Environment Variables

See `.env.example` files in `server/` and `client/`.

## License

ISC
