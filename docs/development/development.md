# MADH V1.0 Development Guide

## 1. Prerequisites

- Windows 11 for the current desktop target
- Node.js 24+
- pnpm 11+
- .NET SDK 10 for the Windows AppContainer sandbox runner

The repository pins its package manager and exact dependency versions.

## 2. Repository Setup

```powershell
cd <repository-root>
pnpm install
```

The project `.npmrc` enforces engine and peer-dependency policy. pnpm uses the
developer's normal package store; no global npm/pnpm configuration change is
required for the project.

Electron 45 exposes an explicit runtime installer rather than a package
postinstall. If the binary is missing:

```powershell
$env:ELECTRON_CACHE='<repository-root>\.cache\electron'
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
pnpm --filter @madh/desktop exec install-electron
```

## 3. Commands

```powershell
pnpm build          # contracts, core, renderer, Electron main
pnpm build:sandbox  # publish the self-contained Windows sandbox runner
pnpm dev            # build and launch desktop
pnpm check          # TypeScript checks + workspace invariants
pnpm test           # unit/integration/process tests
pnpm verify:ui      # launch Electron, inspect UI, capture screenshot
pnpm package:probe  # build unpacked app and launch packaged UI
pnpm audit:prod     # production vulnerability audit
pnpm run generate:sbom
```

Raw measurements:

```powershell
node scripts/measure-s1.mjs
```

Run real S2 discovery against configured descriptors:

```powershell
pnpm build
node scripts/run-s2-discovery.mjs
```

Agent descriptors are runtime data, not source. Their default location is:

`<user-data-root>\runtime\config\agent-descriptors.json`

The script performs no model inference. It records its raw result under
`artifacts/s2-agent-discovery.json`.

## 4. Workspace Layout

```text
apps/desktop/        Electron shell and React UI
services/core/       Local Fastify service and SQLite persistence
packages/contracts/  Shared versioned API/event schemas
experiments/         Non-shipping spikes
tests/               Cross-package bootstrap and S1 verification
scripts/             Build, measurement, packaging, UI verification
docs/api/            Public API contracts
docs/decisions/      ADRs
docs/development/    Developer documentation
```

## 5. Runtime Data

Development and automated verification use explicit temporary
`MADH_USER_DATA_DIR` values. The normal Windows default uses a preferred
D-drive data root when available, with a LocalAppData fallback.

Never commit runtime data, databases, WAL files, logs, tokens, screenshots from
private sessions, or Agent output.

## 6. Testing Rules

- Service security and persistence tests use real Fastify/SQLite behavior.
- SSE tests use a real loopback listener.
- Supervisor tests spawn the real core process and verify health, shutdown, and
  parent-death cleanup.
- UI verification uses the real Electron binary and CDP.
- Packaging verification launches the unpacked packaged executable.
- Mocking a core security or persistence path is not acceptable as S1 evidence.

## 7. Adding an API

1. Add/version the request and response schema in `packages/contracts`.
2. Write a failing integration test for auth, host/origin policy, validation,
   and failure behavior.
3. Implement the service route using explicit dependencies.
4. Add the client path and UI state.
5. Update `docs/api/core-api-v1.md`.
6. Run the complete `pnpm check`, `pnpm test`, `pnpm build`, and relevant UI
   verification.

## 8. Packaging

`scripts/package-s1.mjs`:

- builds all workspaces;
- stages a production core deployment with pnpm;
- packages Electron using the installed, hash-controlled local distribution;
- emits `artifacts/package/win-unpacked/MADH.exe`.

The S1 probe is unsigned and uses the default Electron icon. Both are explicit
pre-release gaps, not completed release features.
