# MADH 0.1.0 User Guide

**English** | [简体中文](user-guide.zh-CN.md)

## Start

Install with the Windows installer or run from source:

```powershell
pnpm install
pnpm build
pnpm dev
```

The application binds its local service to `127.0.0.1` and opens as an Electron
desktop window. Language and theme follow the operating system on first launch
and can then be changed from the top bar.

## Main Workflow

1. Use **Run safe discovery** in Agent Registry to record local Agent evidence.
2. Use **Environment** to scan available runtimes and tools read-only.
3. Create a project with an existing absolute workspace directory, then create
   a task with an explicit permission scope.
4. Create a role containing the required permissions and bind it to an Agent.
   Assign the callable Agent, then run it from the task card when an execution
   adapter is configured. Successful output enters review with signed evidence.
5. Use **Collaboration** for messages, handoffs, blockers, and interventions.
6. Use **Budget & resources** to set local hard limits and inspect usage.
7. Use **Decisions** for centralized, voting, predictive-fallback, or adaptive
   decisions. A human override preserves the machine result.
8. Use **Ecosystem Hub** to install, authorize, enable, invoke, update, or
   uninstall trusted declarative plugins.
9. Use **Backups** to create verified recovery points. Restore is applied on the
   next application launch and creates a pre-restore rollback copy.

## Data

The preferred Windows data root is configurable through `MADH_USER_DATA_DIR`.
When it is unset, MADH prefers a D-drive data directory when available and
otherwise falls back to Local AppData. Runtime database, backups, plugin data,
and credentials remain outside the installation directory.

## Safety Notes

- Unknown token cost, duration, authentication, or GPU state is not guessed.
- Agent execution fails closed unless enabled role bindings cover the task
  permission scope. CLI execution always also requires `process.spawn`.
- CLI execution runs in a Windows AppContainer. `workspace.read` /
  `workspace.write` control the project directory, `filesystem.read` /
  `filesystem.write` control descriptor-declared external configuration paths,
  and `network.access` controls outbound network capability.
- Pause suspends the complete Windows Agent process tree. If suspension cannot
  be delivered, the task state is not changed to pretend otherwise.
- Plugin installation does not grant execution. Permission approval and
  enablement are separate.
- S8 executes only MADH-owned declarative handlers.
- Restore is delayed until a clean next launch because the SQLite database must
  not be replaced while open.
- The current installer is not code-signed.
- WorkBuddy and Doubao currently require desktop UI automation and therefore
  cannot yet run in the AppContainer CLI boundary.
