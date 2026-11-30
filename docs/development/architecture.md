# MADH V1.0 Architecture: S1 Foundation

## 1. Process Boundary

```text
Electron main process
  ├─ single-instance lock
  ├─ generates one-time bootstrap token
  ├─ spawns core with a minimal environment
  ├─ owns lifecycle and graceful shutdown
  └─ BrowserWindow
       └─ sandboxed React renderer
            │ same-origin HTTP + SSE
            ▼
MADH core process
  ├─ loopback Fastify API
  ├─ single-use local session
  ├─ event validation and replay
  ├─ SQLite WAL persistence
  └─ serves local UI assets
```

The renderer never receives Node.js access or a shell API. It cannot start
processes, read local files, or bypass the service.

## 2. Modules

### `packages/contracts`

Owns versioned Zod schemas and TypeScript types for event and API boundaries.
It has no Electron, Fastify, or persistence dependency.

### `services/core`

Owns:

- HTTP security hooks;
- local session lifecycle;
- SQLite connection/migration;
- event persistence and replay;
- SSE broker and stream;
- future policy, task, Agent, budget, environment, and plugin services.

It does not know Electron UI internals.

### Environment detection

`services/core/src/environment` owns the read-only environment probe runtime,
descriptor catalog, bounded discovery scheduler, and SQLite registry.

The renderer accesses only the authenticated environment API. It never resolves
PATH entries, launches probes, or reads executable metadata directly.
`EnvironmentProbeDescriptor` and `probeEnvironmentTool()` form the extension
interface for new generic probes; specialized probes return the same
`EnvironmentToolRecord` contract.

### Workspace and execution control

Projects own a canonical `workspaceRoot`. Agent descriptors may select a
relative working directory, but the resolved path must remain inside the
project workspace. Execution fails closed when the project has no workspace.

Enabled role bindings must cover the task permission scope before any budget
reservation. CLI executors additionally require `process.spawn`. The Windows
process adapter suspends, resumes, and terminates the complete process tree;
service shutdown cancels every active executor. On startup, persisted `running`
executions are converted to `failed/service_interrupted` with an audit event.

CLI processes are launched by `MadhSandboxRunner.exe`. The runner creates a
Windows AppContainer profile, applies workspace and descriptor path ACLs mapping
to role permissions, grants Internet capability only for `network.access`,
assigns the child tree to a kill-on-close Job Object, and removes temporary ACL
entries after exit. The Electron installer ships this runner as a separate
resource rather than embedding sandbox code in the renderer.

### Task planning

`services/core/src/tasks` separates pure task rules from storage:

- `state-machine.ts` owns legal transitions and completion gates;
- `graph.ts` owns cycle detection, readiness, ordering, and weighted progress;
- `scheduler.ts` owns capability matching and explainable Agent ranking;
- `registry.ts` owns SQLite project/task/dependency persistence.

Fastify exposes these through authenticated APIs. The renderer receives
snapshots and never queries SQLite or launches an Agent directly.

### Collaboration projection

`services/core/src/collaboration` maps recent durable events into typed
user/Agent/system messages and graph edges. `cancellation.ts` isolates executor
cancel delivery; task state changes only after explicit acknowledgement. The
event log remains the source of truth for order and reconnect replay.

### Execution evidence

`services/core/src/execution` owns the replaceable `AgentExecutor` interface,
budgeted execution order, abort propagation, process adapter, durable sessions,
and HMAC-signed evidence. Adapters receive instructions through a typed request
and `AbortSignal`; they do not update task state or budget state directly.

### Decision strategies

`services/core/src/decisions` separates pure strategy evaluation from SQLite
history. Centralized, voting, predictive-fallback, and adaptive modes return
metrics and explanations. Human overrides are stored next to the unchanged
machine result, and both creation and override publish durable audit events.

### Plugin runtime

`services/core/src/plugins` owns strict manifest contracts, trusted catalog
integrity, versioned package folders, lifecycle persistence, declarative
handler dispatch, and budget-gated invocation. S8 intentionally does not load
arbitrary third-party code. The only handler is MADH-owned, which makes
permission and budget bypass impossible through a plugin API.

### `apps/desktop`

Owns:

- Electron single-instance and window lifecycle;
- service startup/stop;
- renderer/web permission policy;
- user data root selection;
- desktop presentation and client-side event state.

It does not query SQLite directly.

## 3. Dependency Direction

```text
@madh/desktop ──uses──> @madh/contracts
@madh/core    ──uses──> @madh/contracts
@madh/desktop ──spawns─> @madh/core process
```

No reverse import from core to desktop is allowed.

## 4. Data Directories

S1 path policy:

1. `MADH_USER_DATA_DIR` explicit override;
2. Windows with a D drive: a MADH data directory under the D-drive root;
3. Windows fallback: `%LOCALAPPDATA%\MADH\V1.0`.

Runtime database:

`<user-data-root>\runtime\madh.db`

Electron's own user-data/cache directory is placed under
`<user-data-root>\electron`. Program files, source, generated build output,
dependency stores, and user/runtime data remain separate.

## 5. Persistence

SQLite is the local default. The S1 adapter:

- uses `better-sqlite3`;
- requires SQLite 3.51.3 or newer;
- uses WAL, foreign keys, and `synchronous=FULL`;
- applies numbered migrations in a transaction;
- validates event envelopes before insertion;
- records event payload as JSON text.

The persistence API hides the concrete driver so a future replacement does not
affect domain modules.

## 6. Event Flow

1. A local mutation validates authentication and origin.
2. Request payload is validated by a contract schema.
3. Event is inserted and read back in one transaction.
4. The broker publishes the persisted event.
5. SSE subscribers receive it.
6. Reconnecting clients use `Last-Event-ID`; the service replays durable events
   before continuing live delivery.

## 7. Security Boundary

- Host check: loopback hostname only.
- Session: in-memory random cookie, `HttpOnly`, `SameSite=Strict`.
- Mutation: same-origin plus request marker.
- Renderer: sandbox, context isolation, no Node, no remote navigation.
- Headers: strict CSP, COOP/CORP, no-store, nosniff, frame denial.
- Body and event payload: 64 KiB limits.
- Parent death: service exits instead of becoming orphaned.

## 8. Deferred Boundaries

Future subsystems must attach through explicit interfaces:

- `AgentAdapter`
- `ToolAdapter`
- `Plugin`

They are not to be embedded into the Electron renderer or imported directly by
the desktop UI.
