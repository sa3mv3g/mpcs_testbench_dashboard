# ADR 0004: UI Design System, Zero-Build Token Architecture & Shared Renderer Primitives

## Status

Proposed

## Context

The MPCS Testbench Dashboard (`src/renderer/`) has evolved organically across several major functional milestones — Manual Dashboard v2, 1 Hz Telemetry Recording & Excel Export ([ADR 0002](0002-manual-dashboard-local-export-and-test-provenance.md)), Action Sequence Execution ([ADR 0003](0003-sequence-engine-architecture-and-safety-teardown.md)), Startup Session Setup ([`plans/startup-session-setup-ux.md`](../../plans/startup-session-setup-ux.md)), Latched Macro Switches, and the Generic Interlocking Engine — without a shared visual language, token layer, or reusable UI primitive contract.

A comprehensive read-only UI consistency audit of [`src/renderer/index.html`](../../src/renderer/index.html), [`src/renderer/renderer.js`](../../src/renderer/renderer.js), [`src/main.js`](../../src/main.js), and [`tests/e2e/ui-audit.spec.js`](../../tests/e2e/ui-audit.spec.js) surfaced systemic fragmentation:

1. **Zero Design Tokens & Monolithic Styling:** There are zero external `.css` files and zero `:root` custom properties. [`src/renderer/index.html`](../../src/renderer/index.html:9) embeds a 1,510-line `<style>` block alongside 162 inline `style=""` attributes, while [`src/renderer/renderer.js`](../../src/renderer/renderer.js) performs 114+ imperative `.style.*` and styled `innerHTML` mutations. Four incompatible visual dialects coexist (legacy Bootstrap 4, Tailwind Slate/Emerald/Teal/Amber/Red/Blue, Brand/Excel/GitHub `#003366`/`#107c41`/`#24292e`, and raw CSS keywords / hardware neons `#0f0`, `red`, `blue`) totaling ~75+ hardcoded color values.
2. **Semantic, Contrast & Typography Defects:**
   - Five competing primary CTA colors appear across views (`#003366`, `#28a745`, `#16a34a`, `#0f766e`, `#007bff`).
   - Confirmation-dot severity is inverted: [`src/renderer/index.html`](../../src/renderer/index.html:184) renders `MISMATCH` in red (`#dc3545`) while rendering the terminal `FAULT` state (added after [ADR 0001](0001-async-command-continuous-confirmation.md) and documented in [`docs/CONTEXT.md`](../CONTEXT.md:35)) in warning yellow (`#ffc107`).
   - Multiple WCAG AA contrast failures exist: `.seq-btn-pause` uses white text on `#f59e0b` (~2.15:1), empty sequence table hints use `#94a3b8` on white (~2.56:1), `.btn-session-primary` / `#btn-start-seq` use white text on `#16a34a` (~3.30:1 for 13px text), and `.modal-content a.external-link` inherits light blue `#63b3ed` on white (~2.17:1, masked only by an inline override in `#modal-about`).
   - `.session-seg-sub` (lines [`3010–3058`](../../src/renderer/index.html:3010)) has no CSS rule, causing sub-labels to inherit 16px text larger than the 13px `.session-seg-title`.
   - Zero ticking numeric readouts (`#recording-timer`, `#seq-elapsed-time`, `#cal-active-m/c/dz`) apply `font-variant-numeric: tabular-nums`, causing horizontal jitter.
3. **Disconnected Buttons & Accessibility Gaps:** Seven disconnected button styling mechanisms cover 42 static and 12 JS-generated buttons, with misaligned heights and margins in `.v2-action-bar`, zero `:focus-visible` rules, zero `:active` tactile press feedback, missing `:hover`/`:disabled` states, 23+ buttons omitting `type="button"`, non-button interactive controls lacking `tabindex="0"` and keyboard handlers (`#btn-toggle-macro-panel`, `#cal-history-list li`), and mismatched Calibration step labels (`Zero Device`, `Calculate Line`, `3. Program & Handshake`, `3. Calibration History`) that break [`tests/e2e/pages/CalibrationPage.js`](../../tests/e2e/pages/CalibrationPage.js:18).
4. **Fragmented Iconography:** Five icon mechanisms (color Unicode emojis, monochrome Unicode glyphs, ASCII `X`/`W`/`+`, CSS dots, and raster PNGs) mix within single buttons (`#btn-edit-session` swaps `✏️` and `⚙`) and toolbars, with missing `aria-label` attributes on icon-only buttons (`X` in Calibration data points).
5. **Incompatible Modals, Blocking Native Dialogs & Untyped Notifications:**
   - Four custom modals (`#modal-session-setup`, `#modal-interlock-rules`, `#modal-post-recording`, `#modal-about`) share no lifecycle controller: two lack `role="dialog"`/`aria-modal="true"`, three lack focus traps, and `#modal-post-recording` ignores backdrop clicks. Opening `#modal-session-setup` from `#modal-post-recording` causes both modals to share `z-index: 10000` and both to close simultaneously on a single `Escape` press ([`src/renderer/renderer.js`](../../src/renderer/renderer.js:115)).
   - Eight blocking browser-native dialogs (`1 alert()` + `7 confirm()`) freeze the Electron renderer process, including the interlock JSON import confirmation ([`src/renderer/renderer.js`](../../src/renderer/renderer.js:1077)) where clicking **Cancel** executes **MERGE** with no way to abort the import.
   - Six uncoordinated status/banner surfaces exist, and 11+ validation/error call sites invoke `window.showStatus(msg)` without passing `isError = true`, rendering errors in neutral `#333` charcoal.
6. **Window Ergonomics & Regression Governance:** `createWindow()` in [`src/main.js`](../../src/main.js:973) specifies no `minWidth`/`minHeight` (flagged by `UI-07` in [`tests/e2e/ui-audit.spec.js`](../../tests/e2e/ui-audit.spec.js:1242)), and the automated UI audit inspects layout geometry only — permitting future regressions in color tokens, contrast, focus states, or native dialog usage.

Several key architectural decisions were evaluated before committing to a phased migration.

---

### 1. Visual Theme Direction & Hardware Mimic Boundary

- **Option A: Full Dark Mode Dashboard.** Rejected — operators run the testbench in bright railway workshop lighting while reading printed wiring schedules and Excel reports; converting all forms, tables, and the 205-widget Manual Dashboard to dark surfaces introduces glare, increases migration churn, and conflicts with the white/navy provenance aesthetic established in [ADR 0002](0002-manual-dashboard-local-export-and-test-provenance.md) and [`plans/startup-session-setup-ux.md`](../../plans/startup-session-setup-ux.md).
- **Option B: Flatten Skeuomorphic Hardware Controls into Flat Material/Web Inputs.** Rejected — the Manual Dashboard v2 front panel deliberately mirrors physical railway cab toggle switches, LEDs, and analog rotary knobs (`webaudio-controls.js`, `switch-sprites.js`) so technicians recognize physical controls at a glance. Furthermore, [`tests/e2e/sequence-engine.spec.js`](../../tests/e2e/sequence-engine.spec.js:876) asserts exact `.v2-do-switch` class and `64×64` geometry invariants.
- **Option C: Light Industrial Workbench with Purposeful Dark Instrumentation Surfaces (Chosen).** Standardize all application chrome, toolbars, cards, forms, tables, and modals on a crisp Light Industrial Workbench palette anchored by **AICS Brand Navy (`#003366`)** and a **Slate neutral hierarchy**, paired with WCAG AA-verified semantic status tokens. Deliberately retain high-contrast dark surfaces exclusively for instrumentation readouts (`#seq-log-box` diagnostic terminal, hardware analog LCDs `.v2-ai-param`, and legacy `.number-display`), while preserving Manual Dashboard v2's skeuomorphic `webaudio-controls` switches, LEDs, and knobs as a clearly bounded hardware mimic layer.

### 2. CSS Delivery & Build Architecture

- **Option A: Adopt Tailwind CSS / PostCSS / Vite Build Pipeline.** Rejected — the project intentionally runs a zero-build Electron architecture (`package.json` has no bundler, transpiler, or CSS compiler; `mainWindow.loadFile()` loads `src/renderer/index.html` directly). Introducing a build pipeline would complicate offline NSIS packaging, slow feedback loops, and add dependency maintenance overhead without solving runtime DOM discipline.
- **Option B: Keep Monolithic Inline `<style>` in `src/renderer/index.html` with CSS Variables Added.** Rejected — a 1,500+ line inline `<style>` block mixed with 1,700+ lines of markup degrades reviewability, encourages copy-pasted view-specific overrides, and prevents linting/auditing token boundaries cleanly.
- **Option C: Zero-Build Modular External Stylesheets under `src/renderer/styles/` (Chosen).** Extract all styling into four ordered, browser-native CSS stylesheets loaded via `<link rel="stylesheet">` in [`src/renderer/index.html`](../../src/renderer/index.html):
  1. `src/renderer/styles/tokens.css` — sole owner of `:root` palette, typography, spacing, radius, elevation, motion, and z-index tokens.
  2. `src/renderer/styles/base.css` — document reset, typography defaults, focus-visible ring, `[hidden]` enforcement, tabular-nums helpers, and global shell layout.
  3. `src/renderer/styles/components.css` — unified `.btn` system, `.ui-icon`, `.badge`, `.card`, `.data-table`, `.form-control`, `.modal-overlay`/`.modal-shell`, `#modal-app-dialog`, banners, and `#bottom-status-bar`.
  4. `src/renderer/styles/views.css` — view-scoped styles for Active Session Bar, Manual Dashboard v2 & Macro Panel, Sequence Execution, Calibration, Interlock Rules Editor, and legacy tab compatibility.

### 3. Iconography Strategy (Offline-First Electron)

- **Option A: External Icon Font or CDN SVG Library (FontAwesome / Material Icons / Lucide CDN).** Rejected — factory-floor testbenches operate on air-gapped local Ethernet networks with zero internet access, and external webfont files add font-loading flash and asset licensing/bundling complexity.
- **Option B: Standardize on Monochrome Unicode Symbols Only.** Rejected — glyph metrics, baseline alignment, and emoji presentation fallback vary inconsistently across Windows 10/11 font packs (e.g., `⚙`, `▶`, `⏸`, `⚠` unpredictably render as color emoji vs monochrome text).
- **Option C: Bundled Offline-Safe Inline SVG Icon Sprite & Helper (`src/renderer/icons.js`) (Chosen).** Bundle a minimal, crisp 16px/20px stroke-based SVG `<symbol>` sprite (2px stroke, `stroke="currentColor"`, `fill="none"`) injected once on boot via `src/renderer/icons.js`, paired with `window.UiIcons.createIcon(name, opts)` / `window.UiIcons.iconHtml(name, opts)` helpers. Zero network requests, zero build step, identical pixel rendering across Windows/Linux, automatic `currentColor` contrast inheritance, and explicit `aria-hidden="true"` semantics.

### 4. Modal Stacking, Native Dialog Replacement & Notifications

- **Option A: Patch Individual Modal ESC Listeners & Keep `window.confirm()`.** Rejected — native `alert()`/`confirm()` freeze Electron's renderer event loop (stalling live UI ticks and causing Windows focus-loss quirks), cannot support 3-way choices (such as Replace / Merge / Cancel on interlock JSON import), and ad-hoc ESC listeners cannot prevent stacked-modal close bugs.
- **Option B: Centralized `ModalStack` Controller + Reusable `#modal-app-dialog` + Typed `showStatus()` (Chosen).** Introduce a lightweight vanilla JS module `src/renderer/ui-primitives.js` exposing:
  - `window.ModalStack`: manages an explicit LIFO stack of open modals, dynamically assigns layered z-indices (`var(--z-modal-base) + index * 10`), routes `Escape` **only** to the topmost modal (respecting non-dismissible startup gates), handles backdrop clicks per modal policy, enforces `Tab`/`Shift+Tab` focus trapping, sets `role="dialog"`/`aria-modal="true"`, and restores focus to the triggering element on close.
  - `window.AppDialog`: Promise-based `confirm(...)` and `choice(...)` APIs backed by a single `#modal-app-dialog` modal managed by `ModalStack`, eliminating all 8 `alert()`/`confirm()` calls — including giving interlock JSON import an explicit 3-way **Replace All / Merge / Cancel** choice.
  - Typed `window.showStatus(message, optionsOrIsError)`: supports `{ type: 'info' | 'success' | 'warning' | 'error', durationMs }` while preserving full backward compatibility with legacy `showStatus(msg, true/false)` callers.

### 5. Confirmation State Color Semantics (Reconciliation with ADR 0001)

- [ADR 0001](0001-async-command-continuous-confirmation.md:64) established the 3-state confirmation loop (`SYNCED`, `PENDING`, `MISMATCH`) where `PENDING` is strictly neutral (never red) and `MISMATCH` was the sole fault state (red). Subsequently, [`docs/CONTEXT.md`](../CONTEXT.md:35) introduced a 4th terminal state — `FAULT` (after N consecutive corrective writes fail and enforcement halts until operator intervention) — which was rendered yellow (`#ffc107`), inverting visual severity relative to transient `MISMATCH` (`#dc3545`).
- **Decision (Visual Encoding Refinement Only):** Preserve the Main Process state machine and the CSS class names (`.pending`, `.mismatch`, `.fault`) consumed by [`src/renderer/dashboard-exporter.js`](../../src/renderer/dashboard-exporter.js:817), while aligning visual severity monotonically with operational risk:
  - `SYNCED`: Hidden (`transparent`).
  - `PENDING`: Neutral slate (`--color-slate-400`, `#94a3b8`) with gentle opacity pulse — strictly neutral, never red (fully honors [ADR 0001](0001-async-command-continuous-confirmation.md:66)).
  - `MISMATCH`: High-visibility **Warning Amber** (`--color-warning-600`, `#d97706`) dot + amber `.v2-mismatch` ring — indicates recoverable state drift currently being retried by Continuous State Enforcement.
  - `FAULT`: **Critical Danger Red** (`--color-danger-600`, `#dc2626`) dot with dark contrast border and urgent pulse — reserves red strictly for terminal hardware/Modbus failures requiring operator intervention.

### 6. Legacy Hidden Tabs & Dead CSS Policy

Inspection of [`src/renderer/index.html`](../../src/renderer/index.html:1571) and `tests/e2e/` verified that:
- `#manual-dashboard` (Manual Dashboard v1, hidden `display: none`) and its `window.renderManualDashboard()`, `.canvas-widget`, and `.number-display` hooks are **actively exercised** by [`tests/e2e/scale-load.spec.js`](../../tests/e2e/scale-load.spec.js:483) (`TC-SCALE-02`).
- `#device-registry`, `#raw-registers`, and `#signal-mapping` panels remain in the DOM with commented-out tab buttons (`#tab-device-registry`, `#tab-raw-registers`, `#tab-signal-mapping`), referenced by legacy specs [`tests/e2e/device-registry.spec.js`](../../tests/e2e/device-registry.spec.js) and [`tests/e2e/signal-mapping-and-io.spec.js`](../../tests/e2e/signal-mapping-and-io.spec.js) plus [`tests/e2e/pages/DeviceRegistryPage.js`](../../tests/e2e/pages/DeviceRegistryPage.js) and [`tests/e2e/pages/CalibrationPage.js`](../../tests/e2e/pages/CalibrationPage.js).
- **Decision:** Do **not** delete `#manual-dashboard`, `#device-registry`, `#signal-mapping`, or `#raw-registers` panels or break their DOM IDs/E2E contracts during the Design System unification. Let them inherit unified `base.css` typography, tables, and `.btn` styling safely while dedicating UI polish effort to the three operator-facing tabs (`#manual-dashboard-v2`, `#sequence-dashboard`, `#calibration-dashboard`) and global chrome. Remove **only** confirmed orphaned CSS rules whose DOM elements were already retired (`.v2-label-toggle-group`, `.btn-label-toggle`, `.modal-form-group`, `#session-intercept-banner`). Any future deprecation of the hidden legacy tabs will be tracked as a separate ADR with coordinated E2E migration.

---

## Decision

1. **Adopt the Light Industrial Workbench Theme & Visual Boundary:**
   - Standardize app chrome on Brand Navy (`#003366`), Slate neutrals (`#f8fafc`–`#0f172a`), and WCAG AA (≥ 4.5:1 text / ≥ 3.0:1 UI components) semantic status tokens defined in `src/renderer/styles/tokens.css`.
   - Keep Manual Dashboard v2 skeuomorphic hardware controls (`webaudio-controls` switches, LEDs, knobs) and dark instrumentation readouts (`#seq-log-box`, analog LCDs) explicitly separated from application chrome tokens.
   - Refine `MISMATCH` (Amber `#d97706`) vs `FAULT` (Critical Red `#dc2626`) dot semantics to achieve monotonic severity while preserving [ADR 0001](0001-async-command-continuous-confirmation.md) `PENDING`-neutrality and `dashboard-exporter.js` class compatibility.

2. **Enforce Zero-Build Modular CSS Architecture:**
   - Migrate all styles out of `<style>` in [`src/renderer/index.html`](../../src/renderer/index.html) into `src/renderer/styles/tokens.css`, `base.css`, `components.css`, and `views.css`.
   - **Rule:** New UI code MUST reference `--*` CSS custom properties and semantic component classes. Hardcoded hex colors in inline `style=""` attributes and imperative `el.style.*` color/layout mutations in [`src/renderer/renderer.js`](../../src/renderer/renderer.js) are prohibited for application chrome (visibility toggles via `hidden` / state classes replace `.style.display` and `.style.backgroundColor` mutations).

3. **Standardize Core Renderer Primitives:**
   - **Buttons:** Replace all 7 disconnected button systems with a single `.btn` base class, size modifiers (`.btn-sm`, `.btn-md`, `.btn-icon`), and semantic variants (`.btn-primary`, `.btn-secondary`, `.btn-success`, `.btn-warning`, `.btn-danger`, `.btn-ghost`, `.btn-toggle`), all with uniform `:hover`, `:active`, `:disabled`, and `:focus-visible` states and explicit `type="button"` (except form submit buttons).
   - **Icons:** Replace all Unicode emojis, monochrome action glyphs, and single-letter ASCII icons (`X`, `W`) in chrome with bundled inline SVG icons from `src/renderer/icons.js`, applying `aria-hidden="true"` when paired with text and `aria-label` on icon-only controls.
   - **Modals & Dialogs:** Route all 4 application modals and the new `#modal-app-dialog` through `window.ModalStack` (`src/renderer/ui-primitives.js`) with dynamic z-index stacking, top-only `Escape`, per-modal backdrop dismiss policy, `Tab` focus trapping, focus restoration, and full dialog ARIA attributes. Eliminate all 8 native `alert()`/`confirm()` calls, including replacing the interlock JSON import `confirm()` with an explicit 3-way **Replace All / Merge / Cancel** choice dialog.
   - **Notifications:** Upgrade `window.showStatus()` to accept typed levels (`info`, `success`, `warning`, `error`), fix all 11+ untyped error call sites, enforce single-line ellipsis truncation on `#bottom-status-bar`, and align `#session-hw-notice` with the same warning surface tokens.

4. **Preserve Legacy Tabs & Clean Only Dead CSS:**
   - Retain `#manual-dashboard` (v1), `#device-registry`, `#signal-mapping`, and `#raw-registers` panels and E2E selectors intact; delete only confirmed dead CSS selectors from previously retired features.

5. **Enforce Window Floor & Automated Governance:**
   - Configure `minWidth: 800` and `minHeight: 600` on `BrowserWindow` in [`src/main.js`](../../src/main.js:973) (with test harness coordination for narrow `640×480` stress checks).
   - Extend [`tests/e2e/ui-audit.spec.js`](../../tests/e2e/ui-audit.spec.js) with automated assertions for zero native `alert()`/`confirm()` dialogs, button `type` & `:focus-visible` integrity, WCAG AA contrast on critical controls, modal stack ESC isolation, and zero inline presentation color regressions.
   - Document the UI Design System rules and token boundary in [`docs/CONTEXT.md`](../CONTEXT.md).

---

## Consequences

### Positive
- **Visual & Operational Cohesion:** Operators experience one unified industrial workbench across Manual, Sequence, Calibration, Session Setup, and Interlock workflows with clear, unambiguous CTA hierarchy and severity signaling.
- **Safety & Accessibility Compliance:** Eliminates WCAG AA contrast failures, fixes the `MISMATCH`/`FAULT` severity inversion, prevents destructive accidental imports (interlock JSON 3-way choice), removes modal ESC double-close bugs, and enables full keyboard navigation and focus trapping.
- **Zero-Build Simplicity:** Native CSS custom properties, modular stylesheets, and an inline SVG sprite add zero runtime dependencies, zero build steps, and work 100% offline in air-gapped railway workshops.
- **Regression Protection:** Automated checks in [`tests/e2e/ui-audit.spec.js`](../../tests/e2e/ui-audit.spec.js) prevent style drift, missing ARIA, and native dialogs from returning in future features.

### Negative / Trade-offs
- **Phased E2E Updates Required:** Replacing native `window.confirm()` calls in Phase 3 requires updating Playwright E2E specs that currently intercept `window.on("dialog")` (`ui-audit.spec.js`, `interlock-engine.spec.js`, `sequence-engine.spec.js`, `macro-switches.spec.js`, `signal-mapping-and-io.spec.js`) to interact with `#modal-app-dialog` instead.
- **Two Lightweight Renderer Scripts Added:** Introduces `src/renderer/icons.js` and `src/renderer/ui-primitives.js` loaded before `src/renderer/renderer.js` in `index.html`, adding minimal script load surface while keeping `renderer.js` cleaner and easier to maintain.
- **Legacy Tabs Deferred:** Hidden engineering tabs (`#manual-dashboard`, `#device-registry`, `#signal-mapping`, `#raw-registers`) remain in the DOM until a separate deprecation decision retires or gates them behind a dedicated maintenance mode.

### Neutral
- All existing IPC contracts (`src/preload.js`, `src/main.js`), SQLite schemas (`src/db.js`), Modbus polling loops, and ExcelJS export layouts ([ADR 0002](0002-manual-dashboard-local-export-and-test-provenance.md), [ADR 0003](0003-sequence-engine-architecture-and-safety-teardown.md)) remain completely untouched.
- Detailed token definitions, component contracts, icon mappings, E2E selector compatibility matrices, and the 4-phase rollout plan are maintained in [`plans/ui-design-system-plan.md`](../../plans/ui-design-system-plan.md).
