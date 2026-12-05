# Volta Dashboard

Web UI for visualising collected agent metrics. React 19 SPA that talks to the Volta server over HTTP + WebSocket.

## Stack

Vite · React 19 (+ React Compiler) · TypeScript · pnpm · Tailwind v4 · shadcn (on Base UI) · Zustand · uPlot · `@bufbuild/protobuf`.

## Develop

The repository flake provides Node.js 24, pnpm, and Vite+ in the dashboard
shell. From the repository root, enter it and switch to this component directory:

```bash
nix develop .#dashboard
cd sources/dashboard
vp install
pnpm run proto:gen    # once after clone, or after editing ../proto/**
vp dev                # serves on :5173
vp build              # outputs to dist/
vp preview            # serve the built output for testing
```

Without Nix, install Node.js 24, pnpm, and Vite+ (`vp`) yourself, then run the
same commands from `sources/dashboard`.

## Deploy

The dashboard builds to **standalone static files**. Host the `dist/` output
anywhere; the user enters their server URL on the connection screen. The
[dashboard CI workflow](../../.github/workflows/dashboard_ci.yml) builds and
deploys the `main` branch to GitHub Pages at `https://monvit.github.io/volta/`.

## How it talks to the server (live-only)

1. `GET /api/agents` — probe + list connected agents.
2. Open `WS /ws?agent_id={id}`, then `POST /api/agents/{id}/stream` to start streaming.
3. The socket pushes binary protobuf `MetricBatch` frames, decoded with `@bufbuild/protobuf`.

The dashboard currently displays a rolling live stream only; it does not yet
expose the server's historical metrics API.

## CI

The [dashboard CI workflow](../../.github/workflows/dashboard_ci.yml) installs
dependencies, generates protobuf code, runs format/lint/type checks, builds the
site, and deploys successful `main` branch builds to GitHub Pages.

## Layout

- `src/app/` — entry, provider, router, route pages
- `src/components/` — shared + shadcn `ui/` components, charts, layout
- `src/features/` — domain logic (`metrics/`, `agents/`, `connection/`)
- `src/stores/` — Zustand stores (connection, agent, metrics, ui)
- `src/api/client.ts` — HTTP + WS URL helpers and fetchers
- `src/lib/` — formatting, colors, stats, metric metadata
- `src/proto/gen/` — protobuf codegen (do not edit by hand)
