# MADH 0.1.0 Known Issues

Status: internal unsigned release candidate

## Release Blockers

- **Code signing:** no Windows Authenticode certificate is configured. The
  installer is intentionally unsigned and must not be presented as a trusted
  public release.
- **Project license:** the repository remains `UNLICENSED` pending dependency,
  asset, trademark, and distribution review.
- **External Agent callability:** no authenticated external vendor credential is
  available on this host. Real vendor execution is not claimed.

## Deliberate Product Boundaries

- Arbitrary third-party plugin code, filesystem/network/process plugin
  permissions, and marketplace downloads are disabled. S8 is a declarative
  runtime.
- Predictive decisions use the deterministic baseline because no validated
  trained model or sufficiently large outcome dataset exists.
- Restore applies on the next clean launch; there is no hot database replacement.
- Installer auto-update is not configured.

## Operational Limitations

- The development machine is Windows-specific. macOS/Linux packaging is not
  included in this release candidate.
- CLI Agent execution now uses Windows AppContainer, Low integrity, explicit
  filesystem ACLs, optional Internet capability, and a Job Object. Desktop UI
  automation adapters such as WorkBuddy and Doubao are not yet inside this
  container boundary.
- AppContainer blocks loopback by default; local Agent gateways need a reviewed
  loopback broker or exemption.
- Codex uses its own Windows sandbox through `nativeSandboxStrategy:
  "codex-cli"` rather than the outer AppContainer. This is intentional to avoid
  nested sandbox deadlock; MADH verifies the process result and usage but does
  not independently reimplement Codex's internal sandbox.
- DeepSeek Harness uses `nativeSandboxStrategy: "dsh-headless"` and its own
  read-only/workspace-write sandbox. The original DSH installation remains
  untouched.
- WorkBuddy and Doubao use controlled loopback CDP desktop adapters. They provide
  low-token collaboration activity events but are not OS filesystem sandboxes,
  and their UI token usage remains unknown.
- Pause/resume process-tree control is implemented and verified on Windows only.
- IDE-specific environment adapters remain limited to generic executable/version
  probes.
- Same-Windows-user malware remains outside the loopback server's security
  boundary; installer-level isolated data ACL automation remains future work.
