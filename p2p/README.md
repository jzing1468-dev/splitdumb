# SplitDumb P2P

Peer-to-peer expense splitting with no server required.

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.

## Builds

```bash
npm run build                                   # Multi-file bundle in dist/
npx vite build --config vite.config.single.js   # Single HTML file in dist-single/
```

## How It Works

- **Yjs** — CRDT-based state sync
- **Trystero** — WebRTC peer discovery via WebTorrent trackers
- **y-indexeddb** — Local browser persistence

Share a link like `?group=ABC123` to connect and sync peers directly.

## License

ISC
