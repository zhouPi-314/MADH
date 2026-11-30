# MADH UI Design System

Status: implemented through S8, including English/Chinese UI and light/dark themes.

## Visual direction

MADH uses a light enterprise interface with an ice-blue canvas, white work
surfaces, a single saturated blue primary color, and restrained depth. The
visual language is inspired by the supplied enterprise login reference, but it
does not copy that product's brand, logo, illustration, or page composition.

The verified desktop surface is an operational dashboard. Login-style split
layouts may be introduced for future authentication flows, but they must not
replace the control-plane information architecture.

## Token ownership

`apps/desktop/src/styles.css` is the source of truth and is divided into:

1. primitive tokens: raw color, type, space, radius, shadow, icon, and duration
   values;
2. semantic tokens: purpose-based aliases such as background, surface, text,
   border, primary, success, and danger;
3. component tokens: sidebar, topbar, button, panel, and focus-ring values.

New surfaces must use semantic or component tokens. Raw values belong only in
the primitive layer. The dark theme overrides semantic and component tokens on
`html[data-theme="dark"]`; component CSS must not hard-code a second palette.

User-facing copy is resolved through `apps/desktop/src/i18n.tsx`. English is the
default and fallback language; Simplified Chinese is selectable at runtime.
Language and theme choices persist locally and are applied to `<html lang>` and
`html[data-theme]`.

## Components

- `brand`: original inline SVG MADH glyph; it does not use a vendor logo.
- `nav-item`: 44px desktop target with a persistent selected state and visible
  keyboard focus.
- `hero`: compact product context plus an abstract orbital visual; live counts
  come from application state rather than decorative sample numbers.
- `metric-card`: status, event count, database version, and uptime.
- `agent-card`: provider, kind, version, authentication, health, verification,
  and expandable local evidence.
- `event-panel`: bounded, scrollable live event stream with text plus colored
  severity cues.
- `roadmap-panel`: stage, title, description, and one icon per planned area.
- `decision-panel`: candidate, constraint, vote, replay, metric, dissent, and
  human-override controls.
- `task-execution`: budget estimate, instruction, execution status, usage trust,
  and signed-evidence review entry.
- `ecosystem-panel`: source, license, permission, integrity digest, lifecycle
  actions, and bounded declarative plugin output.

The components remain ordinary React markup; no component framework is required
for this small surface. Future modules should reuse the semantic tokens and
component state patterns before adding a new visual family.

## Icon provenance

- Icon family: Lucide (`lucide-react` 1.82.0), ISC license.
- Upstream: <https://github.com/lucide-icons/lucide>
- Usage: one outline family at 1.8 stroke width and tokenized 16/20/24px sizes.
- Agent identity marks for Codex, DeepSeek Harness, Doubao Desktop, and
  WorkBuddy AI are normalized to 128x128 PNG and mapped in
  `apps/desktop/src/agent-brand.ts`.
- Unknown Agents fall back to a neutral Lucide icon based on the declared
  `kind`; they never inherit another provider's mark.
- Derived hashes and unresolved trademark/license status are recorded in
  `apps/desktop/src/assets/agents/credits.json`.

## Responsive and accessibility rules

- Verified CSS viewports: 1440, 1024, 768, and 390 pixels.
- Navigation becomes a two-row grid on narrow screens; no primary action is
  hidden inside a clipped horizontal strip.
- Interactive web targets are at least 24px; primary navigation and action
  controls are 40-44px high.
- Focus is visible, status is communicated by text plus color, and the event
  stream is an `aria-live` region.
- Motion is limited to hover, press, and disclosure transitions. The complete
  interface remains usable under `prefers-reduced-motion`.
- Both complete light and dark palettes must pass the same responsive and
  interactive-target checks.

## Extension seam

Future S9 work should add data and sections through the existing content
model, then express new components with the same tokens. A new UI framework or
global design-system dependency should be introduced only when at least two
implemented surfaces need behavior that the current markup and tokens cannot
provide cleanly.
