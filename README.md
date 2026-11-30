<div align="center">

# MADH

### Multi-Agent Development Hub

**Your local control plane for multi-Agent development.**

[![Windows 11](https://img.shields.io/badge/Windows-11-0078D4?logo=windows&logoColor=white&style=flat-square)](https://www.microsoft.com/windows/windows-11)
[![Electron 45.5](https://img.shields.io/badge/Electron-45.5-47848F?logo=electron&logoColor=white&style=flat-square)](https://www.electronjs.org/)
[![React 19.3](https://img.shields.io/badge/React-19.3-61DAFB?logo=react&logoColor=black&style=flat-square)](https://react.dev/)
[![TypeScript 7.0](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org/)

[![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white&style=flat-square)](https://nodejs.org/)
[![pnpm 11](https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white&style=flat-square)](https://pnpm.io/)
[![Fastify 5](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white&style=flat-square)](https://fastify.dev/)
[![SQLite 3.54](https://img.shields.io/badge/SQLite-3.54-003B57?logo=sqlite&logoColor=white&style=flat-square)](https://www.sqlite.org/)
[![Tests](https://img.shields.io/badge/tests-232%20passed-brightgreen?logo=vitest&logoColor=white&style=flat-square)](#quick-start)
[![Status](https://img.shields.io/badge/status-public%20preview-2F81F7?style=flat-square)](#roadmap)

**English** · [简体中文](README.zh-CN.md) · [User Guide](docs/user-guide.md) · [Architecture](docs/development/architecture.md) · [Known Issues](docs/release/KNOWN_ISSUES.md)

</div>

MADH (Multi-Agent Development Hub) is a Windows-first desktop and local-service
platform for discovering, organizing, and supervising AI development Agents.
It is designed to let different Agent products work inside one user-controlled
environment without hard-coding a vendor list into the product.


## Why MADH

Modern development teams increasingly use several Agents, CLIs, MCP servers,
Skills, and local models. Those tools usually have separate sessions, separate
permissions, separate histories, and no shared understanding of task state,
resource pressure, or cost.

MADH is being built to provide a local source of truth across those tools:

- one place to discover and manage compatible Agent instances;
- user-defined roles and collaboration relationships instead of vendor-bound
  roles;
- real multi-Agent task assignment, handoff, review, and user intervention;
- local deterministic token and concurrency budgets;
- environment-aware scheduling with explicit resource safeguards;
- an auditable policy plane for tools, plugins, and high-risk actions;
- a desktop collaboration workspace backed by real events and durable state.

## Product Principles

1. **Agent-neutral by design.** Any compatible Agent can be registered through
   an official API, SDK, CLI, or MCP integration. UI automation is a documented
   fallback, never the assumed default.
2. **Roles are yours.** Agent instances, roles, capabilities, and collaboration
   edges are separate concepts.
3. **Local-first and budget-aware.** Core operation does not require a paid
   cloud service. Unknown token or cost data stays visibly unknown.
4. **Control before execution.** Permissions, budgets, and approvals are
   enforced by ordinary local software, not by the Agent being supervised.
5. **Evidence over claims.** Task completion includes tests, review, and
   acceptance evidence rather than an Agent's self-report.
6. **Configurable local storage.** Large developer data and toolboxes can use a
   preferred data root, while installation paths remain user-selectable.

## Roadmap

| Area | User value | Status |
| --- | --- | --- |
| Secure desktop + local service foundation | Start and stop a local control plane from a desktop shell | Implemented in S1 |
| Durable event stream | Persist, replay, and live-render local service events | Implemented in S1 |
| Agent discovery and registration | Detect actual clients, executables, authentication, and callable capability without guessing | S2 vertical slice; real callability depends on a valid user credential |
| Environment Center | Read-only registry for installed runtimes, tools, databases, containers, PATH conflicts, and planner capabilities | S3 vertical slice; IDE-specific adapters open |
| Tasks and dependency graph | Workspace-bound projects, dependencies, legal state transitions, optimistic concurrency, acceptance gates, weighted progress, explainable recommendations, and manual assignment | S4 vertical slice; executor-backed review evidence verified |
| Intelligent Collaboration Center | Evidence-backed messages, handoffs, blockers, interventions, cancellation confirmation, and Agent/task relationships | S5 vertical slice; active Windows process trees support real suspend/resume and cancellation |
| Deterministic budgets | Enforce token, call, retry, concurrency, time, and cost limits locally | S6 core/API/UI and durable ledger implemented |
| Windows AppContainer CLI sandbox | Workspace/config ACLs, network capability, Low integrity, and Job Object containment | Implemented for headless CLI Agents |
| Decision strategies | Compare centralized, bounded voting, honest predictive fallback, and adaptive policies with replayable audit trails and human override | Implemented in S7 |
| Ecosystem Hub | Verified declarative plugins with explicit permission approval, budgeted invocation, update, rollback-safe installation, and data-preserving uninstall | Implemented in S8 |
| Release hardening | Installer, backup/restore, pressure/security testing, SBOM, and installed/uninstalled UI verification | Internal S9 RC; installer signing remains open |

![MADH desktop foundation](docs/assets/s1-foundation.png)

*A real local build of the hardened Electron shell, loopback service, and
durable event stream. Planned areas remain visibly marked as roadmap.*

## Intended Workflow

```mermaid
flowchart LR
    User[User] --> Desktop[Desktop workspace]
    Desktop --> Core[Local MADH service]
    Core --> Agents[Agent adapters]
    Core --> Tools[Tools / MCP / Skills]
    Core --> Budget[Deterministic policy and budget plane]
    Core --> Store[Local durable state]
    Agents --> Collaboration[Collaboration events]
    Collaboration --> Desktop
```

## Quick Start

Requirements for the current development preview:

- Windows 11
- Node.js 24 or later
- pnpm 11 or later

Install dependencies from the repository root:

```powershell
pnpm install
```

Build and launch the development preview:

```powershell
pnpm build
pnpm dev
```

Run the automated checks:

```powershell
pnpm check
pnpm test
pnpm verify:ui
```

The desktop interface supports English and Simplified Chinese, plus persistent
light and dark themes. It follows the operating-system language and color
preference on first launch.

No production installer or supported release exists yet.

## Project Documentation

- [User guide](docs/user-guide.md)
- [Release notes](docs/release/RELEASE_NOTES_0.1.0.md)
- [Known issues](docs/release/KNOWN_ISSUES.md)
- Product and engineering baseline:
  [`docs/reference/spec-v1.0`](docs/reference/spec-v1.0)
- Architecture decisions:
  [`docs/decisions`](docs/decisions)
- Development documentation:
  [`docs/development`](docs/development)
- API contracts and implementation notes:
  [`docs/api`](docs/api)

## Security and Privacy

MADH is intended to run without exposing its service to the network by default.
The first security baseline requires loopback binding, a random local session,
strict origin and host checks, no renderer Node.js access, no remote navigation,
explicit permission boundaries, and local-only secret storage.

Do not submit private Agent sessions, cookies, tokens, user databases, or logs
to public issues. A sanitized diagnostic process will be documented separately.

## Contributing

The project is not accepting public contributions during initial development.
Contribution and security-reporting guidance will be published after the
license decision and release boundary are established.

## License

The repository is publicly viewable for technical preview purposes and is marked
`UNLICENSED`. Public access does not grant permission to redistribute the source
or bundled assets.
