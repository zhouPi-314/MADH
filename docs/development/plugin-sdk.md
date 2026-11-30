# MADH Plugin SDK v1

Status: S8 declarative runtime

## Security Model

S8 intentionally does not load third-party executable JavaScript, native code,
or arbitrary commands. A manifest may select only a MADH-owned declarative
handler. This keeps the permission, budget, and audit controls enforceable:

- installation requires a trusted catalog entry;
- the catalog package digest must match the canonical manifest hash;
- all declared permissions require explicit local approval;
- invocation requires `enabled` state;
- every invocation reserves and authorizes budget before rendering;
- output is bounded and returned to the authenticated local API;
- plugin events use the durable audit log;
- uninstall removes version files but preserves `plugins/data/<plugin_id>`.

Executable third-party plugins remain out of scope until a real OS sandbox and
permission broker are implemented and tested.

## Manifest

Required fields are defined by `PluginManifestSchema`:

```text
schemaVersion, id, name, version, publisher, description, source,
homepage, repository, license, licenseUrl, supportedPlatforms,
compatibility, dependencies, conflicts, capabilities, permissions,
entrypoint
```

The v1 entrypoint is:

```json
{
  "kind": "declarative",
  "handler": "markdown-report"
}
```

Supported permission for this handler:

```text
report.content
```

The manifest also declares but does not silently grant `filesystem.read`,
`network`, or `process.spawn`; the current v1 runtime rejects handlers requiring
those capabilities.

## Lifecycle

```text
available
  -> installed
  -> configured
  -> enabled
  -> disabled
  -> update_available
  -> uninstall -> removed from installation registry
```

Updates write the new version to a separate versioned directory before the
registry changes. A failed write leaves the previous version record intact.

## API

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

## Example

`plugins/examples/markdown-report/manifest.json` is kept in sync with the
built-in catalog by an automated test. It has no executable payload and can be
invoked only after permission approval and enablement.

The desktop file input can import a local JSON manifest. Importing a manifest
does not bypass trust checks: source must be `local`, the handler must be
MADH-owned, and only `report.content` is accepted by the v1 runtime.
