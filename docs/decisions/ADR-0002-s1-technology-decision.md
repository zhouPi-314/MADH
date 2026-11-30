# ADR-0002: S1 Technology Decision

- Status: Accepted for MADH V1.0 foundation
- Date: 2026-11-27
- Supersedes the provisional status of ADR-0001

## Context

S1 required a working vertical slice before finalizing the stack:

- desktop starts and stops the local service;
- service is loopback-only;
- durable event persistence works;
- replayable live events work;
- UI consumes real state;
- build, tests, packaging prerequisite, and resource data are reproducible;
- no mandatory paid dependency is introduced.

## Decision

MADH V1.0 uses:

| Layer | Decision |
| --- | --- |
| Repository | pnpm workspace monorepo |
| Language | TypeScript on Node.js 24 |
| Desktop shell | Electron 45.5.0 |
| UI | React 19.3.1 + Vite 8.4.0 |
| Local service | Fastify 5.12.8 |
| Contracts | Zod 4.6.7 |
| Database | SQLite via `better-sqlite3` 13.2.0 |
| Live events | Server-Sent Events with durable `Last-Event-ID` replay |
| Tests | Vitest, real child-process tests, CDP-driven Electron verification |
| Packaging probe | electron-builder unpacked Windows application |

## Evidence

- All S1 automated tests pass.
- Both development and packaged Electron applications started the core process,
  loaded the UI, reported Live, and produced a visible persisted diagnostic
  event.
- Five independent runs averaged 840.4 ms startup, 558.88 MB process-tree idle
  RSS, 2.12 ms health latency, and 26.2 ms event-to-UI latency.
- Production dependency audit reports no advisories.
- `better-sqlite3` passed Node ABI 137 and Electron ABI 150 with SQLite 3.54.1.
- No development absolute path or test bootstrap token was found in packaged
  resources.

## Rejected Alternatives

### Tauri

Tauri remains the strongest alternative on resource efficiency and WebView
isolation. It is not selected for S1 because Rust and Microsoft C++ build tools
were absent, and installing those system-level prerequisites was outside the
approved automatic scope. Revisit if Electron resource or security thresholds
fail.

### .NET + WPF/Avalonia

.NET 10 is an LTS platform through November 2028, but only .NET 8 runtimes were
present and no SDK was installed. The Visual Studio registry entry was stale.
This option requires a new SDK/UI/packaging spike.

### Python + Flask/PySide6

This is the deprecated legacy stack. It is rejected because V1.0 must not
inherit the old architecture and because the legacy repository lacked a
reproducible dependency lock.

## Veto and Revisit Conditions

Re-open this ADR if any condition occurs:

- idle process-tree RSS exceeds 650 MB in the S1-scale build;
- startup exceeds 1.5 seconds on this machine class;
- an Electron security update requires a breaking architecture change;
- the local service cannot stay isolated under the future plugin/tool model;
- packaging cannot become signed and reproducible;
- Tauri prerequisites become available without a system-change blocker and
  measured resource savings justify migration.

## Consequences

- One language family simplifies contracts, testing, and adapter development.
- Electron requires continuous Chromium update discipline and renderer
  hardening.
- The renderer remains unprivileged and depends on the local service.
- SQLite/native module compatibility must be retested on every Electron major.
- The public release remains blocked on license, signing, icon, secure secret
  storage, plugin isolation, and S9 quality gates.
