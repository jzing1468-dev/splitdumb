# SplitDumb Client

React + Vite SPA for the server-backed SplitDumb app. Shared views and styles live in `../ui` (`@splitdumb/ui`) and pure calculations/validators live in `../core` (`@splitdumb/core`).

## Commands

```bash
npm install
npm run dev        # Vite dev server
npm run build:dev  # Dev build (VITE_AUTH_SERVICE=/splitdumb/dev-auth)
npm run build      # Production build (outputs to client/dist/)
npm run lint       # ESLint
```

See `.env.example` for `VITE_AUTH_SERVICE`.
