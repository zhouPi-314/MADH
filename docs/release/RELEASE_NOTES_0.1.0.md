# MADH 0.1.0 Release Notes

Date: 2026-11-29
Channel: Internal release candidate

## Included

- Electron desktop shell and authenticated loopback service.
- SQLite WAL event log, replay, and SSE updates.
- Agent registry, environment capability registry, roles, and task DAG.
- Collaboration workspace with real user/system/verified Agent messages.
- Budget controller, resource monitoring, DPAPI credential storage.
- Budgeted Agent execution, cancellation propagation, timeout handling, and
  HMAC-signed evidence.
- Optimistic task concurrency and verified execution evidence gates.
- Centralized, voting, predictive-fallback, and adaptive decision strategies.
- Ecosystem Hub with a constrained declarative plugin runtime and example.
- Verified backup/restore with startup-time application and rollback copy.
- English and Simplified Chinese UI with persistent light/dark themes.

## Artifacts

Generated locally under `artifacts/package`:

- `win-unpacked/MADH.exe`
- `MADH Setup 0.1.0.exe`
- Installer block map

Security metadata:

- `artifacts/madh-sbom.cdx.json`
- `artifacts/s9-stress.json`
- `artifacts/s9-public-content-scan.json`
- `artifacts/s9-installed-final-dark-zh.png`
- `artifacts/s9-packaged-light-en.png`

## Release Status

The installer was installed into an isolated directory, launched successfully,
passed packaged UI/plugin/decision/backup interaction checks, and uninstalled
cleanly. The executable and installer are unsigned because no signing
certificate is available.
