# Startup Session Setup UX & Technical Architecture Specification

**Status:** Proposed Design  
**Target Artifact:** `plans/startup-session-setup-ux.md`  
**Related ADRs:**  
- [ADR 0002 — Manual Dashboard Local Export & Test Provenance](../docs/adr/0002-manual-dashboard-local-export-and-test-provenance.md)  
- [ADR 0003 — Sequence Engine Architecture & Safety Teardown](../docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md)

---

## 1. Executive Summary & Design Goals

### 1.1 Problem Statement
In the current MPCS Testbench Dashboard, **session-constant test parameters** are fragmented across three separate UI surfaces and two disjoint persistence mechanisms:

1. **Sequence Dashboard Toolbar (`.seq-toolbar`)** in [`src/renderer/index.html`](../src/renderer/index.html:1947) exposes four hardware/locomotive dropdowns (`#seq-hw-version`, `#seq-loco-type`, `#seq-loco-sel3`, `#seq-loco-sel4`) backed by `localStorage` keys (`manual_dashboard_label_version`, `sequence_loco_type`, `sequence_loco_sel3`, `sequence_loco_sel4`).
2. **Manual Dashboard Action Bar (`.v2-action-bar`)** in [`src/renderer/index.html`](../src/renderer/index.html:962) duplicates the `MPCS Spec` selector (`#btn-label-v2` / `#btn-label-v3`) while having no visibility into the active Locomotive, Aux Converter, or DBR selection.
3. **Test Provenance Modal (`#modal-test-metadata`)** in [`src/renderer/index.html`](../src/renderer/index.html:2363) only prompts for unit/operator provenance (`mpcs_serial_number`, `loco_number`, `tested_by`, `tester_id`) when starting a Manual Recording or saving a Manual Snapshot, backed by SQLite table `manual_test_metadata`. Sequence runs never prompt for provenance and silently fall back to placeholder strings (`MPCS-TESTBENCH`, `LOCO-23145`, `Testbench Operator`, `TECH-01`) when uninitialized.

This fragmentation causes:
- Cluttered toolbars at `1200x800` and cramped wrapping at `800x600`.
- Risk of running an automated sequence or recording under stale/placeholder unit serials or a mismatched MPCS V2/V3 pinout.
- Repetitive provenance dialogs interrupting manual snapshot/recording workflows.

### 1.2 Design Goals
1. **Single Startup Setup Gate:** Consolidate all 8 session-constant parameters into one cohesive, fast-to-confirm **Session Setup** screen shown immediately on application startup.
2. **Strict Separation of Concerns:** Separate *Session-Constant Context* (set once per bench setup / UUT) from *Per-Run & Live Diagnostic Controls* (which stay directly on the Sequence and Manual dashboards).
3. **Always-Visible Context & Safe Mid-Session Editing:** Surface the active session in a compact, read-only **Active Session Bar** in the global app shell, with an `[Edit Session]` control that locks automatically during active sequence runs or manual telemetry recordings.
4. **Zero-Nag Recording & Export:** Once a session is configured, **Start Recording**, **Save Snapshot as Excel**, and **Run Sequence** execute immediately with verified provenance—no repetitive modal interruptions.
5. **Single Source of Truth:** Unify SQLite persistence (`test_session_config`) and IPC (`session:get`, `session:save`) so Main Process, Renderer, Sequence Runner, Manual Exporter, and Sequence Certificate Exporter all read the exact same validated session record.
6. **Industrial Ergonomics & Responsive Compliance:** Fix existing modal `z-index` layering bugs (`#app-footer` / `#bottom-status-bar`) and viewport clipping (`UI-06` at `800x600` and `640x480`), support rapid shift-batch testing of multiple units, and keep Bench/Calibration access friction-free without encouraging fake serial numbers.

---

## 2. Information Architecture

### 2.1 Session-Constant Settings (Consolidated into Startup Gate — 8 Fields)

| Group | Field Label | Canonical Key | Values / Hardware Bit Mapping | Validation |
| :--- | :--- | :--- | :--- | :--- |
| **1. Hardware & Locomotive Profile** | **MPCS Spec \*** | `hardware_version` | `v2` (MPCS V2) \| `v3` (MPCS V3) | Required; **no silent fallback** on first-ever launch |
| | **Loco Type** | `loco_type` | `WAG-5` (`I-80=1, I-81=0`) \| `WAG-7` (`I-80=0, I-81=0`) \| `WAP-4` (`I-80=0, I-81=1`) \| `WAM-4` (`I-80=1, I-81=1`) | Required enum (default pre-selection `WAG-5` if no prior session) |
| | **Aux Converter** | `aux_converter` | `ARNO` (`I-82=0`) \| `SIV` (`I-82=1`) | Required enum (default `ARNO`) |
| | **DBR Type** | `dbr_type` | `Roof-Mounted` (`I-83=0`) \| `Vertical` (`I-83=1`) | Required enum (default `Roof-Mounted`) |
| **2. Unit Under Test & Operator Provenance** | **MPCS Serial Number \*** | `mpcs_serial_number` | Non-empty trimmed string (e.g., `MPCS-2026-0042`) | Required, 1–80 chars |
| | **LOCO Number \*** | `loco_number` | Non-empty trimmed string (e.g., `23145` / `WAG5-23145`) | Required, 1–80 chars |
| | **Tested By (Technician Name) \*** | `tested_by` | Non-empty trimmed string (e.g., `John Doe`) | Required, 1–80 chars |
| | **Tester ID \*** | `tester_id` | Non-empty trimmed string (e.g., `TECH-884`) | Required, 1–40 chars |

### 2.2 Controls Remaining In-Place (Dynamic / Per-Run / Live Diagnostic)

| Surface | Controls Kept In-Place | Rationale |
| :--- | :--- | :--- |
| **Sequence Dashboard** ([`index.html`](../src/renderer/index.html:1947)) | `#seq-select` (Test Recipe), `#btn-import-custom-seq` (Import Custom `.js`), `#chk-debug-freeze` (Debug Freeze on Failure — required by ADR 0003), `#btn-start-seq`, `#btn-pause-resume-seq`, `#btn-stop-seq` | Changes per test execution or live failure inspection; never constant across a shift. |
| **Manual Dashboard** ([`index.html`](../src/renderer/index.html:962)) | `#btn-start-record`, `#btn-stop-record`, `#recording-live-banner`, `#btn-save-excel`, `#btn-reset-desired`, `#btn-manual-interlock`, `#v2-macro-panel` | Live bench actions, telemetry capture, and diagnostic toggles. |
| **Global Shell** ([`index.html`](../src/renderer/index.html:913)) | App Header (`About`), Network Interface Selector & Connect/Disconnect Bar, Live Device Status, Tab Navigation | Infrastructure & transport layer independent of UUT provenance. |

### 2.3 ADR Compliance Matrix
- **ADR 0002 (Local Export & Test Provenance):** Strengthened. Provenance is still stored locally in SQLite (`better-sqlite3`) and stamped into every Excel report, now extending guaranteed provenance coverage to **both** Manual and Sequence runs without placeholder fallbacks.
- **ADR 0003 (Sequence Engine & Safety Teardown):** Preserved. `#chk-debug-freeze` remains prominently accessible on the Sequence Dashboard toolbar, and `sequence:start` still performs full pre-flight hardware safety checks and teardown while consuming the verified session config.

---

## 3. Startup Screen / Launch Gate UX

### 3.1 Desktop Wireframe (`>= 760px` — Two-Column Card Modal)

```text
+================================================================================+
|  [Icon]  MPCS Testbench — Test Session Setup                   [Last Session]  |
|          Configure hardware profile & unit provenance before starting tests    |
+================================================================================+
|                                                                                |
|  1. HARDWARE & LOCOMOTIVE PROFILE      |  2. UNIT & OPERATOR PROVENANCE        |
|  ------------------------------------  |  ------------------------------------ |
|                                        |  [i] Loaded from 2026-12-30 14:15     |
|  MPCS Spec *                           |      [ New Unit (Clear Serials) ]     |
|  +----------------+ +----------------+ |                                       |
|  |   ( ) MPCS V2  | |  (*) MPCS V3   | |  MPCS Serial Number *                 |
|  |                | |                | |  +----------------------------------+ |
|  +----------------+ +----------------+ |  | MPCS-2026-0042                   | |
|                                        |  +----------------------------------+ |
|  Loco Type (I-80 / I-81)               |                                       |
|  +----------------+ +----------------+ |  LOCO Number *                        |
|  | (*) WAG-5      | | ( ) WAG-7      | |  +----------------------------------+ |
|  | I-80=1, I-81=0 | | I-80=0, I-81=0 | |  | 23145                            | |
|  +----------------+ +----------------+ |  +----------------------------------+ |
|  +----------------+ +----------------+ |                                       |
|  | ( ) WAP-4      | | ( ) WAM-4      | |  Tested By (Technician Name) *        |
|  | I-80=0, I-81=1 | | I-80=1, I-81=1 | |  +----------------------------------+ |
|  +----------------+ +----------------+ |  | John Doe                         | |
|                                        |  +----------------------------------+ |
|  Aux Converter (I-82)                  |                                       |
|  +----------------+ +----------------+ |  Tester ID *                          |
|  | (*) ARNO  (=0) | | ( ) SIV   (=1) | |  +----------------------------------+ |
|  +----------------+ +----------------+ |  | TECH-884                         | |
|                                        |  +----------------------------------+ |
|  DBR Type (I-83)                       |                                       |
|  +----------------+ +----------------+ |                                       |
|  | (*) Roof  (=0) | | ( ) Vert. (=1) | |                                       |
|  +----------------+ +----------------+ |                                       |
|                                        |                                       |
|  +----------------------------------+  |                                       |
|  | DIP / PIN PREVIEW (LOCO SEL 1-4) |  |                                       |
|  | [I-80: 1] [I-81: 0]              |  |                                       |
|  | [I-82: 0] [I-83: 0]              |  |                                       |
|  +----------------------------------+  |                                       |
+================================================================================+
|  [ Skip for Calibration / Bench Check ]         [ > Start Testing Session ]    |
+================================================================================+
```

### 3.2 Compact Viewport Wireframe (`800x600` / `640x480` — Single-Column Scrollable)

When viewport width `< 760px` or height `< 640px`, the modal switches cleanly to a single column with a pinned header and footer so buttons remain reachable without window overflow:

```text
+==================================================+
| [Icon] MPCS Test Session Setup                   |  <-- sticky header
+==================================================+
| 1. HARDWARE & LOCOMOTIVE PROFILE              ^  |
| MPCS Spec *   [ MPCS V2 ]  [ * MPCS V3 ]      |  |
| Loco Type     [ * WAG-5 ] [ WAG-7 ]           |  |  <-- internal scroll
|               [ WAP-4   ] [ WAM-4 ]           |  |      max-height:
| Aux / DBR     [ * ARNO | SIV ] [ * Roof | V ] |  |      calc(100vh - 32px)
| Pins: [I-80:1] [I-81:0] [I-82:0] [I-83:0]     |  |
| --------------------------------------------- |  |
| 2. UNIT & OPERATOR PROVENANCE   [New Unit]    |  |
| MPCS Serial * [ MPCS-2026-0042             ]  v  |
+==================================================+
| [ Bench / Cal Only ]    [ > Start Session ]      |  <-- sticky footer
+==================================================+
```

### 3.3 Smart Prefill & Rapid Shift-Batch Workflow
Technicians in railway workshops typically test **multiple MPCS units consecutively during the same shift**, keeping the same operator identity and often the same locomotive class/spec.

- **On Startup:** Renderer calls `window.api.getSessionConfig()` (`session:get`).
  - **First-Ever Launch (empty SQLite + no legacy `localStorage`):**
    - `MPCS Spec` starts **unselected** (explicit operator choice required — prevents silent V2/V3 pinout errors).
    - `Loco Type` defaults to `WAG-5`, `Aux Converter` to `ARNO`, `DBR Type` to `Roof-Mounted`.
    - All 4 provenance inputs start empty.
  - **Returning Launch (existing SQLite row):**
    - All 8 fields prefill from the last saved session.
    - A subtle blue info pill appears in Section 2: `Prefilled from last session (YYYY-MM-DD HH:mm)`.
    - A 1-click **`🔄 New Unit (Clear Serials)`** button clears **only** `MPCS Serial Number` and `LOCO Number`, leaves `Tested By`, `Tester ID`, and the Hardware Profile untouched, and immediately focuses `#session-mpcs-serial` so the technician can scan or type the next unit's barcode/serial in seconds.
    - If testing the exact same unit after an app restart, the operator simply verifies the prefilled values and presses `Enter` or clicks **Start Testing Session**.

### 3.4 Inline Validation UX (Zero `alert()`)
- Replace all legacy `alert()` validation checks with deterministic inline field validation:
  - Missing `MPCS Spec`: Highlights the V2/V3 segmented card container with a `2px solid #dc2626` border and renders `<div class="field-error">Select MPCS V2 or V3 hardware specification.</div>`.
  - Empty text inputs (after `.trim()`): Applies `.input-invalid` (`border-color: #dc2626; background: #fef2f2`), sets `aria-invalid="true"` + `aria-describedby`, and renders field-specific error text (e.g., `MPCS Serial Number is required.`).
  - **Submit Behavior:** Keep the primary CTA (`Start Testing Session` / `Save Session Changes`) clickable rather than silently disabled; clicking with invalid fields runs full validation, reveals all inline errors at once, updates a compact footer validation hint (`Please complete the highlighted fields`), and focuses the first invalid control. Errors clear dynamically as the user selects/types.

### 3.5 Startup Entry Mode: Strict Gate vs. Bench-Only Escape (Recommendation)

| Option | Behavior | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Strict Blocking Gate** | Operator cannot enter the app at all without filling all 8 fields. | Simplest state machine; session is always populated. | Forces technicians performing quick Modbus discovery, wiring checks, or Analog Calibration to type bogus strings (`"test"`, `"123"`) that pollute SQLite provenance. |
| **B. Hybrid Gate with Bench-Only Escape (Recommended)** | Primary CTA **`Start Testing Session`** validates all 8 fields. Secondary muted link **`Skip for Calibration / Bench Check`** opens the app in **Unconfigured (Bench-Only) Mode**. | Calibration & wiring diagnostics stay frictionless; **zero fake serial numbers** in SQLite; provenance is still strictly enforced before any Sequence Run, Recording, or Excel Export. | Requires a lightweight pending-action interceptor when clicking Run/Record/Export in Bench-Only Mode. |

**Recommended Policy (Option B):**
1. On startup, the operator can click **`▶ Start Testing Session`** (validated) or **`Skip for Calibration / Bench Check`** (unconfigured mode).
2. In **Bench-Only Mode**:
   - Manual Dashboard switches, Network Connect, and Calibration tab are usable (Manual Dashboard uses last-known or V3 labels with an explicit `(Unconfigured)` warning badge).
   - The **Active Session Bar** switches to an amber warning banner: `⚠ BENCH / CALIBRATION MODE — No active test session configured` with a prominent `[Configure Session]` button.
   - Clicking **Run Sequence**, **Start Recording**, or **Save Snapshot as Excel** intercepts the action, opens `#modal-session-setup` with a contextual banner (`"Session setup is required before running tests or exporting reports."`), and automatically resumes the pending action once the operator saves a valid session.

---

## 4. Persistent "Active Session Bar" & Mid-Session Editing

### 4.1 Shell Placement Analysis (`src/renderer/index.html`)
Inspecting [`src/renderer/index.html`](../src/renderer/index.html:913):
- **Row 1 (`.app-header`, lines 913–927):** Icon, Title, Version, AICS Logo, and `ℹ️ About` button. Already spans ~560px; adding session metadata here would collide on `800x600`.
- **Row 2 (Network Bar, lines 929–945):** Interface dropdown, Connect/Disconnect, Network Status, and live device badges (`#live-device-status` for up to 8 devices). Already wraps on smaller screens.
- **Row 3 (`.tabs`, lines 947–954):** Manual Dashboard | Sequence Execution | Calibration.

**Placement Decision:** Insert **`#active-session-bar`** directly **between `.app-header` and the Network Bar** (just above line 929).  
*Why here?* Session context (which MPCS hardware version & unit is wired to the bench) is top-level global state that the technician should confirm **before** clicking `Connect Devices` or switching between Manual and Sequence tabs.

### 4.2 Active Session Bar Wireframes

**Configured State (`1200x800` — single slim row, ~38px tall):**
```text
+---------------------------------------------------------------------------------+
| [MPCS V3]  WAG-5 • ARNO • Roof DBR  |  Unit: MPCS-2026-0042  Loco: 23145        |
|                                        Tester: John Doe (TECH-884)  [Edit Sess] |
+---------------------------------------------------------------------------------+
```
*(At `>= 1100px`, all chips and `[✏️ Edit Session]` fit cleanly on one single horizontal line; at `800x600`, flex-wrap cleanly breaks into two balanced rows with zero horizontal scrollbar.)*

**Locked State (while Sequence is Running/Paused OR Manual Recording is Active):**
```text
+---------------------------------------------------------------------------------+
| [MPCS V3]  WAG-5 • ARNO • Roof DBR  |  Unit: MPCS-2026-0042 • Loco: 23145       |
|            Tester: John Doe (TECH-884)                [🔒 Locked (Test Active)] |
+---------------------------------------------------------------------------------+
```

**Bench-Only / Unconfigured State:**
```text
+---------------------------------------------------------------------------------+
| [!] BENCH / CALIBRATION MODE — Hardware spec & unit provenance not configured   |
|                                                           [ Configure Session ] |
+---------------------------------------------------------------------------------+
```

### 4.3 Mid-Session Edit Locking Rules
To prevent mutating hardware spec or unit provenance mid-run (which would corrupt telemetry logs, sequence certificates, or V2/V3 pin mappings):
- **UI Lock:** `#btn-edit-session` is `disabled` with `aria-disabled="true"` and dynamic `title` tooltip whenever:
  - `isSequenceRunning === true` or `isSequencePaused === true` -> tooltip: `"Cannot edit session while a sequence is running or paused."`
  - `isManualRecording === true` -> tooltip: `"Cannot edit session while manual telemetry recording is active."`
- **Main-Process Guard (Defense-in-Depth):** `ipcMain.handle('session:save', ...)` checks `sequenceRunner.isRunning()` (including paused state) and `activeRecordingSessionId !== null`. If either is active, it rejects the write with `{ success: false, code: 'SESSION_LOCKED', error: '...' }`.

### 4.4 Mid-Session Save Side-Effects & Live Hardware Safety
When the operator clicks **`💾 Save Session Changes`** in Edit Mode:
1. **Atomic Persistence:** Main process validates all 8 fields, persists to SQLite `test_session_config`, updates in-memory `activeSession`, and emits `session:updated`.
2. **Immediate UI Sync:**
   - `#active-session-bar` updates immediately.
   - Manual Dashboard labels re-render via `applySignalLabels(session.hardware_version)`.
   - Sequence Dashboard status cue updates (`Target: MPCS V3 • WAG-5 • ARNO • Roof-Mounted DBR`).
   - `#btn-reset-desired` tooltip updates to reflect the new `I-80..I-83` defaults.
3. **Hardware Safety Policy (No Silent Coil Writes):**
   - Editing the session profile **MUST NOT** silently toggle live Modbus relays (`I-80..I-83`) while connected to a powered MPCS unit.
   - If Modbus devices are currently connected **and** any hardware profile field (`hardware_version`, `loco_type`, `aux_converter`, `dbr_type`) changed, show a non-blocking amber status bar / toast notice:
     > *"Hardware profile updated to WAG-7 / SIV (I-80=0, I-81=0, I-82=1, I-83=0). Next Sequence run will apply these bits automatically; use 'Reset to Default' on Manual Dashboard to apply to live manual outputs."*

---

## 5. Before vs. After Dashboard & Export Cleanup

### 5.1 Sequence Dashboard Toolbar (`.seq-toolbar`)

| Aspect | Before ([`index.html:1947-2006`](../src/renderer/index.html:1947)) | After |
| :--- | :--- | :--- |
| **Inputs** | 5 dropdowns: Test Recipe (`#seq-select`), MPCS Spec (`#seq-hw-version`), Loco Type (`#seq-loco-type`), Aux Converter (`#seq-loco-sel3`), DBR Type (`#seq-loco-sel4`) | **1 dropdown only:** Test Recipe (`#seq-select`) |
| **Actions** | Debug Freeze (`#chk-debug-freeze`), Import Custom, Run, Pause/Resume, Emergency Stop | Unchanged (all 5 dynamic/per-run controls preserved) |
| **Layout** | Multi-row wrapping even on `1200x800` | Clean single-row toolbar on `1200x800`; clean 2-row wrap on `800x600` |

```text
AFTER — Sequence Execution Toolbar:
+---------------------------------------------------------------------------------+
| Test Recipe: [ 00 - Master Commissioning Suite (All Tests) v ]                  |
| [x] Debug Freeze   [ Import Custom (.js) ]  [ > Run ]  [ || Pause ]  [ [] Stop ]|
+---------------------------------------------------------------------------------+
```

### 5.2 Manual Dashboard Action Bar (`.v2-action-bar`)

| Aspect | Before ([`index.html:962-988`](../src/renderer/index.html:962)) | After |
| :--- | :--- | :--- |
| **Removed** | `.v2-label-toggle-group` (`Labels: [V2] [V3]`, `#btn-label-v2`, `#btn-label-v3`) + adjacent separator | Removed completely; V2/V3 is governed exclusively by the active session |
| **Kept** | `🔴 Start Recording`, `⏹ Stop & Export`, Live Recording Banner, `📊 Save Snapshot as Excel`, `Reset to Default`, `🔗 Redundant Interlock` | All kept in-place; `#btn-reset-desired` dynamically reflects active session `I-80..I-83` |

### 5.3 Streamlined Recording, Snapshot & Sequence Certificate Flow
1. **Retire `#modal-test-metadata`:** Remove [`#modal-test-metadata`](../src/renderer/index.html:2363) completely. All session editing routes through `#modal-session-setup`.
2. **1-Click Start Recording & Snapshot Export:**
   - Clicking **🔴 Start Recording** or **📊 Save Snapshot as Excel** checks `sessionState.configured`.
   - If `configured === true`: starts recording / opens Excel Save dialog **immediately** with the active session provenance (eliminating 100% of repetitive dialog friction).
   - If `configured === false` (Bench-Only Mode): opens `#modal-session-setup` with `pendingAction` and resumes seamlessly after save.
3. **Post-Recording Modal (`#modal-post-recording`):**
   - Display `MPCS Spec` and `Loco Profile` alongside `MPCS Serial`, `LOCO Number`, `Tested By`, and `Total Samples`.
   - Add a secondary inline action link: **`Wrong unit or tester? Edit Session`**. Clicking it opens `#modal-session-setup` in Edit Mode; upon saving, the recorded session's metadata row in SQLite (`recording_sessions`) is updated via `recording:update-metadata` before the user clicks **Export as Excel**, ensuring no captured telemetry is ever wasted due to a forgotten serial number swap.
4. **Sequence Excel Certificate (`src/sequence-engine/exporter.js`):**
   - Add **`MPCS Spec`** (`MPCS V2` / `MPCS V3`) explicitly to the certificate's Test Metadata header block alongside `Loco Type`, `Aux Converter`, `DBR Type`, `MPCS Serial Number`, `LOCO Number`, `Tested By`, and `Tester ID`.
   - Remove the silent placeholder fallback (`MPCS-TESTBENCH`, `LOCO-23145`, `Testbench Operator`, `TECH-01`) from normal `sequence:start` execution in `src/main.js`. If `sequence:start` is invoked without a confirmed session, return `{ success: false, code: 'SESSION_REQUIRED' }` so the renderer prompts Session Setup. Keep defensive `|| 'N/A'` guards only inside `exporter.js` when rendering legacy historical runs stored prior to this change.

---

## 6. Single Source of Truth Data Model & Persistence Architecture

### 6.1 SQLite Schema (`src/db.js`)
Introduce a clean singleton table `test_session_config` that consolidates all 8 fields, with automatic 1-time idempotent migration from legacy `manual_test_metadata`:

```sql
CREATE TABLE IF NOT EXISTS test_session_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hardware_version TEXT CHECK (hardware_version IN ('v2', 'v3') OR hardware_version IS NULL),
  loco_type TEXT NOT NULL DEFAULT 'WAG-5' CHECK (loco_type IN ('WAG-5', 'WAG-7', 'WAP-4', 'WAM-4')),
  aux_converter TEXT NOT NULL DEFAULT 'ARNO' CHECK (aux_converter IN ('ARNO', 'SIV')),
  dbr_type TEXT NOT NULL DEFAULT 'Roof-Mounted' CHECK (dbr_type IN ('Roof-Mounted', 'Vertical')),
  mpcs_serial_number TEXT NOT NULL DEFAULT '',
  loco_number TEXT NOT NULL DEFAULT '',
  tested_by TEXT NOT NULL DEFAULT '',
  tester_id TEXT NOT NULL DEFAULT '',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

**Migration & Compatibility Strategy:**
- On `db.init()`:
  1. Create `test_session_config` if not exists.
  2. If `test_session_config` is empty and legacy `manual_test_metadata` has a row (`id = 1`), copy `mpcs_serial_number`, `loco_number`, `tested_by`, `tester_id`, `updated_at` into `test_session_config` with `hardware_version = NULL` (forcing explicit V2/V3 confirmation on first launch after upgrade) and defaults `WAG-5 / ARNO / Roof-Mounted`.
- **Legacy `localStorage` One-Time Import:** On renderer boot, if `session:get` returns `lastSaved.hardware_version === null`, the renderer reads legacy `localStorage` keys (`manual_dashboard_label_version`, `sequence_loco_type`, `sequence_loco_sel3`, `sequence_loco_sel4`) *only to prefill the Startup Gate UI* (never silently bypassing the gate). Once the user clicks **Start Testing Session**, SQLite becomes the sole source of truth and legacy `localStorage` keys are cleared via `localStorage.removeItem(...)`.
- **Backwards-Compatible DB Facade:** Keep `db.getTestMetadata()` and `db.saveTestMetadata(meta)` as thin wrappers reading/updating the provenance columns of `test_session_config` so existing unit tests (`tests/db-recording.test.js`) remain green during transition. Add `db.getSessionConfig()` and `db.saveSessionConfig(config)` as the canonical API.

### 6.2 IPC & Preload Contract (`src/main.js`, `src/preload.js`)

| IPC Channel | Direction | Request Payload | Response / Event Payload |
| :--- | :--- | :--- | :--- |
| `session:get` | Renderer -> Main (`invoke`) | *(none)* | `{ configured: boolean, benchOnly: boolean, active: SessionConfig \| null, lastSaved: SessionConfig \| null, isLocked: boolean, lockReason: string \| null }` |
| `session:save` | Renderer -> Main (`invoke`) | `{ hardware_version, loco_type, aux_converter, dbr_type, mpcs_serial_number, loco_number, tested_by, tester_id }` | `{ success: true, session: SessionConfig }` or `{ success: false, code: 'VALIDATION_ERROR' \| 'SESSION_LOCKED', fieldErrors?: Record<string, string>, error: string }` |
| `session:enter-bench-mode` | Renderer -> Main (`invoke`) | *(none)* | `{ success: true, benchOnly: true }` |
| `session:updated` | Main -> Renderer (`send`) | *(broadcast)* | `{ configured, benchOnly, active, isLocked, lockReason }` |
| `recording:update-metadata` | Renderer -> Main (`invoke`) | `{ sessionId, metadata }` | `{ success: true }` (used only when editing provenance from `#modal-post-recording` before export) |

**Critical Distinction (`configured` vs. `lastSaved`):**
- `lastSaved` is persisted in SQLite across restarts to prefill the Startup Gate.
- `configured` is an **in-memory main-process boolean** initialized to `false` on every application launch (except when `MPCS_TEST_AUTO_SESSION=1` in automated tests). This guarantees the Startup Gate is presented every time the bench software opens so an operator never accidentally tests a new MPCS unit under yesterday's serial number.

### 6.3 End-to-End Session Lifecycle Flow

```mermaid
flowchart TD
    A[App Launch] --> B[Renderer calls session:get]
    B --> C{Auto-Session Env Set?}
    C -->|Yes - E2E Test Harness| D[Main seeds test session]
    D --> E[Render Active Session Bar & Apply V2/V3 Labels]
    C -->|No - Normal Launch| F[Show Startup Gate Modal prefilled from lastSaved]
    F --> G{Operator Choice}
    G -->|Start Testing Session| H[Validate 8 Fields Inline]
    H -->|Invalid| I[Highlight Errors & Focus First Invalid Field]
    I --> F
    H -->|Valid| J[IPC session:save -> SQLite + Main State]
    J --> E
    G -->|Skip for Calibration / Bench Check| K[IPC session:enter-bench-mode]
    K --> L[Render Amber Bench-Only Bar]
    L --> M{User clicks Run / Record / Export}
    M --> N[Open Session Setup with Pending Action]
    N -->|Saved| O[Execute Pending Action Immediately]
    E --> P{Sequence or Recording Active?}
    P -->|Yes| Q[Lock Edit Session Button & Reject session:save]
    P -->|No| R[Enable Edit Session Button]
    R -->|Edit & Save| J
```

### 6.4 Manual Dashboard `Reset to Default` & `macro-switches.js` Sync Strategy

To keep Phase 1 focused and low-risk while closing the highest-impact hardware mismatch gap:

- **Phase 1 (Included in this feature):**
  - Add `getManualDefaultHighSignals(sessionConfig)` in [`src/sequence-engine/signal-map.js`](../src/sequence-engine/signal-map.js) that computes the base healthy signals (`I-19`, `I-28`, `I-31`, `I-48`, `I-57`, `I-63`, `I-107`, `I-108`) **plus** the active session's `LOCO SEL 1–4` bits (`I-80`, `I-81`, `I-82`, `I-83`) instead of hardcoding `I-80=1` (WAG-5). Retain `MANUAL_DEFAULT_HIGH_SIGNALS` as the default WAG-5 constant for backwards compatibility.
  - Wire `#btn-reset-desired` in [`src/renderer/renderer.js`](../src/renderer/renderer.js) to pass `activeSession` to `getManualDefaultHighSignals` and update the button's `title` tooltip dynamically.
  - Update `#macro-panel-title` in [`src/renderer/index.html`](../src/renderer/index.html:994) to display a clear contextual badge when a non-WAG-5 loco is active (e.g., `WAG-5 Latched Macro Switches — Active Session: WAG-7`), preventing silent assumptions without destabilizing existing macro logic.
- **Phase 2 (Dedicated Follow-Up Task):**
  - Refactor [`src/renderer/macro-switches.js`](../src/renderer/macro-switches.js) to accept `{ hardware_version, loco_type, aux_converter, dbr_type }` from the active session so:
    1. Section A "Initial Healthy Inputs" dynamically reflects `I-80..I-83` for all 4 loco classes (`WAG-5`, `WAG-7`, `WAP-4`, `WAM-4`), Aux (`ARNO`/`SIV`), and DBR (`Roof-Mounted`/`Vertical`).
    2. Redundant twin mappings automatically switch between V2 Card 7 twins and V3 TC 119 Rev 1 twins rather than hardcoding V2 Card 7.
    3. Full unit + E2E test matrix covers all combinations.

---

## 7. Visual Design, Layering Fixes & Accessibility

### 7.1 Palette & Component Tokens
Match the existing industrial instrumentation aesthetic in [`src/renderer/index.html`](../src/renderer/index.html):
- **Primary Brand Navy:** `#003366` (modal title, active segmented pills, primary session badges)
- **Surfaces:** `#ffffff` (cards), `#f8fafc` (inputs & sub-panels), `#eff6ff` (Active Session Bar configured background), `#fef3c7` (Bench-Only warning bar & lock notice)
- **Borders:** `#cbd5e1` (default), `#94a3b8` (input hover), `#003366` (selected radio card), `#dc2626` (invalid input)
- **Status Pills:**
  - `MPCS V2`: `#1e40af` text on `#dbeafe` background
  - `MPCS V3`: `#065f46` text on `#d1fae5` background
  - Pin bit `1`: `#065f46` on `#d1fae5`; Pin bit `0`: `#475569` on `#e2e8f0` (monospace `Consolas, monospace`)
- **Primary CTA:** `#16a34a` (`Start Testing Session` / `Save Session Changes`), hover `#15803d`

### 7.2 Fixing Existing Modal CSS Defects (`UI-06` Compliance)
Currently in [`src/renderer/index.html`](../src/renderer/index.html):
- `#app-footer` has `z-index: 2147483646` (line 41) and `#bottom-status-bar` has `z-index: 2147483647` (line 94), which causes both bars to paint **on top of** `.modal-overlay` (`z-index: 99999`, line 324).
- `.modal-content` (lines 328–335) has no `max-height` or `overflow-y`, causing content and buttons to clip off-screen at `800x600` and `640x480` (flagged by `tests/e2e/ui-audit.spec.js` `UI-06`).

**Mandatory CSS Fixes:**
1. **Normalize Global Z-Index Hierarchy:**
   - `.lockout-overlay` -> `z-index: 1000;`
   - `#app-footer` -> `z-index: 2000;`
   - `#bottom-status-bar` -> `z-index: 2001;`
   - `.modal-overlay` -> `z-index: 10000;` (cleanly covers footer and status bar!)
2. **Responsive Scrollable Modal Container:**
   ```css
   .modal-overlay {
     padding: 16px;
     box-sizing: border-box;
     overflow-y: auto;
   }
   .modal-content {
     max-height: calc(100vh - 32px);
     overflow-y: auto;
     box-sizing: border-box;
   }
   .modal-content--session {
     width: 760px;
     max-width: calc(100vw - 32px);
     padding: 0;
     display: flex;
     flex-direction: column;
     overflow: hidden;
   }
   .session-modal-body {
     overflow-y: auto;
     padding: 18px 22px;
     display: grid;
     grid-template-columns: 1fr 1fr;
     gap: 20px;
   }
   @media (max-width: 760px) {
     .session-modal-body {
       grid-template-columns: 1fr;
       gap: 14px;
     }
   }
   ```
   With sticky `.session-modal-header` and `.session-modal-footer` (`flex-shrink: 0`), the **Start Testing Session** button is always visible and clickable even at `640x480`.

### 7.3 Keyboard Navigation & ARIA Semantics
- Modal root uses `role="dialog"`, `aria-modal="true"`, `aria-labelledby="session-modal-title"`.
- Hardware radio-card groups use native `<input type="radio" class="sr-only">` wrapped in `<label>` (or `role="radiogroup"` with arrow-key support) so keyboard tabbing and screen readers work natively.
- **Focus Management:**
  - On Startup Gate open: focus the first empty required field (`MPCS V2/V3` if unset; otherwise `#session-mpcs-serial` if prefilled so operator can immediately overtype/scan or hit `Enter`).
  - Trap `Tab` / `Shift+Tab` inside `#modal-session-setup` while open.
  - On Edit Mode close: return focus to `#btn-edit-session`.
- **Keyboard Shortcuts:**
  - `Enter`: Submits the form (validates & saves) when focus is inside a text field or radio group.
  - `Escape`:
    - **Edit Mode:** Cancels edits and closes modal.
    - **Initial Startup Gate (unconfigured & not in bench mode):** **Ignored** (and backdrop clicks do not dismiss) to prevent accidental unconfigured entry.

---

## 8. Implementation Phases & File Breakdown

### Phase 1A — Single Source of Truth Data Layer & IPC
- [`src/db.js`](../src/db.js): Add `test_session_config` table, 1-time migration from `manual_test_metadata`, `getSessionConfig()`, `saveSessionConfig()`, and backwards-compatible `getTestMetadata()` / `saveTestMetadata()` wrappers.
- [`src/main.js`](../src/main.js): Track in-memory `activeSession`, `sessionConfirmed`, `benchOnlyMode`, and lock state (`sequenceRunner` / `activeRecordingSessionId`). Implement `session:get`, `session:save`, `session:enter-bench-mode`, `recording:update-metadata`, and `MPCS_TEST_AUTO_SESSION` test-harness bootstrap. Enforce session requirement on `sequence:start` (remove silent placeholder fallbacks).
- [`src/preload.js`](../src/preload.js): Expose `getSessionConfig`, `saveSessionConfig`, `enterBenchMode`, `onSessionUpdated`, `updateRecordingMetadata`.
- [`src/sequence-engine/exporter.js`](../src/sequence-engine/exporter.js): Include `MPCS Spec` (`MPCS V2` / `MPCS V3`) in the Sequence Excel Certificate metadata header.
- [`src/sequence-engine/signal-map.js`](../src/sequence-engine/signal-map.js): Add `getManualDefaultHighSignals(sessionConfig)` computing `I-80..I-83` dynamically from `loco_type`, `aux_converter`, `dbr_type`.

### Phase 1B — Startup Gate UI, Active Session Bar & Modal CSS Fixes
- [`src/renderer/index.html`](../src/renderer/index.html):
  - Fix z-index scale (`#app-footer`, `#bottom-status-bar`, `.modal-overlay`) and `.modal-content` responsive overflow (`UI-06`).
  - Add `#active-session-bar` between `.app-header` and the Network Bar.
  - Add `#modal-session-setup` two-column modal with segmented profile cards, live DIP/Pin Preview badge, "New Unit (Clear Serials)" helper, inline error containers, and sticky footer.
  - Remove `#modal-test-metadata`.
  - Add `MPCS Spec` / `Loco Profile` summary and `Edit Session` link to `#modal-post-recording`.
- `src/renderer/session-setup.js` *(new lightweight renderer module loaded before `renderer.js`)*: Encapsulate modal rendering, live `I-80..I-83` DIP mask preview, inline validation, focus trapping, `Esc`/`Enter` handling, and Active Session Bar rendering.

### Phase 1C — Dashboard Cleanup & Workflow Integration
- [`src/renderer/index.html`](../src/renderer/index.html):
  - Remove `#seq-hw-version`, `#seq-loco-type`, `#seq-loco-sel3`, `#seq-loco-sel4` from `.seq-toolbar`.
  - Remove `.v2-label-toggle-group` (`#btn-label-v2`, `#btn-label-v3`) from `#manual-dashboard-v2 .v2-action-bar`.
- [`src/renderer/renderer.js`](../src/renderer/renderer.js):
  - Initialize Startup Gate on `DOMContentLoaded` (including one-time legacy `localStorage` prefill import).
  - Bind `[Edit Session]` lock/unlock state to sequence lifecycle events and manual recording start/stop.
  - Route `Run Sequence`, `Start Recording`, and `Save Snapshot as Excel` directly to `activeSession` (with pending-action interception only in Bench-Only Mode).
  - Wire `#btn-reset-desired` to `getManualDefaultHighSignals(activeSession)`.
  - Emit non-blocking amber status notice if hardware profile is changed mid-session while Modbus devices are connected.

### Phase 2 — Macro Switches Dynamic Session Integration (Follow-Up)
- [`src/renderer/macro-switches.js`](../src/renderer/macro-switches.js): Parameterize Section A initial healthy pins (`I-80..I-83`) and V2/V3 Card 7 redundant twin mappings from `activeSession` instead of hardcoding WAG-5 V2.
- [`tests/macro-switches.test.js`](../tests/macro-switches.test.js) & [`tests/e2e/macro-switches.spec.js`](../tests/e2e/macro-switches.spec.js): Expand coverage across `WAG-5`/`WAG-7`/`WAP-4`/`WAM-4` × `v2`/`v3`.

---

## 9. Playwright E2E Testability & Migration Plan

Launching the app with a Startup Gate impacts existing E2E specs that currently assume immediate access to the tabs and reference removed DOM IDs (`#seq-hw-version`, `#seq-loco-type`, `#seq-loco-sel3`, `#seq-loco-sel4`, `#btn-label-v2`, `#btn-label-v3`, `#modal-test-metadata`).

### 9.1 Dual Test Strategy (Fast Isolation + Real UI Coverage)
1. **Shared E2E Page Helper (`tests/e2e/helpers/session-helper.js`):**
   - `completeStartupSession(page, overrides)` — fills and submits `#modal-session-setup` via real clicks/typing (used by session-aware specs).
   - `editActiveSession(page, overrides)` — clicks `#btn-edit-session`, updates selected fields, and saves.
2. **Test-Only Auto-Session Environment Flag (`MPCS_TEST_AUTO_SESSION=1`):**
   - Recognized in `src/main.js` only when `process.env.MPCS_TEST_AUTO_SESSION === '1'`.
   - Seeds a deterministic active session (`v3`, `WAG-5`, `ARNO`, `Roof-Mounted`, `TEST-MPCS-001`, `TEST-LOCO-001`, `E2E Operator`, `E2E-01`) in memory and sets `sessionConfirmed = true` so unrelated infrastructure specs (`calibration.spec.js`, `device-registry.spec.js`, `scale-load.spec.js`, `signal-mapping-and-io.spec.js`, `svg-dashboard.spec.js`) launch directly into the workspace without repetitive modal boilerplate.
   - Specs testing the startup gate, provenance, or layout audit (`session-setup.spec.js`, `ui-audit.spec.js`) explicitly launch **without** `MPCS_TEST_AUTO_SESSION` so the real startup modal is exercised end-to-end.

### 9.2 Existing Spec Updates

| Test File | Required Update |
| :--- | :--- |
| `tests/e2e/sequence-engine.spec.js` | Replace `#seq-hw-version`, `#seq-loco-type`, `#seq-loco-sel3`, `#seq-loco-sel4` interactions with `completeStartupSession()` / `editActiveSession()`. Verify Sequence Excel certificate includes `MPCS Spec` and real provenance (no placeholders). |
| `tests/e2e/macro-switches.spec.js` | Replace `#btn-label-v2` / `#btn-label-v3` toggle clicks with `editActiveSession(page, { hardware_version: 'v2' \| 'v3' })`. Verify labels update on Manual Dashboard. |
| `tests/e2e/ui-audit.spec.js` | Update `UI-06` modal audit to open `#modal-session-setup` at `1200x800`, `800x600`, and `640x480`; assert zero clipping, reachable primary CTA, and `.modal-overlay` computed `z-index` strictly greater than `#app-footer` and `#bottom-status-bar`. Verify `#active-session-bar` has zero horizontal overflow. |
| `tests/e2e/calibration.spec.js`, `device-registry.spec.js`, `scale-load.spec.js`, `signal-mapping-and-io.spec.js`, `svg-dashboard.spec.js` | Pass `MPCS_TEST_AUTO_SESSION: '1'` in Electron launch `env` (or test bench-only escape in `calibration.spec.js`). |
| `tests/db-recording.test.js` | Add unit assertions for `getSessionConfig()`, `saveSessionConfig()`, and automatic migration from legacy `manual_test_metadata`. |

### 9.3 New Dedicated E2E Spec (`tests/e2e/session-setup.spec.js`)
1. **First-Run Validation:** Launch clean DB -> assert `#modal-session-setup` is visible -> press `Escape` (assert still visible) -> click Start without filling fields -> assert inline errors appear (zero `alert()`) and first invalid control is focused -> select `MPCS V3` & fill 4 provenance fields -> assert live DIP mask shows `I-80=1 I-81=0 I-82=0 I-83=0` -> submit -> assert `#active-session-bar` displays all values.
2. **Shift-Batch Prefill & Clear Serials:** Restart app with same DB -> assert all 8 fields prefilled with "Last Session" badge -> click `New Unit (Clear Serials)` -> assert ONLY `MPCS Serial Number` and `LOCO Number` cleared while `Tested By`, `Tester ID`, and Hardware Profile remain intact.
3. **Bench-Only Escape & Guardrail:** Launch clean DB -> click `Skip for Calibration / Bench Check` -> assert amber Bench-Only bar -> verify Calibration tab works -> click `Run Sequence` or `Save Snapshot as Excel` -> assert `#modal-session-setup` intercepts with contextual banner and resumes action on save.
4. **Mid-Session Edit & Locking:** Confirm `[Edit Session]` opens modal, changes `MPCS V3` -> `MPCS V2`, updates Manual Dashboard labels immediately, and disables (`🔒`) while a Sequence is running/paused or Manual Recording is active.
5. **1-Click Recording & Post-Recording Metadata Edit:** Start Recording without any modal popup -> Stop Recording -> click `Edit Session` in `#modal-post-recording` -> update LOCO Number -> verify updated provenance renders in `#modal-post-recording` and exports cleanly.
