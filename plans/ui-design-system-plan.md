# UI Design System & Primitives — Phased Implementation Plan

**Status:** Proposed Plan  
**Target Artifact:** [`plans/ui-design-system-plan.md`](ui-design-system-plan.md)  
**Governing ADR:** [ADR 0004 — UI Design System, Zero-Build Token Architecture & Shared Renderer Primitives](../docs/adr/0004-ui-design-system-and-primitives.md)  
**Related ADRs & Plans:**  
- [ADR 0001 — Asynchronous Command + Continuous Confirmation](../docs/adr/0001-async-command-continuous-confirmation.md)  
- [ADR 0002 — Manual Dashboard Local Export & Test Provenance](../docs/adr/0002-manual-dashboard-local-export-and-test-provenance.md)  
- [ADR 0003 — Sequence Engine Architecture & Safety Teardown](../docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md)  
- [Startup Session Setup UX Specification](startup-session-setup-ux.md)

---

## 1. Problem Statement

### 1.1 Context
The MPCS Testbench Dashboard is an offline, zero-build Electron desktop workbench used by railway test engineers to control 8 Modbus TCP/IP testbench boards (205 live I/O indicators), execute automated Hardware-in-the-Loop commissioning sequences, calibrate analog channels, manage interlock rules, and export certified read-only Excel test reports. Over multiple feature deliveries, UI styles, buttons, icons, modals, and status banners were added inline per feature directly inside [`src/renderer/index.html`](../src/renderer/index.html) and [`src/renderer/renderer.js`](../src/renderer/renderer.js).

### 1.2 Core Problem
The renderer UI lacks a design token layer and shared component primitives:
- **Fragmented styling:** 0 external `.css` files, 0 `:root` CSS variables, a 1,510-line monolithic `<style>` block + 162 inline `style=""` attributes in [`src/renderer/index.html`](../src/renderer/index.html), and 114+ imperative `.style.*` / styled `innerHTML` mutations in [`src/renderer/renderer.js`](../src/renderer/renderer.js) mixing 4 visual dialects and ~75+ hardcoded colors.
- **Safety, contrast & legibility defects:** Inverted severity colors between `.v2-feedback-dot.mismatch` (red `#dc3545`) and terminal `.v2-feedback-dot.fault` (yellow `#ffc107`); WCAG AA contrast failures on `.seq-btn-pause` (2.15:1), empty table hints `#94a3b8` (2.56:1), green CTAs `#16a34a` (3.30:1), and `.modal-content a.external-link` (`#63b3ed` on white = 2.17:1); missing `.session-seg-sub` CSS rule (16px sub-label > 13px title); and zero `tabular-nums` on ticking clocks/readouts.
- **Inconsistent interaction primitives:** 7 disconnected button systems with zero `:focus-visible` or `:active` states and 23+ missing `type="button"` attributes; 5 mixed icon mechanisms (emojis, monochrome glyphs, ASCII `X`/`W`/`+`, CSS dots, PNGs); 4 uncoordinated custom modals with a stacked-modal `Escape` double-close bug (`#modal-post-recording` + `#modal-session-setup`); 8 blocking native `alert()`/`confirm()` dialogs (including interlock JSON import where Cancel triggers MERGE with no abort option); and 16 untyped validation/error `showStatus()` calls rendering in neutral charcoal.
- **Missing ergonomic & test guardrails:** `createWindow()` in [`src/main.js`](../src/main.js:973) has no `minWidth`/`minHeight`, and [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js) checks layout geometry only.

### 1.3 Operational Impact
- **Operator error risk:** Competing CTA colors, inverted `MISMATCH`/`FAULT` dots, un-abortable interlock JSON import `confirm()`, and neutral-colored error messages increase cognitive load and misoperation risk during 110V DC locomotive testing.
- **Accessibility & keyboard failures:** Workshop technicians using keyboards/barcode scanners encounter trapped or lost focus, missing focus rings, non-keyboard-accessible controls (`#btn-toggle-macro-panel`, `#cal-history-list li`), and low-contrast labels.
- **Maintenance drag:** Every new feature duplicates hardcoded CSS and bespoke modal/button wiring, accelerating visual drift.

### 1.4 Scope & Non-Goals
- **In Scope:**
  - Zero-build CSS token and modular stylesheet architecture (`src/renderer/styles/{tokens,base,components,views}.css`).
  - Unified `.btn` system, bundled offline SVG icon sprite (`src/renderer/icons.js`), unified `ModalStack` + `#modal-app-dialog` (`src/renderer/ui-primitives.js`), typed `showStatus()`, form/table/tab normalization, Calibration UX polish, `BrowserWindow` minimum dimensions, `docs/CONTEXT.md` update, and expanded `tests/e2e/ui-audit.spec.js` assertions.
- **Non-Goals (Explicitly Out of Scope):**
  - No frontend build tool, bundler, CSS preprocessor, or React/Tailwind framework adoption.
  - No redesign of Manual Dashboard v2 skeuomorphic hardware controls (`webaudio-controls.js`, `switch-sprites.js`, `.v2-do-switch`, `.v2-di-led`, `.v2-ao-knob`, `.v2-ai-param`).
  - No deletion or DOM restructuring of hidden legacy tabs (`#manual-dashboard`, `#device-registry`, `#signal-mapping`, `#raw-registers`) beyond passive `base.css` inheritance and replacing their 3 native `confirm()` calls.
  - No changes to Modbus TCP polling, IPC contracts, SQLite schema, Sequence Engine harness, or ExcelJS export formatting.

### 1.5 Measurable Success Criteria
1. **Zero inline `<style>` monolith** in [`src/renderer/index.html`](../src/renderer/index.html); 100% of app chrome colors defined via `--*` tokens in `src/renderer/styles/tokens.css`.
2. **Zero WCAG AA contrast failures** (≥ 4.5:1 normal text, ≥ 3.0:1 UI borders/icons) across all active buttons, status bars, badges, links, and empty table states.
3. **Zero native `alert()` or `confirm()` calls** anywhere in `src/renderer/`.
4. **Zero stacked-modal ESC collisions** — pressing `Escape` closes strictly the topmost dismissible modal and restores focus to the trigger.
5. **100% of chrome buttons** declare explicit `type="button"` (or `type="submit"` inside forms), `:focus-visible`, `:hover`, `:active`, and `:disabled` states.
6. **Zero Unicode emoji or raw ASCII action icons** in active application chrome; 100% served from bundled inline SVG sprite (`src/renderer/icons.js`).
7. **100% of validation/error `showStatus()` paths** emit `{ type: 'error' }` or `{ type: 'warning' }` and render with single-line ellipsis (zero `#bottom-status-bar` overflow at `800×600`).
8. **All Jest unit tests and Playwright E2E suites pass**, including expanded `ui-audit.spec.js` design-system and accessibility checks.

---

## 2. Design Token Specification (`src/renderer/styles/tokens.css`)

### 2.1 Complete `:root` Token Sheet

```css
:root {
  /* ── Brand Palette (AICS Industrial Navy) ────────────────────────── */
  --color-brand-50:  #eff6ff;
  --color-brand-100: #dbeafe;
  --color-brand-200: #bfdbfe;
  --color-brand-300: #93c5fd;
  --color-brand-600: #004c99;
  --color-brand-700: #003366; /* Primary brand anchor */
  --color-brand-800: #002244; /* Hover */
  --color-brand-900: #001833; /* Active */

  /* ── Neutral Hierarchy (Slate) ───────────────────────────────────── */
  --color-white:     #ffffff;
  --color-slate-50:  #f8fafc; /* Input / subtle panel surface */
  --color-slate-100: #f1f5f9; /* App canvas / table header */
  --color-slate-200: #e2e8f0; /* Secondary fill / dividers */
  --color-slate-300: #cbd5e1; /* Default borders */
  --color-slate-400: #94a3b8; /* Input hover border / pending dot */
  --color-slate-500: #64748b; /* Muted / empty-state text (4.67:1 on #fff) */
  --color-slate-600: #475569; /* Secondary body text (7.58:1 on #fff) */
  --color-slate-700: #334155; /* Strong labels / dark secondary btn */
  --color-slate-800: #1e293b; /* Footer / status bar ready surface */
  --color-slate-900: #0f172a; /* Primary text / dark terminal bg */

  /* ── Semantic Status Palette (WCAG AA Verified) ──────────────────── */
  /* Success / Positive / Export */
  --color-success-50:  #ecfdf5;
  --color-success-100: #d1fae5;
  --color-success-300: #6ee7b7;
  --color-success-600: #16a34a; /* Accent / border / ring only */
  --color-success-700: #15803d; /* Button bg w/ white text (5.10:1) */
  --color-success-800: #166534; /* Hover w/ white text (7.13:1) */
  --color-success-900: #065f46; /* Dark text on success-100 (7.4:1) */

  /* Warning / Caution / Mismatch / Pause */
  --color-warning-50:  #fffbeb;
  --color-warning-100: #fef3c7;
  --color-warning-400: #fbbf24;
  --color-warning-500: #f59e0b; /* Button bg w/ dark ink #0f172a (8.1:1) */
  --color-warning-600: #d97706; /* Hover w/ dark ink (5.5:1) / MISMATCH dot */
  --color-warning-700: #b45309; /* Active toggle bg w/ white text (5.05:1) */
  --color-warning-800: #92400e; /* Text on warning-100 (6.3:1) */
  --color-warning-900: #78350f; /* High-emphasis warning text (8.4:1) */

  /* Danger / Critical / Emergency Stop / Terminal Fault */
  --color-danger-50:   #fef2f2;
  --color-danger-100:  #fee2e2;
  --color-danger-200:  #fecaca;
  --color-danger-600:  #dc2626; /* Button bg w/ white text (4.61:1) / FAULT dot */
  --color-danger-700:  #b91c1c; /* Hover / status error bg (6.52:1) */
  --color-danger-800:  #991b1b; /* Text on danger-50/100 (7.7:1) */

  /* Info / Interactive Links / Active Telemetry */
  --color-info-50:     #f0f9ff;
  --color-info-100:    #e0f2fe;
  --color-info-200:    #bae6fd;
  --color-info-300:    #7dd3fc; /* Links on dark footer (9.8:1 on slate-800) */
  --color-info-400:    #38bdf8; /* Terminal stdout on slate-900 (9.1:1) */
  --color-info-600:    #0284c7; /* Progress / focus ring accent */
  --color-info-700:    #0369a1; /* Links on white surface (5.83:1) */
  --color-info-800:    #075985; /* Text on info-100 (6.8:1) */

  /* Interlock / Hardware Feature Accent (Teal) */
  --color-teal-50:     #f0fdfa;
  --color-teal-700:    #0f766e; /* Active interlock toggle w/ white (5.38:1) */
  --color-teal-800:    #115e59; /* Hover w/ white (7.4:1) */

  /* Bidirectional Badge Accent (Violet) */
  --color-violet-100:  #ede9fe;
  --color-violet-800:  #5b21b6;

  /* ── Semantic Aliases ────────────────────────────────────────────── */
  --bg-app:            var(--color-slate-100);
  --bg-surface:        var(--color-white);
  --bg-surface-subtle: var(--color-slate-50);
  --bg-surface-muted:  var(--color-slate-200);
  --bg-chrome-dark:    var(--color-slate-800);
  --bg-terminal:       var(--color-slate-900);

  --text-primary:      var(--color-slate-900);
  --text-secondary:    var(--color-slate-600);
  --text-muted:        var(--color-slate-500);
  --text-on-dark:      var(--color-slate-50);
  --text-link:         var(--color-info-700);
  --text-link-on-dark: var(--color-info-300);

  --border-default:    var(--color-slate-300);
  --border-subtle:     var(--color-slate-200);
  --border-strong:     var(--color-slate-400);

  --focus-ring-color:  var(--color-info-600);
  --focus-ring:        0 0 0 2px var(--color-white), 0 0 0 4px var(--focus-ring-color);

  /* ── Typography ──────────────────────────────────────────────────── */
  --font-sans:         "Segoe UI", system-ui, -apple-system, Arial, sans-serif;
  --font-mono:         "Consolas", "Cascadia Mono", "Courier New", monospace;

  --text-2xs:          10px;
  --text-xs:           11px;
  --text-sm:           12px;
  --text-base:         13px;
  --text-md:           14px;
  --text-lg:           16px;
  --text-xl:           18px;
  --text-2xl:          20px;

  --leading-tight:     1.25;
  --leading-normal:    1.45;
  --leading-relaxed:   1.6;

  /* ── Spacing Scale (4px Base Grid) ───────────────────────────────── */
  --space-1:           4px;
  --space-2:           8px;
  --space-3:           12px;
  --space-4:           16px;
  --space-5:           20px;
  --space-6:           24px;
  --space-8:           32px;

  /* ── Border Radius ───────────────────────────────────────────────── */
  --radius-xs:         3px;
  --radius-sm:         4px;
  --radius-md:         6px;
  --radius-lg:         8px;
  --radius-pill:       9999px;

  /* ── Elevation ───────────────────────────────────────────────────── */
  --shadow-xs:         0 1px 2px rgba(15, 23, 42, 0.06);
  --shadow-sm:         0 1px 3px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow-md:         0 4px 12px rgba(15, 23, 42, 0.14);
  --shadow-modal:      0 12px 32px rgba(15, 23, 42, 0.28);

  /* ── Motion ──────────────────────────────────────────────────────── */
  --transition-fast:   120ms ease;
  --transition-base:   180ms ease;

  /* ── Z-Index Scale ───────────────────────────────────────────────── */
  --z-sticky:          10;
  --z-lockout:         1000;
  --z-footer:          2000;
  --z-status-bar:      2001;
  --z-notice:          2002;
  --z-modal-base:      10000; /* ModalStack assigns 10000 + depth * 10 */

  /* ── Shell Dimensions ────────────────────────────────────────────── */
  --footer-height:     26px;
  --status-bar-height: 35px;
}
```

### 2.2 Verified WCAG AA Contrast Pairing Table

| Token Pairing (Foreground / Background) | Usage | Verified Ratio | WCAG AA Status |
| :--- | :--- | :---: | :---: |
| `--color-white` (`#ffffff`) / `--color-brand-700` (`#003366`) | Primary buttons, Session modal header | **12.77:1** | AAA Pass |
| `--color-slate-900` (`#0f172a`) / `--color-white` (`#ffffff`) | Headings, primary data text | **17.85:1** | AAA Pass |
| `--color-slate-600` (`#475569`) / `--color-white` (`#ffffff`) | Secondary labels, form hints | **7.58:1** | AAA Pass |
| `--color-slate-500` (`#64748b`) / `--color-white` (`#ffffff`) | Empty table hints (replaces `#94a3b8` 2.56:1) | **4.67:1** | AA Pass |
| `--color-white` (`#ffffff`) / `--color-success-700` (`#15803d`) | Run Sequence, Connect, Start Session, Excel Export (replaces `#16a34a` 3.30:1) | **5.10:1** | AA Pass |
| `--color-slate-900` (`#0f172a`) / `--color-warning-500` (`#f59e0b`) | Pause Sequence, Reset to Default (replaces white-on-`#f59e0b` 2.15:1) | **8.10:1** | AAA Pass |
| `--color-white` (`#ffffff`) / `--color-warning-700` (`#b45309`) | Active O→I Auto-Feedback toggle, Bench Configure CTA | **5.05:1** | AA Pass |
| `--color-white` (`#ffffff`) / `--color-danger-600` (`#dc2626`) | Emergency Stop, Start Recording, Destructive Confirm | **4.61:1** | AA Pass |
| `--color-white` (`#ffffff`) / `--color-danger-700` (`#b91c1c`) | Status bar error surface, danger hover | **6.52:1** | AA/AAA Pass |
| `--color-white` (`#ffffff`) / `--color-teal-700` (`#0f766e`) | Active I→I Redundant Interlock toggle | **5.38:1** | AA Pass |
| `--color-info-700` (`#0369a1`) / `--color-white` (`#ffffff`) | Links on light surfaces & modals (fixes `#modal-about` `#63b3ed` hack) | **5.83:1** | AA Pass |
| `--color-info-300` (`#7dd3fc`) / `--color-slate-800` (`#1e293b`) | Links in `#app-footer` | **9.80:1** | AAA Pass |
| `--color-info-400` (`#38bdf8`) / `--color-slate-900` (`#0f172a`) | `#seq-log-box` diagnostic terminal text | **9.10:1** | AAA Pass |
| `--color-slate-400` (`#94a3b8`) / `--color-slate-900` (`#0f172a`) | `#seq-log-box` standby hint (replaces `#64748b` 3.7:1) | **6.90:1** | AA/AAA Pass |

### 2.3 Typography & `tabular-nums` Rules
- Apply `.tabular-nums { font-variant-numeric: tabular-nums; }` to all live ticking and numeric readouts:
  - `#recording-timer`, `#recording-sample-count`
  - `#seq-elapsed-time`, `#seq-step-count-lbl`, `#seq-watchdog-text`, `#seq-steps-tbody` time column, `#seq-history-tbody` duration/steps/timestamp columns
  - `#cal-active-m`, `#cal-active-c`, `#cal-active-dz`, `#cal-history-list`
  - `.dip-bit`, `#interlock-rules-count`, `#macro-panel-summary`
- Fix missing `.session-seg-sub` rule (currently inherits 16px, larger than 13px `.session-seg-title` at [`src/renderer/index.html`](../src/renderer/index.html:769)):
  ```css
  .session-seg-sub {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
    line-height: var(--leading-tight);
  }
  ```

### 2.4 Confirmation State Color Reconciliation ([ADR 0001](../docs/adr/0001-async-command-continuous-confirmation.md) & [`docs/CONTEXT.md`](../docs/CONTEXT.md:35))

[ADR 0001](../docs/adr/0001-async-command-continuous-confirmation.md:64) originally defined three states (`SYNCED`, `PENDING`, `MISMATCH`), requiring `PENDING` to be neutral (never red). [`docs/CONTEXT.md`](../docs/CONTEXT.md:35) subsequently added terminal `FAULT` (enforcement halted after N failed corrective writes). The current CSS in [`src/renderer/index.html`](../src/renderer/index.html:184) inverted severity (`MISMATCH` = red `#dc3545`, `FAULT` = yellow `#ffc107`).

**Preserved CSS classes** (required by [`src/renderer/dashboard-exporter.js`](../src/renderer/dashboard-exporter.js:817) and [`src/renderer/renderer.js`](../src/renderer/renderer.js:423)): `.v2-feedback-dot.pending`, `.v2-feedback-dot.mismatch`, `.v2-feedback-dot.fault`, and `.v2-mismatch`.

| State | Operational Meaning | Visual Token & Treatment | Severity Rank |
| :--- | :--- | :--- | :---: |
| `SYNCED` | Process Value equals Setpoint | `transparent` (hidden) | 0 (Normal) |
| `PENDING` | Write dispatched, within grace window | `--color-slate-400` (`#94a3b8`), gentle opacity pulse (**never red** — ADR 0001 invariant) | 1 (Neutral) |
| `MISMATCH` | Process Value disagrees after grace; Continuous Enforcement retrying | `--color-warning-600` (`#d97706`) solid dot + `0 0 0 2px rgba(217, 119, 6, 0.28)` ring; `.v2-mismatch` amber pulse outline | 2 (Warning / Retrying) |
| `FAULT` | Terminal failure after N consecutive write errors; enforcement stopped | `--color-danger-600` (`#dc2626`) dot + `1px solid var(--color-slate-900)` ring + urgent pulse animation | 3 (Critical / Halted) |

---

## 3. Component Contracts

### 3.1 Unified Button System (`.btn`)

Replaces all 7 fragmented button implementations (`.action-btn`, `.btn-session-primary`, `.btn-session-secondary`, `#btn-edit-session`, `.interlock-btn`, `.seq-btn-pause`, and unclassed `<button>` elements). Legacy `.action-btn` may remain as a zero-conflict marker class where referenced by layout selectors during Phase 2, with all visual rules owned exclusively by `.btn*`.

#### Base & Size Classes
```css
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-family: var(--font-sans);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
  text-decoration: none;
  box-sizing: border-box;
  transition: background-color var(--transition-fast),
              border-color var(--transition-fast),
              color var(--transition-fast),
              box-shadow var(--transition-fast),
              transform 60ms ease;
}
.btn-md { min-height: 32px; padding: 6px 12px; font-size: var(--text-base); }
.btn-sm { min-height: 26px; padding: 4px 10px; font-size: var(--text-sm); }
.btn-icon { width: 28px; height: 28px; padding: 0; }
```

#### Variants & Interactive States

| Variant Class | Default (Bg / Text / Border) | `:hover:not(:disabled)` | `:active:not(:disabled)` | Semantic Usage |
| :--- | :--- | :--- | :--- | :--- |
| `.btn-primary` | `--color-brand-700` / `#fff` / `--color-brand-700` | `--color-brand-800` | `--color-brand-900`, `translateY(1px)` | Brand actions (`#btn-edit-session`, `#btn-add-interlock-rule`, `#btn-save-interlock-rule`, `#btn-close-about-modal`, `#btn-import-custom-seq`, table `Select`/`Save`) |
| `.btn-secondary` | `--color-slate-50` / `--color-slate-700` / `--color-slate-300` | `--color-slate-200`, border `--color-slate-400` | `--color-slate-300`, `translateY(1px)` | Neutral actions (`#btn-about-dialog`, `#btn-session-cancel`, `#btn-session-bench`, `#btn-refresh-history`, `#btn-interlock-rules`, `#btn-cal-zero`, `#btn-add-point`, `#btn-cal-calculate`, Export/Import JSON) |
| `.btn-success` | `--color-success-700` / `#fff` / `--color-success-700` | `--color-success-800` | `#14532d`, `translateY(1px)` | Execute / Commit / Export (`#btn-network-connect`, `#btn-start-seq`, `#btn-session-submit`, `#btn-save-excel`, `#btn-export-session-excel`, `#btn-export-seq-excel`, `#btn-cal-program`, `#btn-pause-resume-seq.is-paused`) |
| `.btn-warning` | `--color-warning-500` / `--color-slate-900` / `--color-warning-600` | `--color-warning-600` | `--color-warning-700` + `#fff`, `translateY(1px)` | Caution / Interrupt (`#btn-pause-resume-seq` running, `#btn-reset-desired`, `#btn-edit-session.is-bench-cta` using `--color-warning-700` + `#fff`) |
| `.btn-danger` | `--color-danger-600` / `#fff` / `--color-danger-600` | `--color-danger-700` | `--color-danger-800`, `translateY(1px)` | Destructive / Stop / Live Record (`#btn-stop-seq`, `#btn-network-disconnect`, `#btn-start-record`, destructive confirm buttons) |
| `.btn-danger-outline` | `--color-white` / `--color-danger-800` / `--color-danger-200` | `--color-danger-50`, border `--color-danger-600` | `--color-danger-100` | Row-level delete / reset (`#btn-reset-interlock-rules`, row Delete buttons, Calibration remove point) |
| `.btn-ghost` | `transparent` / `--color-slate-600` / `transparent` | `--color-slate-100`, text `--color-slate-900` | `--color-slate-200` | Low-emphasis links/actions (`#btn-clear-seq-log`, `#btn-close-interlock-modal`, `#btn-post-rec-edit-session` with `.btn-link`) |
| `.btn-toggle` | Inactive: `--color-slate-200` / `--color-slate-600` / `--color-slate-300` | `--color-slate-300` | `translateY(1px)` | Stateful toggles: `.btn-toggle.active` → Teal (`--color-teal-700` / `#fff`) for `#btn-manual-interlock`; `.btn-toggle--amber.active` → Amber (`--color-warning-700` / `#fff`) for `#btn-manual-o2i-interlock` |

#### Universal State Rules (Applies to ALL `.btn`, `.tabs button`, `.interlock-tab`, `.v2-macro-btn`)
- **`:focus-visible`**: `outline: 2px solid var(--focus-ring-color); outline-offset: 2px;` (never `outline: none` without a replacement focus indicator!).
- **`:disabled`**: `opacity: 0.55; cursor: not-allowed; box-shadow: none; transform: none; pointer-events: auto;` (keeps native `title` tooltips readable when disabled, e.g., `#btn-edit-session` lock explanation).
- **`type` attribute**: Every `<button>` not submitting a `<form>` MUST declare `type="button"` (fixes 23+ missing `type` attributes across `index.html` and JS generators).
- **`.v2-action-bar` alignment**: Remove ad-hoc `margin-right: 10px` from `.action-btn` inside flex bars (rely solely on `gap: var(--space-2)`) and use uniform `.btn-md` (`32px` height) across all toolbar buttons.

---

### 3.2 Bundled Offline Inline SVG Icon System (`src/renderer/icons.js`)

A zero-dependency script `src/renderer/icons.js` loaded in `<head>` (or immediately before `renderer.js`) injects a hidden `<svg id="mpcs-icon-sprite" aria-hidden="true" style="display:none"><defs>...</defs></svg>` once on `DOMContentLoaded` and exports `window.UiIcons`:
- `window.UiIcons.iconHtml(name, { size = 14, className = '' } = {})` → `<svg class="ui-icon ..." width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#icon-${name}"></use></svg>`
- `window.UiIcons.createIcon(name, opts)` → DOM `SVGSVGElement`
- Shared stroke grammar: `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, `stroke-linecap="round"`, `stroke-linejoin="round"` (plus filled circle only for `record-dot`).

#### Complete Icon Replacement Mapping Table

| Current Mechanism | Exact Existing Symbol & Location(s) | Named SVG Sprite ID | Accessibility Rule |
| :--- | :--- | :--- | :--- |
| Color Emoji | `ℹ️` — `#btn-about-dialog` ([`index.html:1533`](../src/renderer/index.html:1533)) | `icon-info` | `aria-hidden="true"` (paired with `About`) |
| Monochrome Glyph | `⚠` — `#session-bar-bench` ([`index.html:1542`](../src/renderer/index.html:1542)) | `icon-alert-triangle` | `aria-hidden="true"` (paired with status text) |
| Color Emoji | `🔒` — `#session-lock-note` ([`index.html:1545`](../src/renderer/index.html:1545)) | `icon-lock` | `aria-hidden="true"` (paired with `Locked`) |
| Color Emoji | `✏️` — `#btn-edit-session` ([`index.html:1546`](../src/renderer/index.html:1546), [`renderer.js:2012`](../src/renderer/renderer.js:2012)) | `icon-edit` | `aria-hidden="true"` (paired with `Edit Session`) |
| Monochrome Glyph | `⚙` — `#btn-edit-session` bench ([`renderer.js:2012`](../src/renderer/renderer.js:2012)), `#btn-interlock-rules` ([`index.html:1603`](../src/renderer/index.html:1603)) | `icon-settings` | `aria-hidden="true"` (paired with label) |
| Color Emoji | `🔴` — `#btn-start-record` ([`index.html:1584`](../src/renderer/index.html:1584)) | `icon-record-dot` | `aria-hidden="true"` (paired with `Start Recording`) |
| Monochrome Glyph | `⏹` — `#btn-stop-record` ([`index.html:1585`](../src/renderer/index.html:1585)), `#btn-stop-seq` ([`index.html:2588`](../src/renderer/index.html:2588)) | `icon-stop` | `aria-hidden="true"` (paired with label) |
| Color Emoji | `📊` — `#btn-save-excel` ([`index.html:1596`](../src/renderer/index.html:1596)), `#btn-export-seq-excel` ([`index.html:2661`](../src/renderer/index.html:2661)), `#btn-export-session-excel` ([`index.html:2967`](../src/renderer/index.html:2967)) | `icon-file-spreadsheet` | `aria-hidden="true"` (paired with label) |
| Color Emoji | `🔗` — `#btn-manual-interlock` ON ([`index.html:1601`](../src/renderer/index.html:1601), [`renderer.js:485`](../src/renderer/renderer.js:485)) | `icon-link` | `aria-hidden="true"` (text `Redundant Interlock: ON` preserved) |
| Color Emoji | `🔓` — `#btn-manual-interlock` OFF ([`renderer.js:491`](../src/renderer/renderer.js:491)) | `icon-unlink` | `aria-hidden="true"` (text `Redundant Interlock: OFF` preserved) |
| Color Emoji | `⚡` — `#btn-manual-o2i-interlock` ([`index.html:1602`](../src/renderer/index.html:1602), [`renderer.js:503,509`](../src/renderer/renderer.js:503)), Sequence header ([`index.html:2553`](../src/renderer/index.html:2553)) | `icon-zap` | `aria-hidden="true"` (text `Auto-Feedback (O→I): ON/OFF` preserved) |
| Monochrome Glyph | `▾` / `▸` — `#macro-panel-icon` ([`index.html:1609`](../src/renderer/index.html:1609), [`renderer.js:1337`](../src/renderer/renderer.js:1337)) | `icon-chevron-down` (CSS `transform: rotate(-90deg)` when collapsed) | `aria-hidden="true"` on icon; `aria-expanded` on button |
| Monochrome Glyph | `●` — Macro section headers ([`index.html:1617,1625`](../src/renderer/index.html:1617)) | CSS `.section-indicator-dot` (or `icon-dot`) | `aria-hidden="true"` |
| Color Emoji | `📂` — `#btn-import-custom-seq` ([`index.html:2579`](../src/renderer/index.html:2579)) | `icon-folder-open` | `aria-hidden="true"` |
| Monochrome Glyph | `▶` — `#btn-start-seq` ([`index.html:2582`](../src/renderer/index.html:2582)), `#btn-session-submit` ([`index.html:3112`](../src/renderer/index.html:3112)), Resume ([`renderer.js:2687`](../src/renderer/renderer.js:2687)) | `icon-play` | `aria-hidden="true"` |
| Monochrome Glyph | `⏸` — `#btn-pause-resume-seq` ([`index.html:2585`](../src/renderer/index.html:2585), [`renderer.js:2692,2697`](../src/renderer/renderer.js:2692)), `#seq-pause-banner` ([`index.html:2606`](../src/renderer/index.html:2606)) | `icon-pause` | `aria-hidden="true"` |
| Monochrome Glyph | `⏱` — `#seq-watchdog-indicator` ([`index.html:2620`](../src/renderer/index.html:2620)) | `icon-clock` | `aria-hidden="true"` |
| Color Emoji | `🔄` — `#btn-refresh-history` ([`index.html:2672`](../src/renderer/index.html:2672)), `#btn-session-new-unit` ([`index.html:3078`](../src/renderer/index.html:3078)), `#btn-reset-desired` (optional leading icon) | `icon-refresh` | `aria-hidden="true"` |
| Color Emoji | `💾` — `#btn-session-submit` edit mode ([`renderer.js:1956`](../src/renderer/renderer.js:1956)) | `icon-save` | `aria-hidden="true"` |
| Monochrome Glyph | `×` — `#btn-close-interlock-modal` ([`index.html:3130`](../src/renderer/index.html:3130)), interlock target remove ([`renderer.js:656`](../src/renderer/renderer.js:656)) | `icon-x` | **Icon-only button:** MUST keep `aria-label="Close Interlock Rules"` / `aria-label="Remove target"` |
| ASCII Character | `X` — Calibration data-point remove ([`renderer.js:3927`](../src/renderer/renderer.js:3927)) | `icon-x` | **Icon-only button:** ADD `type="button"` + `aria-label="Remove data point"` + `title="Remove data point"` |
| ASCII Character | `+` — `#btn-add-point` ([`index.html:2853`](../src/renderer/index.html:2853)), `#btn-add-interlock-rule` ([`index.html:3147`](../src/renderer/index.html:3147)), `#btn-add-interlock-target` ([`index.html:3209`](../src/renderer/index.html:3209)) | `icon-plus` | `aria-hidden="true"` (paired with `Add Point` / `Add Rule` / `Add Target Pin`) |
| ASCII Character | `W` — Raw Register Write ([`renderer.js:3392`](../src/renderer/renderer.js:3392)) | Text label `Write` + `icon-upload` (or `icon-send`) | Visible text `Write` preserves `hasText: "W"` in [`signal-mapping-and-io.spec.js:168`](../tests/e2e/signal-mapping-and-io.spec.js:168) |

*Note on CSS animated dots:* `.rec-dot` (recording/polling pulse) and `.v2-feedback-dot` (hardware confirmation state) remain pure CSS status dots rather than SVG icons. Raster brand assets (`assets/icon.png`, `assets/logo.png`) remain `<img>` elements.

---

### 3.3 Modal Shell, `ModalStack` & In-App Confirm / Choice Dialog (`src/renderer/ui-primitives.js`)

#### `window.ModalStack` Contract
Replaces all scattered `modal.style.display = "flex"/"none"` toggles and the two conflicting global `document.addEventListener("keydown")` Escape handlers ([`renderer.js:115`](../src/renderer/renderer.js:115) and [`renderer.js:1021`](../src/renderer/renderer.js:1021)).

- **Stack Behavior:**
  - Maintains `stack = []` of `{ el, onClose, dismissOnEsc, dismissOnBackdrop, beforeEsc, triggerEl }`.
  - `ModalStack.open(el, opts)`:
    - Captures `triggerEl = document.activeElement` (unless overridden).
    - Removes any existing entry for `el` and pushes to top.
    - Assigns `el.style.zIndex = String(10000 + (stack.length - 1) * 10)` so stacked modals (e.g., `#modal-session-setup` opened from `#modal-post-recording`, or `#modal-app-dialog` opened from `#modal-interlock-rules`) ALWAYS paint above their parent modal.
    - Ensures `role="dialog"` and `aria-modal="true"` are present on `el`.
    - Sets `el.classList.add("is-open")` (`display: flex`) and focuses the initial target or first focusable descendant.
  - `ModalStack.close(el)`:
    - Removes `el` from `stack`, removes `.is-open` (`display: none`), clears inline `zIndex`, and restores focus to `triggerEl` if still visible/enabled (or to the new top modal if one remains underneath).
  - **Single Global `keydown` Listener:**
    - **`Escape`**: Inspects **strictly `stack[stack.length - 1]`**. Calls `top.beforeEsc()` if provided (e.g., Interlock modal closes sub-form `#interlock-rule-form` before closing the modal; Session modal returns `false` when `sessionModalMode === "startup"`). Otherwise, if `top.dismissOnEsc !== false`, closes **only** `top` and stops propagation. Fixes the stacked `#modal-post-recording` + `#modal-session-setup` double-close bug.
    - **`Tab` / `Shift+Tab`**: Traps focus strictly inside the focusable elements of `stack[stack.length - 1].el`.
  - **Backdrop Click**: Delegated click handler on `.modal-overlay`: if `e.target === top.el` and `top.dismissOnBackdrop !== false`, closes `top`.

#### Modal Policy Matrix (All 5 Application Modals)

| Modal ID | `role` / `aria-labelledby` | `dismissOnEsc` | `dismissOnBackdrop` | Special Hook |
| :--- | :--- | :---: | :---: | :--- |
| `#modal-session-setup` | `dialog` / `#session-modal-title` | Dynamic (`false` in `startup`, `true` in `edit`/`intercept`) | Dynamic (`false` in `startup`, `true` in `edit`/`intercept`) | Focuses first empty field; returns focus to `#btn-edit-session` or parent modal |
| `#modal-interlock-rules` | `dialog` / `#interlock-modal-title` | `true` | `true` | `beforeEsc`: closes open `#interlock-rule-form` first |
| `#modal-post-recording` | `dialog` / `#post-rec-modal-title` *(add ID)* | `true` | `true` *(fixes ignored backdrop)* | Stays open underneath `#modal-session-setup` when editing provenance |
| `#modal-about` | `dialog` / `#about-modal-title` *(add ID)* | `true` | `true` | Focuses `#btn-close-about-modal` |
| `#modal-app-dialog` *(new)* | `alertdialog` / `#app-dialog-title` | `true` (resolves `cancel`/`false`) | `true` (resolves `cancel`/`false`) | Stacks above any open modal via `ModalStack` |

#### Reusable In-App Confirm & Choice Dialog (`#modal-app-dialog`)
```html
<div id="modal-app-dialog" class="modal-overlay" role="alertdialog" aria-modal="true"
     aria-labelledby="app-dialog-title" aria-describedby="app-dialog-message">
  <div class="modal-content modal-content--dialog">
    <div class="app-dialog-header">
      <span id="app-dialog-icon" class="app-dialog-icon" aria-hidden="true"></span>
      <h3 id="app-dialog-title" class="modal-title">Confirm Action</h3>
    </div>
    <p id="app-dialog-message" class="app-dialog-message"></p>
    <div id="app-dialog-actions" class="modal-actions">
      <!-- Rendered dynamically by AppDialog.confirm / AppDialog.choice -->
    </div>
  </div>
</div>
```

- **`window.AppDialog.confirm({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', variant = 'primary' | 'danger' | 'warning' })`** → `Promise<boolean>`
  - Renders `#btn-app-dialog-cancel` (`.btn.btn-md.btn-secondary`) and `#btn-app-dialog-confirm` (`.btn.btn-md.btn-${variant}`).
  - Focuses Cancel by default when `variant === 'danger'` (preventing accidental Enter confirmation on destructive actions) and Confirm otherwise.
- **`window.AppDialog.choice({ title, message, choices: [{ id, label, variant, testId }], cancelText = 'Cancel' })`** → `Promise<string | null>`
  - Returns the chosen button's `id` or `null` on Cancel / Escape / Backdrop click.

#### Complete Replacement Table for All 8 Native `alert()` / `confirm()` Calls

| # | Current Call Site (`src/renderer/renderer.js`) | Current Native Dialog | Replacement Primitive | E2E Impact |
| :-: | :--- | :--- | :--- | :--- |
| 1 | [`renderer.js:912`](../src/renderer/renderer.js:912) | `window.confirm('Delete interlock rule "..."?')` | `AppDialog.confirm({ title: 'Delete Interlock Rule', message, confirmText: 'Delete Rule', variant: 'danger' })` | Update [`interlock-engine.spec.js:269`](../tests/e2e/interlock-engine.spec.js:269) |
| 2 | [`renderer.js:1077`](../src/renderer/renderer.js:1077) | `window.confirm('OK = REPLACE / Cancel = MERGE')` *(no abort!)* | `AppDialog.choice({ title: 'Import Interlock Rules', message: 'Choose how to apply imported JSON rules:', choices: [{ id: 'merge', label: 'Merge with Existing', variant: 'primary' }, { id: 'replace', label: 'Replace All Rules', variant: 'danger' }], cancelText: 'Cancel' })` — `null` aborts cleanly! | Add new 3-way unit/E2E coverage in Phase 3 |
| 3 | [`renderer.js:1098`](../src/renderer/renderer.js:1098) | `window.confirm('Reset all interlock rules to factory defaults?...')` | `AppDialog.confirm({ title: 'Reset Interlock Rules', message, confirmText: 'Reset to Defaults', variant: 'danger' })` | Update [`interlock-engine.spec.js:272`](../tests/e2e/interlock-engine.spec.js:272) |
| 4 | [`renderer.js:2547`](../src/renderer/renderer.js:2547) | `confirm('Reset Manual Dashboard to the active profile default state?...')` | `AppDialog.confirm({ title: 'Reset Manual Outputs to Default', message, confirmText: 'Reset Outputs', variant: 'warning' })` | Update [`ui-audit.spec.js:633`](../tests/e2e/ui-audit.spec.js:633), [`sequence-engine.spec.js:852`](../tests/e2e/sequence-engine.spec.js:852), [`macro-switches.spec.js:403`](../tests/e2e/macro-switches.spec.js:403) |
| 5 | [`renderer.js:3340`](../src/renderer/renderer.js:3340) | `alert('No test run available to export.')` | `window.showStatus('No test run available to export.', { type: 'warning' })` *(non-blocking typed status)* | None (no E2E expects native alert here) |
| 6 | [`renderer.js:3451`](../src/renderer/renderer.js:3451) | `confirm('Delete register?')` | `AppDialog.confirm({ title: 'Delete Raw Register', message: 'Delete this raw Modbus register definition?', confirmText: 'Delete', variant: 'danger' })` | Legacy Raw Registers tab |
| 7 | [`renderer.js:3567`](../src/renderer/renderer.js:3567) | `confirm('Are you sure you want to delete this device?')` | `AppDialog.confirm({ title: 'Delete Device', message: 'Delete this device and all cascaded signal mappings?', confirmText: 'Delete Device', variant: 'danger' })` | Update [`signal-mapping-and-io.spec.js:258`](../tests/e2e/signal-mapping-and-io.spec.js:258) |
| 8 | [`renderer.js:3756`](../src/renderer/renderer.js:3756) | `confirm('Delete signal?')` | `AppDialog.confirm({ title: 'Delete Mapped Signal', message: 'Delete this mapped signal?', confirmText: 'Delete', variant: 'danger' })` | Legacy Signal Mapping tab |

---

### 3.4 Notification, Status Bar & Banner Contract

#### Typed `window.showStatus(message, optionsOrIsError)`
Backward-compatible signature in [`src/renderer/renderer.js`](../src/renderer/renderer.js:25):
```js
window.showStatus = function (message, optionsOrIsError = false) {
  const opts = typeof optionsOrIsError === "object" && optionsOrIsError !== null
    ? optionsOrIsError
    : { type: optionsOrIsError ? "error" : "info" };
  const type = opts.type || "info"; // 'info' | 'success' | 'warning' | 'error'
  const durationMs = opts.durationMs ?? (type === "error" ? 6000 : 4000);
  // Applies data-status-type="info|success|warning|error" on #bottom-status-bar (no inline backgroundColor)
  // Sets bar.title = message so truncated text is inspectable on hover
};
```
- **Visual Styles (via `[data-status-type]` CSS, never inline `.style.backgroundColor`):**
  - `info` (default/ready): `--color-slate-800` bg, `--color-slate-50` text (`14.2:1`)
  - `success`: `--color-success-700` bg, `--color-white` text (`5.10:1`)
  - `warning`: `--color-warning-500` bg, `--color-slate-900` text (`8.10:1`)
  - `error`: `--color-danger-700` bg, `--color-white` text (`6.52:1`)
- **Overflow Fix (resolves `UI-07-status-bar-overflow` at `800×600`):**
  ```css
  #bottom-status-bar {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  ```
- **ARIA Live Region:** Add `role="status"` and `aria-live="polite"` (switched to `aria-live="assertive"` on `type === 'error'`).

#### Verified Untyped Error / Validation Call Sites to Fix (17 Sites)
All of the following currently omit `isError = true` (rendering error/validation messages in neutral `#333`):
1. [`src/renderer/renderer.js:3413`](../src/renderer/renderer.js:3413) — `"Select device first"` → `{ type: 'warning' }`
2. [`src/renderer/renderer.js:3428`](../src/renderer/renderer.js:3428) — `"Select device first"` → `{ type: 'warning' }`
3. [`src/renderer/renderer.js:3430`](../src/renderer/renderer.js:3430) — `"Enter value to write"` → `{ type: 'warning' }`
4. [`src/renderer/renderer.js:3463`](../src/renderer/renderer.js:3463) — `"Select a device from the left panel first."` → `{ type: 'warning' }`
5. [`src/renderer/renderer.js:3472`](../src/renderer/renderer.js:3472) — `"Protocol Address must be between 0 and 49999."` → `{ type: 'error' }`
6. [`src/renderer/renderer.js:3587`](../src/renderer/renderer.js:3587) — `"Key 1 Value must be a valid 16-bit hex value."` → `{ type: 'error' }`
7. [`src/renderer/renderer.js:3591`](../src/renderer/renderer.js:3591) — `"Key 2 Value must be a valid 16-bit hex value."` → `{ type: 'error' }`
8. [`src/renderer/renderer.js:3803`](../src/renderer/renderer.js:3803) — `"Read Register must be between 0 and 49999."` → `{ type: 'error' }`
9. [`src/renderer/renderer.js:3826`](../src/renderer/renderer.js:3826) — `"Scale Register must be between 0 and 49999."` → `{ type: 'error' }`
10. [`src/renderer/renderer.js:3834`](../src/renderer/renderer.js:3834) — `"Offset Register must be between 0 and 49999."` → `{ type: 'error' }`
11. [`src/renderer/renderer.js:3842`](../src/renderer/renderer.js:3842) — `"Deadzone Register must be between 0 and 49999."` → `{ type: 'error' }`
12. [`src/renderer/renderer.js:3862`](../src/renderer/renderer.js:3862) — `"Please select a valid device."` → `{ type: 'error' }`
13. [`src/renderer/renderer.js:3978`](../src/renderer/renderer.js:3978) — `"Please fill in at least 2 valid numeric data points..."` → `{ type: 'error' }`
14. [`src/renderer/renderer.js:4008`](../src/renderer/renderer.js:4008) — `"Select a signal first."` (Zero Device) → `{ type: 'warning' }`
15. [`src/renderer/renderer.js:4022`](../src/renderer/renderer.js:4022) — `"Select a signal first."` (Program) → `{ type: 'warning' }`
16. [`src/renderer/renderer.js:4029`](../src/renderer/renderer.js:4029) — `"Invalid m, c, or deadzone values."` → `{ type: 'error' }`
17. [`src/renderer/macro-switches.js:766`](../src/renderer/macro-switches.js:766) — `"Macro ... — some devices offline, no writes attempted."` → `{ type: 'warning' }` (while success calls at `renderer.js:776, 1066, 1084, 1102, 2148, 2480, 2523, 3349, 3439, 4015, 4050` adopt `{ type: 'success' }`).

#### Banner Coordination
All inline banners (`#active-session-bar.is-bench`, `#session-pending-banner`, `#session-hw-notice`, `#seq-pause-banner`, `#recording-live-banner`) consume the same semantic token triples (`--color-{warning|danger|info}-{50/100, 500/600, 800/900}`), and `#session-hw-notice` gains an explicit dismiss button (`×` SVG with `aria-label="Dismiss notice"`).

---

### 3.5 Forms, Tables, Tabs & Calibration UX Normalization

1. **Tabs (`.tabs`):**
   - Replace legacy `float: left; overflow: hidden; background: #e9e9e9; border-bottom: 2px solid #007bff` with Flexbox (`display: flex; gap: 2px; background: var(--color-slate-200)`), Brand Navy active indicator (`border-bottom: 2px solid var(--color-brand-700); color: var(--color-brand-700); font-weight: 600`), explicit `type="button"`, and `:focus-visible`.
2. **Forms (`.form-control`):**
   - Unified `height: 32px`, `padding: 5px 10px`, `border: 1px solid var(--border-default)`, `border-radius: var(--radius-sm)`, `background: var(--bg-surface-subtle)`, hover `--border-strong`, focus `--color-brand-700` + focus ring, invalid `.input-invalid` (`--color-danger-600` border + `--color-danger-50` bg). Replaces imperative `el.style.outline = "2px solid #dc3545"` in Calibration (`renderer.js:3960`) with `.input-invalid`.
3. **Tables (`.data-table`):**
   - Remove deprecated HTML `border="1"` attributes from Calibration, Device Registry, Signal Mapping, and Raw Registers tables; apply unified `.data-table` styles (sticky `--color-slate-100` header, `1px solid var(--border-subtle)` horizontal dividers, subtle `--color-slate-50` zebra striping, `--color-brand-50` hover, `--color-brand-100` selected row — replacing jarring `#ffd966`/`#ffc107` yellow row hover/selection!).
4. **Calibration Dashboard Polish (`#calibration-dashboard`):**
   - **Step Numbering Alignment** (fixes `UI-03-cal-step-numbering` & restores [`tests/e2e/pages/CalibrationPage.js:18`](../tests/e2e/pages/CalibrationPage.js:18) compatibility):
     - `#btn-cal-zero`: **`1. Zero Device (Scale=1, Offset=0, DZ=0)`**
     - `#btn-cal-calculate`: **`2. Calculate Line`** *(matches `CalibrationPage.js:18` exact locator!)*
     - `#btn-cal-program`: **`3. Program & Handshake`** *(matches `CalibrationPage.js:20` exact locator!)*
     - History section `<h3>`: **`Calibration History`** *(removes duplicate `3.` prefix)*
   - **Data Points Container (`#data-points-container`)**: Raise `max-height` from `70px` to `180px` (fixes `UI-07-calibration-datapoints-clip` where 3 rows clipped vertically) and style `.cal-point-row` with flex alignment, `.form-control`, and `.btn.btn-icon.btn-danger-outline` with `icon-x` + `aria-label="Remove data point"`.
   - **Keyboard-Accessible History List (`#cal-history-list`):** Keep `<li>` elements so `CalibrationPage.historyListItems` (`#cal-history-list li`) stays intact, but render each row's interactive content as `<button type="button" class="cal-history-item tabular-nums">...</button>` instead of `<li style="color: blue; cursor: pointer" onclick=...>`.
5. **Macro Panel Header (`#btn-toggle-macro-panel`):**
   - Convert `<div role="button" id="btn-toggle-macro-panel" aria-pressed="false">` ([`index.html:1608`](../src/renderer/index.html:1608)) into a native `<button type="button" class="v2-macro-header" id="btn-toggle-macro-panel" aria-expanded="true" aria-controls="v2-macro-body">` so `Tab`, `Enter`, and `Space` work natively and `macro-switches.spec.js:416` (`aria-expanded`) continues passing.

---

## 4. E2E Selector, Legacy Tab & Dialog Compatibility Matrix

### 4.1 Preserved Selectors & Invariants (DO NOT BREAK)

| Surface | Preserved IDs / Classes / Text / Attributes | Verified Consumer(s) |
| :--- | :--- | :--- |
| **Global Shell & Tabs** | `#app-version`, `#about-modal-version` (exact `v${pkgVersion}`), `#app-footer`, `#bottom-status-bar`, `#network-interface-select`, `#btn-network-connect`, `#btn-network-disconnect`, `#btn-network-refresh`, `#live-device-status`, `#tab-manual-v2`, `#tab-sequence`, `#tab-calibration` | [`ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js), [`sequence-engine.spec.js`](../tests/e2e/sequence-engine.spec.js) |
| **Active Session Bar & Setup Modal** | `#active-session-bar` (`.is-visible`, `.is-bench`), `#session-bar-chips`, `#session-bar-bench`, `#btn-edit-session`, `#session-lock-note`, `#modal-session-setup`, `#session-modal-title`, `#card-spec-v2/v3`, `#card-loco-*`, `#card-aux-*`, `#card-dbr-*`, `#dip-i80..i83`, `#err-session-*`, `#session-footer-hint`, `#btn-session-submit`, `#btn-session-cancel`, `#btn-session-bench`, `#btn-session-new-unit`, `#session-prefill-banner`, `#session-pending-banner` | [`session-setup.spec.js`](../tests/e2e/session-setup.spec.js), [`session-helper.js`](../tests/e2e/helpers/session-helper.js) |
| **Manual Dashboard v2** | `#manual-dashboard-v2`, `#manual-lockout`, `#btn-start-record`, `#btn-stop-record`, `#recording-live-banner`, `#btn-save-excel`, `#btn-reset-desired` (`title` includes `V2`/`V3`), `#btn-manual-interlock` (`.active` + text `Redundant Interlock: ON/OFF`), `#btn-manual-o2i-interlock` (`.active` + text `Auto-Feedback (O→I): ON/OFF`), `#btn-interlock-rules`, `.v2-do-switch` (exact `className === "v2-do-switch"` & `64×64` rect on `#en_amp-1`), `#en_amp-fb-1`, `.v2-feedback-dot` (`.pending`/`.mismatch`/`.fault`) | [`sequence-engine.spec.js`](../tests/e2e/sequence-engine.spec.js), [`interlock-engine.spec.js`](../tests/e2e/interlock-engine.spec.js), [`dashboard-exporter.js`](../src/renderer/dashboard-exporter.js:817) |
| **Macro Panel** | `#btn-toggle-macro-panel` (`aria-expanded`), `#macro-*` (`data-state="on|off|partial"`), `.v2-macro-btn`, `#macro-grid-initial-healthy`, `#macro-grid-multi-di` | [`macro-switches.spec.js`](../tests/e2e/macro-switches.spec.js) |
| **Interlock Rules Modal** | `#modal-interlock-rules`, `#btn-close-interlock-modal`, `#btn-add-interlock-rule`, `#interlock-rule-form`, `#interlock-form-*`, `.interlock-target-row`, `.interlock-target-tag`, `.interlock-target-value`, `#btn-save-interlock-rule`, `#interlock-rules-tbody tr[data-rule-id]`, `.interlock-rule-enabled`, `button` with text `Delete`, `#btn-reset-interlock-rules` | [`interlock-engine.spec.js`](../tests/e2e/interlock-engine.spec.js) |
| **Sequence Execution** | `#sequence-dashboard`, `#seq-select`, `#btn-import-custom-seq`, `#btn-start-seq`, `#btn-pause-resume-seq` (`.is-paused`, text `Pause`/`Resume`), `#btn-stop-seq`, `.seq-toolbar-actions`, `#seq-active-badge`, `#seq-pause-banner`, `#seq-verdict-badge`, `#seq-status-text`, `#seq-steps-tbody`, `#seq-log-box`, `#btn-clear-seq-log`, `#btn-export-seq-excel`, `#btn-refresh-history`, `#seq-history-tbody` | [`sequence-engine.spec.js`](../tests/e2e/sequence-engine.spec.js), [`ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js) |
| **Post-Recording & About Modals** | `#modal-post-recording`, `#btn-post-rec-edit-session`, `#btn-export-session-excel`, `#btn-close-export-modal`, `#modal-about`, `#btn-about-dialog`, `#btn-close-about-modal` | [`ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js), [`session-setup.spec.js`](../tests/e2e/session-setup.spec.js) |
| **Calibration** | `#calibration-dashboard`, `#cal-target-list`, `#active-cal-target`, `#cal-active-m/c/dz`, `#btn-cal-zero`, `#data-points-container`, `.pt-x`, `.pt-y`, `#btn-add-point`, `#btn-cal-calculate` (text `2. Calculate Line`), `#cal-input-dz`, `#cal-calc-m`, `#cal-calc-c`, `#btn-cal-program` (text `3. Program & Handshake`), `#cal-history-list li` | [`calibration.spec.js`](../tests/e2e/calibration.spec.js), [`CalibrationPage.js`](../tests/e2e/pages/CalibrationPage.js), [`ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js) |
| **Hidden Legacy Tabs (Preserved)** | `#manual-dashboard` + `#canvas-container` + `window.renderManualDashboard()` + `.canvas-widget` + `.number-display`; `#device-registry` + `#dev-*` + `#device-list` + `Save Device`; `#raw-registers` + `#raw-dev-list` + `#raw-reg-list` + `Write` (matches `hasText: "W"`) + `Read`; `#signal-mapping` + `#cal-sig-*` + `#signal-list` + `Save Signal` | [`scale-load.spec.js`](../tests/e2e/scale-load.spec.js), [`device-registry.spec.js`](../tests/e2e/device-registry.spec.js), [`signal-mapping-and-io.spec.js`](../tests/e2e/signal-mapping-and-io.spec.js), [`DeviceRegistryPage.js`](../tests/e2e/pages/DeviceRegistryPage.js) |

### 4.2 E2E Native `dialog` Hooks Requiring Coordinated Phase 3 Updates

| E2E Spec | Current Hook | Action Triggering Dialog | Phase 3 Coordinated Update |
| :--- | :--- | :--- | :--- |
| [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js:633) | `window.once("dialog", d => d.dismiss())` | `#btn-reset-desired` click | Click `#btn-reset-desired`, await `#modal-app-dialog` visible, click `#btn-app-dialog-cancel`, assert hidden; add global zero-native-dialog probe |
| [`tests/e2e/interlock-engine.spec.js`](../tests/e2e/interlock-engine.spec.js:81) | `window.on("dialog", d => d.accept())` | Delete rule (line 269) & Reset Defaults (line 272) | Replace native hook with `confirmAppDialog(window)` helper after clicking Delete and `#btn-reset-interlock-rules`; add 3-way import choice test |
| [`tests/e2e/sequence-engine.spec.js`](../tests/e2e/sequence-engine.spec.js:58) | `window.on("dialog", d => d.accept())` | `#btn-reset-desired` click (line 852) | Call `confirmAppDialog(window)` after clicking `#btn-reset-desired` |
| [`tests/e2e/macro-switches.spec.js`](../tests/e2e/macro-switches.spec.js:95) | `window.on("dialog", d => d.accept())` | `#btn-reset-desired` click (line 403) | Call `confirmAppDialog(window)` after clicking `#btn-reset-desired` |
| [`tests/e2e/signal-mapping-and-io.spec.js`](../tests/e2e/signal-mapping-and-io.spec.js:31) | `window.on("dialog", d => d.accept())` | Delete device (line 258) | Call `confirmAppDialog(window)` after clicking Delete |
| [`tests/e2e/device-registry.spec.js`](../tests/e2e/device-registry.spec.js:21), [`calibration.spec.js`](../tests/e2e/calibration.spec.js:21), [`scale-load.spec.js`](../tests/e2e/scale-load.spec.js:70) | Defensive `window.on("dialog", ...)` | None currently fire | Remove obsolete native listeners or replace with fail-on-native-dialog probe |
| [`tests/e2e/session-setup.spec.js`](../tests/e2e/session-setup.spec.js:54) | Zero-dialog probe `expect(probe.dialogs).toEqual([])` | Already asserts 0 native dialogs | Keep unchanged (remains green) |

Introduce a small shared helper `tests/e2e/helpers/dialog-helper.js` exporting `confirmAppDialog(win)`, `cancelAppDialog(win)`, and `chooseAppDialogOption(win, choiceId)`.

### 4.3 Window `minWidth`/`minHeight` Coordination with `640×480` E2E Viewports
Setting `minWidth: 800, minHeight: 600` in [`src/main.js`](../src/main.js:973) resolves `UI-07-no-window-min-size` ([`ui-audit.spec.js:1242`](../tests/e2e/ui-audit.spec.js:1242)). However, [`ui-audit.spec.js:18`](../tests/e2e/ui-audit.spec.js:18) (`setAppViewport`) and [`session-setup.spec.js:464`](../tests/e2e/session-setup.spec.js:464) (`resizeTo`) currently resize the window below `800×600` to `640×480` to stress-test narrow layouts.
- **Coordination Rule (Phase 1):** In `src/main.js`, set `minWidth: 800, minHeight: 600`. In `ui-audit.spec.js` `UI-07`, verify `getMinimumSize()` returns `[800, 600]`. In `setAppViewport` (`ui-audit.spec.js`) and `resizeTo` (`session-setup.spec.js`), when testing sub-minimum stress viewports (`w < 800 || h < 600`), either restrict responsive stress tests to `>= 800×600` (matching the enforced window floor) OR transiently call `bw.setMinimumSize(0, 0)` inside the test resize helper and restore `[800, 600]` afterward so `UI-07` verifies the true production floor while keeping `640×480` responsive coverage intact.

---

## 5. Four-Phase Incremental Migration Plan

```mermaid
flowchart LR
    P1[Phase 1: Tokens, Modular CSS, Contrast & Window Floor] --> P2[Phase 2: Unified Buttons, SVG Icons, Forms, Tables, Tabs]
    P2 --> P3[Phase 3: ModalStack, AppDialog, Typed Status Bar]
    P3 --> P4[Phase 4: Inline Style Purge, Calibration Polish & Governance]
```

Each phase is independently shippable, preserves full application functionality, and passes automated verification before advancing.

---

### Phase 1 — Design Tokens, Modular CSS Extraction, Contrast & Window Floor

**Goal:** Establish the zero-build CSS foundation, fix immediate WCAG AA contrast / typography / severity defects, remove dead CSS, and configure the window minimum size.

**Files Created / Modified:**
- **Create** `src/renderer/styles/tokens.css` — full `:root` token sheet (§2.1).
- **Create** `src/renderer/styles/base.css` — base typography, `[hidden]` rules, `.tabular-nums`, `:focus-visible` defaults, `#app-footer`, `#bottom-status-bar` (single-line ellipsis fix for `UI-07`).
- **Create** `src/renderer/styles/components.css` — modal base shell, cards, banners, `.data-table`, `.form-control`, `.badge`, and initial `.btn` foundation.
- **Create** `src/renderer/styles/views.css` — extracted rules for Active Session Bar, Manual Dashboard v2, Macro Panel, Sequence Execution, Calibration, Interlock Rules Modal, and preserved legacy tabs.
- **Modify** [`src/renderer/index.html`](../src/renderer/index.html):
  - Replace the 1,510-line `<style>` block with 4 ordered `<link rel="stylesheet" href="./styles/...">` tags.
  - Fix `.session-seg-sub` font size/styling (§2.3).
  - Fix WCAG AA contrast defects: `.seq-btn-pause` dark ink on `--color-warning-500`, empty sequence table cells (`--text-muted` `#64748b`), green CTAs (`--color-success-700` `#15803d`), and split dark-footer vs light-modal `.external-link` colors (removing `#modal-about` link hack).
  - Reconcile `.v2-feedback-dot.mismatch` (amber `--color-warning-600`) and `.v2-feedback-dot.fault` (red `--color-danger-600` + dark ring + pulse) plus `.v2-mismatch` amber outline (§2.4).
  - Remove confirmed dead CSS selectors: `.v2-label-toggle-group`, `.btn-label-toggle`, `.modal-form-group`, `#session-intercept-banner`.
- **Modify** [`src/main.js`](../src/main.js:973) — add `minWidth: 800, minHeight: 600` to `new BrowserWindow(...)` in `createWindow()`.
- **Modify** [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js) & [`tests/e2e/session-setup.spec.js`](../tests/e2e/session-setup.spec.js) — coordinate `640×480` stress resize helper with `[800, 600]` minimum size (§4.3).

**Verification Commands:**
```bash
npm run ci
npm test
npx playwright test tests/e2e/ui-audit.spec.js tests/e2e/session-setup.spec.js
```

**Phase 1 Exit Criteria:**
- `index.html` contains zero `<style>` tags.
- `UI-04`, `UI-06`, `UI-07` (status bar overflow & non-zero `minSize`), and `session-setup.spec.js` pass with zero console/page errors.

---

### Phase 2 — Unified Buttons, Offline SVG Icons, Forms/Tables/Tabs & `tabular-nums`

**Goal:** Eliminate the 7 disconnected button systems and 5 mixed icon mechanisms; normalize tabs, tables, and forms; add `tabular-nums` and full keyboard accessibility across interactive chrome.

**Files Created / Modified:**
- **Create** `src/renderer/icons.js` — bundled inline SVG `<symbol>` sprite + `window.UiIcons.iconHtml()` / `createIcon()` helper (§3.2).
- **Modify** `src/renderer/styles/components.css` & `src/renderer/styles/views.css` — complete `.btn` variant/size/state rules (`:hover`, `:active`, `:disabled`, `:focus-visible`), flex `.tabs`, `.data-table`, `.form-control`, `.ui-icon`.
- **Modify** [`src/renderer/index.html`](../src/renderer/index.html):
  - Load `<script src="./icons.js"></script>` before `renderer.js`.
  - Migrate all 42 static buttons across Header, Active Session Bar, Network Bar, `.v2-action-bar`, Sequence Toolbar, Calibration, Interlock Modal, Session Setup Modal, Post-Recording Modal, and About Modal to `.btn .btn-{size} .btn-{variant}` with explicit `type="button"` (or `type="submit"`).
  - Replace all static emojis/glyphs/ASCII icons with SVG icons per §3.2.
  - Convert `#btn-toggle-macro-panel` from `<div role="button">` to native `<button type="button">` preserving `aria-expanded` & `aria-controls`.
  - Remove HTML `border="1"` table attributes; apply `.data-table`, `.form-control`, and `.tabular-nums` to all ticking timers and numeric readouts.
  - Fix `#btn-network-refresh` `hidden="hidden"` / `style.display` conflict (flagged by `UI-02-refresh-hidden-attr`).
- **Modify** [`src/renderer/renderer.js`](../src/renderer/renderer.js):
  - Migrate all 12 JS-generated buttons (Interlock table Edit/Delete, target remove `×`, Calibration `Select` & data-point remove `X`, Raw Registers `Write`/`Read`/`Edit`/`Del`, Device Registry `Edit`/`Delete`/`Select`, Signal Mapping `Edit`/`Del`) to `.btn` classes + `type="button"` + `UiIcons` (keeping `Write` text for E2E `hasText: "W"` compatibility and adding `aria-label="Remove data point"` on Calibration row remove).
  - Replace emoji/inline-style updates in `updateManualInterlockButton()`, `updateO2iInterlockButton()`, `renderSessionBar()`, `openSessionModal()`, `setPauseResumeButton()`, and macro panel collapse toggle with CSS state classes (`.active`, `.is-bench-cta`, `.is-paused`, `.is-collapsed`) + `UiIcons`.

**Verification Commands:**
```bash
npm run ci
npm test
npx playwright test tests/e2e/ui-audit.spec.js tests/e2e/session-setup.spec.js tests/e2e/macro-switches.spec.js tests/e2e/interlock-engine.spec.js tests/e2e/sequence-engine.spec.js
```

**Phase 2 Exit Criteria:**
- Zero Unicode emojis or single-letter ASCII icons remain in active chrome buttons/headers.
- Every toolbar button aligns uniformly at `32px` height with visible `:focus-visible`, `:hover`, `:active`, and `:disabled` states.
- All active E2E suites pass without selector regressions.

---

### Phase 3 — Unified `ModalStack`, In-App Confirm / 3-Way Choice Dialog & Typed Notifications

**Goal:** Eliminate all 8 blocking native `alert()`/`confirm()` calls, fix modal stacking / ESC / focus-trap / ARIA defects, and upgrade `showStatus()` to typed severity levels across all 17 untyped call sites.

**Files Created / Modified:**
- **Create** `src/renderer/ui-primitives.js` — implements `window.ModalStack` (LIFO stacking z-index, top-only ESC, backdrop policy, `Tab` focus trap, focus return) and `window.AppDialog` (`confirm()`, `choice()`).
- **Modify** [`src/renderer/index.html`](../src/renderer/index.html):
  - Load `<script src="./ui-primitives.js"></script>` before `renderer.js`.
  - Add `#modal-app-dialog` markup (§3.3).
  - Add `role="dialog"`, `aria-modal="true"`, and heading IDs (`#post-rec-modal-title`, `#about-modal-title`) to `#modal-post-recording` and `#modal-about`.
  - Add `role="status"` and `aria-live="polite"` to `#bottom-status-bar`, plus dismiss button on `#session-hw-notice`.
- **Modify** [`src/renderer/renderer.js`](../src/renderer/renderer.js) & [`src/renderer/macro-switches.js`](../src/renderer/macro-switches.js):
  - Route all 4 existing modals (`#modal-session-setup`, `#modal-interlock-rules`, `#modal-post-recording`, `#modal-about`) through `ModalStack.open()` / `ModalStack.close()`; remove duplicate `keydown` Escape handlers (`renderer.js:115, 1021`).
  - Replace all 8 native `alert()`/`confirm()` calls per §3.3 table, including the 3-way **Merge with Existing / Replace All Rules / Cancel** interlock JSON import dialog.
  - Upgrade `window.showStatus()` to typed `info`/`success`/`warning`/`error` via `data-status-type` attribute (removing inline `bar.style.backgroundColor`), and update all 17 untyped validation/error/warning call sites (§3.4).
- **Create** `tests/e2e/helpers/dialog-helper.js` — `confirmAppDialog()`, `cancelAppDialog()`, `chooseAppDialogOption()`.
- **Modify** E2E specs per §4.2 (`tests/e2e/ui-audit.spec.js`, `interlock-engine.spec.js`, `sequence-engine.spec.js`, `macro-switches.spec.js`, `signal-mapping-and-io.spec.js`) to interact with `#modal-app-dialog` instead of native `dialog` events.

**Verification Commands:**
```bash
npm run ci
npm test
npx playwright test tests/e2e/ui-audit.spec.js tests/e2e/session-setup.spec.js tests/e2e/interlock-engine.spec.js tests/e2e/sequence-engine.spec.js tests/e2e/macro-switches.spec.js
```

**Phase 3 Exit Criteria:**
- `grep` for `\b(alert|confirm)\s*\(` across `src/renderer/` returns **0 matches**.
- Opening `#modal-session-setup` on top of `#modal-post-recording` and pressing `Escape` closes **only** `#modal-session-setup`, keeping `#modal-post-recording` open and focused.
- Interlock JSON import shows 3 distinct choices (`Merge with Existing`, `Replace All Rules`, `Cancel`), and clicking `Cancel` aborts without calling `importInterlockRules`.
- All 17 untyped error/validation messages display with red (`error`) or amber (`warning`) styling in `#bottom-status-bar`.

---

### Phase 4 — Inline Style Purge, Calibration Polish, `CONTEXT.md` & Automated Audit Guardrails

**Goal:** Eliminate remaining inline `style=""` and imperative `.style.*` presentation mutations across active views, polish Calibration UX, document the design system in `docs/CONTEXT.md`, and lock in automated regression tests.

**Files Modified:**
- **Modify** [`src/renderer/index.html`](../src/renderer/index.html) & [`src/renderer/renderer.js`](../src/renderer/renderer.js) & `src/renderer/styles/views.css`:
  - Replace remaining inline `style=""` presentation attributes across Header, Network Bar, Manual Dashboard v2 chrome, Macro Panel, Sequence Dashboard, Calibration Dashboard, Post-Recording Modal, and About Modal with semantic classes in `views.css` / `components.css` (retaining dynamic inline styles strictly for runtime geometry/data such as `#seq-progress-bar` width percentage and legacy v1 `.canvas-widget` `left`/`top` coordinates).
  - Replace imperative `.style.borderColor`/`.style.outline`/`.style.color` mutations in `renderer.js` (e.g., `validateCalibrationPoints()`, network status text color, verdict badge colors) with semantic classes (`.input-invalid`, `.status-connected`, `.verdict-pass/fail/aborted/paused/running`).
  - Complete Calibration UX fixes (§3.5): step labels (`1. Zero Device`, `2. Calculate Line`, `3. Program & Handshake`, `Calibration History`), `#data-points-container` `max-height: 180px`, and semantic `<button type="button" class="cal-history-item">` inside `#cal-history-list li`.
- **Modify** [`docs/CONTEXT.md`](../docs/CONTEXT.md):
  - Add a **UI Design System & Renderer Primitives** section referencing [ADR 0004](../docs/adr/0004-ui-design-system-and-primitives.md), the Light Industrial Workbench / hardware mimic boundary, token usage rules, `ModalStack`/`AppDialog`, and the updated `MISMATCH` (amber) vs `FAULT` (red) visual mapping.
- **Modify** [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js) — add automated governance checks (`UI-09` & `UI-10`):
  - **Zero native dialogs:** Global listener fails the run if any native `alert`/`confirm`/`prompt` fires.
  - **Button & a11y hygiene:** Every visible `<button>` in active chrome has explicit `type` attribute and non-empty accessible name (`textContent` or `aria-label`); no `<div role="button">` without `tabindex="0"`.
  - **WCAG AA contrast check:** Computed luminance contrast ≥ 4.5:1 on critical controls (`.seq-btn-pause`, `#btn-start-seq`, `#btn-session-submit`, `#bottom-status-bar`, empty table cells, `#modal-about` external link).
  - **Modal stack ESC isolation:** Open `#modal-post-recording` → click `#btn-post-rec-edit-session` → press `Escape` → assert `#modal-session-setup` is hidden while `#modal-post-recording` remains visible.
  - **Zero hardcoded inline color regressions:** Active tabs (`#manual-dashboard-v2` chrome, `#sequence-dashboard`, `#calibration-dashboard`, modals) contain zero inline `style` attributes declaring `background`, `background-color`, or `color` (excluding `#seq-progress-bar` width and `webaudio-*` elements).

**Verification Commands:**
```bash
npm run ci
npm test
npx playwright test tests/e2e/ui-audit.spec.js tests/e2e/session-setup.spec.js tests/e2e/calibration.spec.js tests/e2e/interlock-engine.spec.js tests/e2e/sequence-engine.spec.js tests/e2e/macro-switches.spec.js tests/e2e/scale-load.spec.js
```

**Phase 4 Exit Criteria:**
- All unit tests, Biome lint/format checks (`npm run ci`), and Playwright E2E suites pass cleanly.
- Calibration step numbering, history row keyboard navigation, and `UI-07` data-points container checks pass with zero audit findings.
- `tests/e2e/ui-audit.spec.js` enforces design-system, contrast, modal-stack, and zero-native-dialog invariants on every future run.
