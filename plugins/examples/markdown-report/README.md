# Markdown Report Example Plugin

This is the first safe MADH plugin. It is declarative: the manifest selects a
trusted MADH handler and does not execute third-party code.

Lifecycle:

1. install from the trusted built-in catalog;
2. explicitly grant `report.content`;
3. enable;
4. invoke through the budgeted plugin API.

The handler receives structured title, summary, and section content, then emits
bounded Markdown. It has no filesystem, network, process, Agent, or budget
bypass capability. Uninstalling removes plugin files while preserving its data
directory.

The manifest must stay byte-semantically equal to
`services/core/src/plugins/builtin.ts`; an automated test detects schema drift.
