# ADR-0001: Technology Evaluation Baseline

- Status: Superseded by ADR-0002; persistence binding sub-decision remains valid
- Date: 2026-11-27
- Decision owner: MADH V1.0 engineering
- Persistence sub-decision: Accepted after the S1 SQLite binding spike

## Context

MADH V1.0 is a Windows-first local service plus desktop management application.
It must support resilient local persistence, streaming collaboration events,
multi-process Agent adapters, deterministic budget enforcement, an
out-of-process plugin model, and packaging without mandatory paid cloud
services.

The legacy Python/Flask/PySide6 stack is deprecated and is not a baseline.

The current machine has working Node.js 24, pnpm, VS Code, WebView2, Git,
CMake, GCC, Java, Python, Docker CLI, SQLite, PostgreSQL, and MySQL client
tools. It has no verified Rust, MSVC build tools, Go, or .NET SDK. The registry
entry for Visual Studio 2026 is stale/incomplete.

## Decision

Use the following **provisional vertical-slice stack**:

- Monorepo: pnpm workspaces and TypeScript.
- Desktop shell: Electron 45.x with hardened renderer configuration.
- UI: React 19.x + Vite 8.x.
- Local service: Node.js 24 + Fastify 5.x, bound to loopback only.
- Persistence: SQLite in WAL mode behind a repository interface.
- Persistence binding: `better-sqlite3` 13.2.0. It passed Node ABI 137 and
  Electron ABI 150, reported SQLite 3.54.1 consistently, and has a stable
  documented API. `node:sqlite` remained a release candidate and reported
  different host/Electron SQLite versions.
- Live events: Server-Sent Events with `Last-Event-ID` replay for the first
  slice; add WebSocket only if bidirectional requirements prove necessary.
- Tests: Node test runner or Vitest for units, real process integration tests,
  and Playwright only where UI behavior requires it.
- Packaging: defer final installer choice until S1 build measurement; evaluate
  electron-builder NSIS/portable output first.

This is not yet a permanent acceptance of Electron. The vertical slice must
validate the security, resource, persistence, and packaging assumptions.

## Candidate Comparison

Scores are 1 (poor) to 5 (strong).

| Criterion | Weight | Electron + React + Node | Tauri + React + Rust | .NET 10 + WPF/Avalonia |
| --- | ---: | ---: | ---: | ---: |
| Product fit for rich collaboration UI | 20% | 5 | 5 | 4 |
| Security/isolation options | 15% | 3 | 5 | 4 |
| Windows compatibility | 15% | 5 | 4 | 5 |
| Idle resource efficiency | 15% | 2 | 5 | 4 |
| Toolchain readiness on this machine | 10% | 5 | 1 | 1 |
| Ecosystem and adapter/plugin support | 10% | 5 | 4 | 5 |
| License clarity | 5% | 5 | 5 | 5 |
| Build/packaging and maintenance cost | 10% | 4 | 3 | 3 |
| Weighted result | 100% | **4.15** | **4.15** | **3.90** |

The numeric result is a planning aid, not a substitute for measurement. Tauri
has the better security/resource profile but currently requires a system-level
Rust/MSVC prerequisite path. Electron has the ready toolchain and strongest
ecosystem fit but must demonstrate that hardening and resource controls are
acceptable.

## Evidence

- Electron security guidance requires current Electron, context isolation,
  sandboxing, restrictive CSP, navigation/window limits, IPC sender validation,
  and avoidance of `file://` for local application pages.
- Tauri's security model isolates the system WebView behind explicit
  capabilities and IPC, and uses the OS-managed WebView; its official Windows
  prerequisites require Rust and Microsoft C++ Build Tools, which are not
  currently present.
- Microsoft documents .NET 10 as LTS through November 2028. The machine has
  runtimes but no SDK.
- Node 24's built-in SQLite API works, but its documentation currently labels
  it as release candidate.
- SQLite WAL supports concurrent readers and one writer, with explicit
  checkpoint and durability tradeoffs. A patched SQLite version is required.
- WebView2 Runtime 158 is installed, making both Tauri and Electron rendering
  feasible on this machine once their other prerequisites are satisfied.

## Veto Conditions for Electron Baseline

Reject or revise this provisional choice if S1 finds any of the following:

- the hardened shell cannot meet idle memory or startup-time targets;
- a secure custom protocol and renderer sandbox cannot be made to work;
- SSE reconnect/replay is unreliable;
- the SQLite binding cannot pass ABI, crash, or concurrency tests;
- packaging cannot be reproduced without leaking development paths;
- dependency/license audit exposes unresolved high-risk terms.

## Fallback

If Electron fails a veto condition, re-run the vertical slice with Tauri after
obtaining approval for its build prerequisites. A .NET/Avalonia fallback
requires a project-local SDK and equivalent UI/packaging spike.

## Consequences

- One language dominates application, service, tests, and contracts.
- Frontend and backend can share generated schemas without sharing runtime
  state.
- Renderer security must be treated as a first-class engineering concern.
- The local service remains a separate process and authoritative policy plane.
- Final technology status requires ADR-0002 after S1 measurements.

## S1 Persistence Spike Result

The binding decision is accepted. The reproducible experiment is retained under
`experiments/sqlite-binding`; the accepted stack is recorded in ADR-0002. The
overall Electron stack remains provisional until the remaining S1 security,
event, UI, build, and resource gates pass.
