# Volta

Volta is a lightweight, energy-aware monitoring platform for tracking system and hardware metrics in real time.

It follows a classic **Agent → Server → Dashboard** model:

- One or more **Agents** (C++) run on monitored machines, sample low-level hardware/system metrics and stream them to a single configured server over **gRPC**.
- The **Server** (Go) aggregates metrics from all connected agents and exposes them to clients over **WebSockets**.
- The **Dashboard** (React) visualises live metrics served by the Server; historical queries are available through the server API but are not yet shown in the dashboard.

For the full architecture, deployment models (local vs. remote) and the metric catalogue, see [docs/pl/ARCHITECTURE.md](docs/pl/ARCHITECTURE.md) and [docs/pl/METRICS.md](docs/pl/METRICS.md).

## Repository Structure

| Path | Component | Stack | Description |
|---|---|---|---|
| [`sources/agent`](sources/agent) | Agent | C++20, CMake, vcpkg | Collects CPU/GPU power and standard system metrics; streams them to the server. |
| [`sources/server`](sources/server) | Server | Go | Central aggregation point; gRPC ingest, REST + WebSocket API for the dashboard. |
| [`sources/dashboard`](sources/dashboard) | Dashboard | TypeScript, React, Vite | Web UI for live agent metrics; historical data is currently available through the server API only. |
| [`sources/proto`](sources/proto) | Proto | Protocol Buffers | Shared gRPC contract between Agent and Server. |
| [`docs`](docs) | Docs | Markdown | Architecture, metrics and other supporting documentation. |
| [`nix`](nix) | Nix | Nix flakes | Development shells, component packages, the integrated local stack, and Debian/Ubuntu agent package builders. |
| [`scripts`](scripts) | Tooling | Shell | Database setup helpers and Git hooks. |
| [`.github/workflows`](.github/workflows) | CI | GitHub Actions | Component checks, package smoke tests, release publishing, and dashboard deployment. |

## Maintainers

- **Agent** — @FW-Nagorko
- **Server** — @kox13
- **Dashboard** — @patryk-przybysz

## Development Setup

### 1. Initial Requirements

- **Git**
- **Make**
- Component-specific toolchains — see [`sources/agent/README.md`](sources/agent/README.md), [`sources/server/README.md`](sources/server/README.md) and [`sources/dashboard/README.md`](sources/dashboard/README.md)

### 2. Clone the Repository

```bash
git clone https://github.com/monvit/volta.git
cd volta
```

### 3. Run a Component

Follow the dedicated setup steps in the component READMEs:

- [Agent](sources/agent/README.md)
- [Server](sources/server/README.md)
- [Dashboard](sources/dashboard/README.md)

The server can optionally persist metrics to TimescaleDB. See the [Database section](sources/server/README.md#database-timescaledb) for local and Docker setups.

### Nix workflow (optional)

The repository flake provides component development shells and packages. With
Nix flakes enabled, run from the repository root:

```bash
nix develop .#agent       # Agent toolchain and dependencies
nix develop .#server      # Go/protobuf development tools
nix develop .#dashboard   # Node.js and Vite+ tools
nix run .#stack           # Local stack: database, migrator, server, agent, dashboard
```

The Debian and Ubuntu agent packages are built in Docker containers to use
the target distribution's toolchain and shared libraries:

```bash
nix run .#build-agent-deb
nix run .#build-agent-ubuntu
```

Docker and an accessible daemon are required for these package builders. Their output locations and alternate build options are documented in [`nix/packages`](nix/packages).

### 4. Git Hooks (Optional)

```bash
make hooks
```

## Continuous Integration

Component CI runs on relevant changes; see [`.github/workflows`](.github/workflows).
The [agent package workflow](.github/workflows/agent_packages.yml) additionally
builds and installs the Debian and Ubuntu packages in systemd containers on
pushes and pull requests. Successful pushes to `main` publish both packages as
assets on a commit-specific GitHub Release.

## License

Volta is licensed under the [Apache License 2.0](LICENSE).
