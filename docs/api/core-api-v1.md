# Core API v1

Status: S1-S5 APIs plus the S6 deterministic budget/resource foundation
Default bind: `127.0.0.1` only
Schema version: `1.0`

## 1. Launch and Authentication

The desktop supervisor:

1. Generates a random 32-byte bootstrap token.
2. Starts the core process with a loopback-only port and isolated data/UI paths.
3. Reads one JSON ready line from stdout.
4. Loads `/bootstrap?token=<one-time-token>` in the desktop window.
5. The service consumes the token, sets an `HttpOnly; SameSite=Strict` session
   cookie, and redirects to `/`.

Authenticated routes require this session cookie. Mutation routes additionally
require:

```http
Origin: http://127.0.0.1:<port>
X-MADH-Request: 1
```

Only Host `127.0.0.1[:port]` is accepted.

## 2. Health

```http
GET /api/v1/health
```

No session is required. Response:

```json
{
  "status": "ok",
  "service": "madh-core",
  "schemaVersion": "1.0",
  "version": "0.1.0",
  "uptimeSeconds": 1,
  "database": {
    "journalMode": "wal",
    "sqliteVersion": "3.54.1"
  },
  "eventCount": 1
}
```

The health response intentionally contains no paths, tokens, model data, or
Agent details.

## 3. Status

```http
GET /api/v1/status
```

Requires a valid session. Returns service identity, uptime, event count, WAL
mode, and SQLite version.

## 4. Event Replay

```http
GET /api/v1/events?after=<event-id>&limit=<1..500>
```

Requires a valid session. `after` is exclusive. Events are returned in ascending
ID order.

Response:

```json
{
  "events": [],
  "latestId": 0
}
```

## 5. Event Stream

```http
GET /api/v1/events/stream
Last-Event-ID: 42
```

The query form `?after=42` is accepted for an initial connection. When both are
present, `Last-Event-ID` is preferred.

Response media type:

```text
text/event-stream
```

Example:

```text
retry: 1500

id: 43
event: diagnostic.ping
data: {"eventId":43,...}

: heartbeat
```

The stream:

1. Subscribes to live events.
2. Replays persisted events after the cursor.
3. Emits queued live events in ID order.
4. Suppresses duplicate IDs.
5. Emits unnamed heartbeat comments.

## 6. Diagnostic Mutation

```http
POST /api/v1/diagnostics/ping
Content-Type: application/json
```

Body:

```json
{
  "message": "Foundation connectivity check",
  "correlationId": "optional-call-specific-id"
}
```

Response: `201` with the persisted `EventEnvelope`.

This operation performs no model call and records evidence that the local
policy/event path is live.

## 7. Shutdown

```http
POST /api/v1/shutdown
```

Requires a valid session and same-origin mutation headers. Returns `202` and
requests graceful service shutdown.

## 8. Agent Registry

All Agent registry endpoints require the local session.

```text
GET  /api/v1/agents
GET  /api/v1/agents/:agentId
POST /api/v1/agents/discover
```

Discovery loads `config/agent-descriptors.json` under the selected data
directory. It runs only configured low-risk file/version/login-status/protocol
probes and records the evidence. It never submits a model prompt.

Agent verification levels are:

```text
discovered < executable < authenticated < callable
```

A callable result requires protocol evidence and either authenticated or
explicitly-not-required authentication. HTTP reachability alone remains
`discovered`.

## 9. Roles

```text
GET  /api/v1/roles
POST /api/v1/roles
GET  /api/v1/role-bindings
POST /api/v1/role-bindings
```

Roles and bindings are separate from Agent records. Role mutation and discovery
POST routes use the same-origin mutation guard.

## 10. Development Environment Registry

All environment endpoints require the local session.

```text
GET  /api/v1/environment
GET  /api/v1/environment/capabilities
GET  /api/v1/environment/report
POST /api/v1/environment/discover
```

Discovery merges the provider-neutral built-in command catalog with optional
user descriptors from `config/environment-probes.json`. User descriptors replace
built-ins by stable ID. Set `includeDefaults: false` to run a custom-only scan.

Each tool record distinguishes:

```text
installed
executable
version recognized
version compatibility (true / false / unknown)
actual runnable state (true / false / unknown)
```

The record includes every distinct PATH candidate, selected executable, version,
architecture when a PE header is available, duration, diagnostics, evidence, and
planner capabilities. A missing smoke test leaves `runnable` as `null`; version
execution alone is never reported as full runnable validation.

The report endpoint returns the complete snapshot as a JSON attachment.

## 11. Projects and Task Graph

All project and task routes require the local session. Mutations also require
the same-origin guard.

```text
GET   /api/v1/projects
POST  /api/v1/projects
GET   /api/v1/projects/:projectId/snapshot
POST  /api/v1/projects/:projectId/tasks
PATCH /api/v1/projects/:projectId/tasks/:taskId
PUT   /api/v1/projects/:projectId/tasks/:taskId/dependencies
POST  /api/v1/projects/:projectId/tasks/:taskId/transition
POST  /api/v1/projects/:projectId/tasks/:taskId/assignment
```

Project creation requires an existing absolute `workspaceRoot` directory:

```json
{
  "name": "Example project",
  "description": "",
  "workspaceRoot": "D:\\projects\\example"
}
```

The service canonicalizes the directory before persistence. Relative, missing,
and non-directory paths return `400 invalid_workspace`. A project without a
workspace root cannot execute Agent work.

Task statuses are:

```text
draft, planned, ready, assigned, running, blocked, review,
completed, failed, cancelled, skipped
```

The service enforces the S4 transition table. A task can become `ready` only
after every prerequisite is `completed`. Completion requires completion `1`,
at least one acceptance gate, every gate `passed` with evidence, and an
approved review. Completed, cancelled, and skipped tasks are terminal.

Dependencies are replaced per task through `dependsOnTaskIds`. The complete
proposed project graph is cycle-checked before any edge is persisted. A cycle
returns `409 dependency_cycle` and leaves the previous graph unchanged.

Project snapshots return:

```json
{
  "project": {},
  "tasks": [],
  "dependencies": [],
  "progress": {
    "completion": 0,
    "known": true,
    "totalWeight": 0,
    "completedWeight": 0
  },
  "scheduledTasks": [],
  "invalidDependencies": [],
  "generatedAt": "2026-11-28T00:00:00.000Z"
}
```

Weighted progress excludes cancelled and skipped tasks. Scheduling considers
only dependency-ready tasks. Required capabilities may be satisfied by a
verified Agent capability or supported environment capability; offline Agents
are excluded. Each recommendation includes a deterministic score and reasons.
Manual assignment records the selected Agent, `manual` source, and a required
reason.

## 12. Collaboration Center

All collaboration routes require the local session. Mutations require the
same-origin guard.

```text
GET  /api/v1/projects/:projectId/collaboration
POST /api/v1/projects/:projectId/messages
POST /api/v1/projects/:projectId/handoffs
POST /api/v1/projects/:projectId/interventions
```

The snapshot projects recent durable events into typed messages:

- `user`: messages explicitly authored through the local user endpoint;
- `agent`: messages carrying an adapter-verified Agent identity;
- `system`: task/project/collaboration events with no Agent authorship claim.

Handoff creation records a request only. It does not claim that the destination
Agent accepted the task.

Intervention actions are `pause`, `resume`, and `cancel`. Pause and resume are
delivered to the active executor before the task moves `running -> blocked` or
`blocked -> running`. The Windows process adapter suspends and resumes the
complete process tree. It does not report a pause merely because the task status
changed. Without an executor, unsupported control, or acknowledgement, the
response is `409 control_unconfirmed`, task state is unchanged, and a warning
event records the delivery result.

Cancellation is applied only after an executor acknowledges delivery and is
reported as `409 cancellation_unconfirmed` otherwise. Service shutdown cancels
all active executors before closing the database.

## 13. Deterministic Budget and Resource Foundation

```text
GET  /api/v1/budget
POST /api/v1/budget/policy
POST /api/v1/budget/reservations
POST /api/v1/budget/reservations/:reservationId/authorize
POST /api/v1/budget/reservations/:reservationId/settle
POST /api/v1/budget/reservations/:reservationId/release
```

The budget summary separates actual, estimated, reserved, and unavailable usage.
Hard checks cover total/input/output tokens, per-call tokens, calls, retries,
concurrency, duration, and cost. Rejections happen before authorization and
produce `budget.rejected` audit events.

Resource snapshots use Node OS metrics. Missing GPU providers report
`gpu.available: false` rather than guessed hardware information.

Budget state and resource samples persist in SQLite. Resource history keeps the
latest 1,000 samples. A GPU provider is queried through `nvidia-smi` with a
bounded timeout when available; otherwise VRAM remains explicitly unknown.

## 14. Decision Strategies

```text
GET  /api/v1/decisions
POST /api/v1/decisions
GET  /api/v1/decisions/:decisionId
POST /api/v1/decisions/:decisionId/override
```

Decision strategies are `centralized`, `voting`, `predictive`, and `adaptive`.
Every request records candidates, evidence scores, risk, known or unknown cost
and duration, constraints, submitted votes, the requested strategy, the
effective strategy, strategy version, metrics, dissent, result, and rationale.

- Centralized selection uses the deterministic explanatory rule baseline.
- Voting uses confidence-weighted votes from the latest allowed round.
  Duplicate Agent votes in one round are rejected; ties use baseline score and
  candidate ID.
- Predictive mode is explicitly `untrained` until a validated offline model
  exists, so it degrades to the deterministic baseline rather than inventing a
  prediction.
- Adaptive mode routes high-risk decisions to centralized authority and
  multi-Agent decisions to bounded voting.

Human override requires a reason, may select `null` or an existing candidate,
and preserves the original machine result. A second override is rejected.
`decision.created` and `decision.overridden` events make the record replayable.

## 15. Agent Execution

```text
GET  /api/v1/projects/:projectId/tasks/:taskId/executions
POST /api/v1/projects/:projectId/tasks/:taskId/executions
```

Execution is available only for a task assigned to a callable Agent that has a
registered execution adapter and enabled role bindings covering the task's
`permissionScope`. CLI process execution additionally requires
`process.spawn`. A missing scope, role binding, or grant fails closed before
budget reservation.

The default CLI process adapter is configured by the matching Agent descriptor:

```json
{
  "execution": {
    "args": [],
    "credentialEnvironment": {
      "PROVIDER_API_KEY": "provider.api-key"
    },
    "timeoutMs": 300000,
    "cwd": "packages\\service",
    "nativeSandboxStrategy": "codex-cli",
    "readOnlyPaths": ["C:\\Users\\user\\.codex"],
    "readWritePaths": []
  }
}
```

The instruction is sent through child-process standard input, never interpolated
into a PowerShell command. Credential values are read from DPAPI-backed storage
only at invocation time. Missing credentials fail before process startup. Agent
processes receive a restricted environment allowlist rather than MADH bootstrap
variables or Electron runtime controls. Descriptor `cwd` may be relative to the
project workspace or absolute only when it remains inside that workspace;
escapes fail with `workspace_escape`.

CLI execution is launched through the Windows AppContainer sandbox runner.
Task permissions determine its OS sandbox:

- `workspace.read` grants read/execute access to the project workspace;
- `workspace.write` upgrades that workspace grant to read/write;
- `filesystem.read` grants descriptor `readOnlyPaths`;
- `filesystem.write` grants descriptor `readWritePaths`;
- `network.access` adds the `internetClient` AppContainer capability;
- every CLI execution also requires `process.spawn`.

The sandbox uses a Low-integrity token, a kill-on-close Job Object, a unique
AppContainer profile, and removes temporary ACL grants after the process tree
stops.

`nativeSandboxStrategy` selects a vendor-provided OS sandbox instead of the
outer AppContainer. Supported values are `codex-cli` and `dsh-headless`.
They map MADH workspace permissions to the vendor's `read-only` /
`workspace-write` sandbox modes while MADH continues to enforce budgets and
lifecycle control. DSH JSONL and Codex JSONL are parsed into final text and
actual token usage.

Desktop Agent descriptors may set `desktopUiProfile` to `workbuddy` or
`doubao`. Their executor interacts only with the expected local application
page, returns final response text, and publishes `collaboration.agent_activity`
events for application-ready, input, submission, waiting, and completion phases.
UI-provided token usage is reported as `unavailable`.

Execution order is fixed:

1. verify task revision, assignment, Agent callability, and adapter;
2. reserve and authorize a budget call;
3. transition the task to `running`;
4. invoke the adapter with an abort signal;
5. settle actual, estimated, or unavailable usage;
6. retain signed evidence and move successful work to `review`.

On startup, any execution still persisted as `running` is marked failed with
`service_interrupted`, a running task is moved to `failed`, and an
`execution.interrupted` audit event is emitted.

Successful execution creates a verified Agent message and an HMAC-SHA256
evidence envelope covering execution identity, Agent/adapter, budget call,
task revision, timestamps, instruction digest, output digest, usage, artifacts,
and test results. Acceptance evidence beginning with `execution:` is accepted
only after the stored signature and task/project binding verify.

Cancellation aborts the adapter and is acknowledged only after it stops.
Timeout produces `execution_timeout` and a failed task. Missing token or cost
data remains `unavailable`.

## 16. Plugins and Ecosystem Hub

```text
GET    /api/v1/plugins
GET    /api/v1/plugins/catalog
POST   /api/v1/plugins/import
POST   /api/v1/plugins/:pluginId/install
POST   /api/v1/plugins/:pluginId/permissions
POST   /api/v1/plugins/:pluginId/enable
POST   /api/v1/plugins/:pluginId/disable
POST   /api/v1/plugins/:pluginId/update
DELETE /api/v1/plugins/:pluginId
POST   /api/v1/plugins/:pluginId/invoke
```

S8 uses a constrained declarative runtime. The trusted catalog currently
contains the `plugin.markdown-report` example. The manifest declares source,
license, compatibility, capabilities, permissions, dependencies, conflicts, and
a MADH-owned handler identifier.

`POST /plugins/import` accepts a complete local manifest after the user chooses
it through the desktop file input. The runtime still accepts only the
MADH-owned declarative handler and `report.content`; imported manifests cannot
load arbitrary executable code or grant filesystem, network, or process access.

Installation writes `manifest.json` into a versioned folder below the local data
root and records a canonical SHA-256 package digest. Permission approval and
enablement are separate actions. Only an enabled plugin may invoke its handler.
Every invocation reserves and authorizes budget before rendering, settles
estimated token usage afterward, bounds output to 64 KiB, and publishes audit
events.

Uninstall removes version files but preserves `plugins/data/<pluginId>`.
Updates write the new version before changing the registry; a failed write
leaves the previous installation record intact.

Arbitrary third-party JavaScript, native libraries, and process plugins are not
loaded. They remain disabled until an OS-level sandbox and permission broker
are implemented and verified.

## 17. Backup and Restore

```text
GET  /api/v1/backups
POST /api/v1/backups
GET  /api/v1/backups/:backupId/verify
POST /api/v1/backups/:backupId/restore
```

Backup creation uses SQLite's online backup API into a private staging folder,
hashes the completed database, copies plugin data, runs SQLite
`PRAGMA integrity_check`, and atomically publishes the backup manifest.

Restore requests schedule replacement for the next core startup. This avoids
overwriting an open WAL database. Startup verifies the backup digest and SQLite
integrity before preserving the current database/plugin data in a rollback
folder, replacing the active data, and removing the pending marker. Invalid or
tampered backups fail closed.

## 18. Secure Credentials

```text
GET    /api/v1/credentials
PUT    /api/v1/credentials/:key
DELETE /api/v1/credentials/:key
```

Windows credentials are encrypted with DPAPI CurrentUser before SQLite storage.
The API can list key names and delete keys but never returns secret values.

## 19. Error Shape

```json
{
  "error": {
    "code": "origin_rejected",
    "message": "request origin or mutation marker is invalid"
  }
}
```

Current stable codes include:

- `host_rejected`
- `invalid_bootstrap`
- `unauthorized`
- `origin_rejected`
- `invalid_json`
- `invalid_request`
- `invalid_query`
- `agent_not_found`
- `agent_descriptors_invalid`
- `environment_descriptors_invalid`
- `project_not_found`
- `task_not_found`
- `dependency_cycle`
- `dependency_blocked`
- `invalid_dependency`
- `invalid_transition`
- `assignment_required`
- `acceptance_incomplete`
- `task_hierarchy_cycle`
- `cancellation_unconfirmed`
- `invalid_intervention`
- `revision_conflict`
- `assignment_required`
- `agent_not_callable`
- `executor_unavailable`
- `adapter_failed`
- `execution_timeout`
- `execution_evidence_invalid`
- `reserved_credential_key`
- `decision_not_found`
- `decision_override_conflict`
- `invalid_override_candidate`
- `no_eligible_candidate`
- `invalid_vote`
- `duplicate_vote`
- `votes_required`
- `plugin_not_found`
- `plugin_already_installed`
- `plugin_not_configured`
- `plugin_not_enabled`
- `plugin_permission_invalid`
- `plugin_dependency_missing`
- `plugin_conflict`
- `plugin_update_unavailable`
- `plugin_catalog_integrity`
- `plugin_handler_unsupported`
- `plugin_output_too_large`
- `backup_failed`
- `backup_invalid`
- `backup_restore_rejected`
- `token_limit`
- `per_call_limit`
- `call_limit`
- `retry_limit`
- `concurrency_limit`
- `duration_limit`
- `cost_limit`
- `not_found`

## 20. Event Envelope

All persisted events include:

- `eventId`
- `eventType`
- `schemaVersion`
- `timestamp`
- `correlationId`
- `causationId`
- `taskId`
- `agentInstanceId`
- `roleId`
- `source`
- `severity`
- `payload`
- `traceContext`

JSON payloads are limited to 64 KiB in S1.
