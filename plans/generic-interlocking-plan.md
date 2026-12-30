# Generic Configurable Interlocking Engine — Architecture & Implementation Specification

> **Status:** Architecture Specification (Ready for Implementation)  
> **Scope:** Manual Dashboard v2 ONLY (`src/db.js`, `src/interlock-engine.js`, `src/main.js`, `src/preload.js`, `src/renderer/index.html`, `src/renderer/renderer.js`, unit & E2E tests)  
> **Related ADRs:**  
> - [`docs/adr/0001-async-command-continuous-confirmation.md`](../docs/adr/0001-async-command-continuous-confirmation.md) (3-way Setpoint / DB / Hardware Sync)  
> - [`docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md`](../docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md) (Sequence Engine Isolation & Safe Teardown)

---

## 1. Executive Summary & Architectural Boundaries

### 1.1 Goal
Replace the Manual Dashboard's hardcoded `I-XX -> I-XX` redundant mirroring path with a unified, data-driven **Generic Configurable Interlocking Engine** supporting both:
1. **`I_TO_I` (Redundant / Input-to-Input Interlocking):** Triggered when an operator toggles a Manual Dashboard stimulus switch (`I-00`..`I-127`, `do-{dev}-{addr}`).
2. **`O_TO_I` (Auto-Feedback / Output-to-Input Interlocking):** Triggered on rising/falling edges of MPCS response signals (`O-00`..`O-79`, `di-{dev}-{addr}`) observed in the Main Process Modbus polling loop, automatically driving feedback stimulus pins (`I-XX`) within MPCS watchdog windows (`< 1.0 s` / `< 2.0 s`).

All rules are persisted in SQLite (`interlock_rules`), seeded idempotently for both MPCS **V2** and **V3**, and fully editable at runtime through an in-app **Interlock Rules Editor** modal plus **JSON Import/Export** — requiring zero application code changes for future locomotive/hardware rule updates.

### 1.2 Hard Architectural Boundaries (Non-Negotiable)
1. **Sequence Engine Isolation:**
   - Do **NOT** remove, rename, or mutate [`REDUNDANT_INPUT_PAIRS`](../src/sequence-engine/signal-map.js:110), [`getRedundantTwins()`](../src/sequence-engine/signal-map.js:504), or [`getRedundantPartners()`](../src/sequence-engine/signal-map.js:514) in [`src/sequence-engine/signal-map.js`](../src/sequence-engine/signal-map.js).
   - Automated sequences in [`src/sequence-engine/harness.js`](../src/sequence-engine/harness.js:304) continue using their spec-certified V2/V3 mappings exclusively.
   - Keep the existing [`signalMap:getRedundantPartners`](../src/main.js:1823) IPC handler intact for backward compatibility.
   - Manual interlocking (`O_TO_I` and `I_TO_I`) is **hard-suspended** whenever `isSequenceActive === true`.
2. **Macro Switches Isolation:**
   - Keep [`src/renderer/macro-switches.js`](../src/renderer/macro-switches.js) completely separate from reactive interlocking (macros are explicit operator batch presets, not reactive interlocks).
   - Whenever an interlock write updates one or more `.v2-do-switch` elements in the Renderer, call [`syncAllMacroSwitchStates()`](../src/renderer/renderer.js:528) so macro button badges (`ON` / `PARTIAL` / `OFF`) remain visually accurate.
3. **E2E Backward Compatibility:**
   - Preserve `#btn-manual-interlock` ID, `.active` class, default **ON** state, `"Redundant Interlock: ON"` / `"Redundant Interlock: OFF"` label text, and `localStorage` key `manual_dashboard_interlock_enabled` required by [`tests/e2e/sequence-engine.spec.js`](../tests/e2e/sequence-engine.spec.js:553), [`tests/e2e/macro-switches.spec.js`](../tests/e2e/macro-switches.spec.js:87), and [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js:578).
   - Ensure all new toolbar controls and the Rules Editor modal pass all 6 viewports (`1920x1080` down to `640x480`) and modal z-index/clipping checks in [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js:769).

---

## 2. System Architecture & Data Flow

```mermaid
flowchart TD
    subgraph Renderer ["Renderer Process - src/renderer/"]
        UI_Toolbar["Manual Toolbar: Redundant I-to-I, Auto-FB O-to-I, Interlock Rules"]
        UI_Switches["Manual Switches .v2-do-switch & LEDs .v2-di-led"]
        UI_Macros["Macro Panel syncAllMacroSwitchStates"]
        UI_Modal["Interlock Rules Editor Modal"]
        UI_Lockout["Lockout Overlay #manual-lockout"]
    end

    subgraph IPC ["Electron IPC Bridge - src/preload.js"]
        IPC_Rules["interlock:list/save/delete/toggle/reset/export/import"]
        IPC_Cfg["interlock:getConfig / interlock:setConfig"]
        IPC_In["interlock:triggerInput"]
        IPC_Evt["manual:setpoints-updated & state-update"]
    end

    subgraph Main ["Main Process - src/main.js"]
        Poll["scheduleTick 150ms when O-to-I ON / 500ms idle / 100ms sequence"]
        Engine["Pure Interlock Engine - src/interlock-engine.js"]
        SyncHelper["applyInterlockWrites - ADR 0001 3-Way Sync"]
        Cache["outputStateCache & latestIndicatorState"]
        DB["SQLite - src/db.js interlock_rules & manual_desired_state"]
        Modbus["ModbusManager enqueueHighPriority"]
        SeqGuard["Sequence Runner isSequenceActive Guard"]
    end

    UI_Modal <--> IPC_Rules <--> DB
    UI_Toolbar <--> IPC_Cfg <--> Main
    UI_Switches -->|Primary Write + Trigger| IPC_In --> Engine
    Poll -->|DI Snapshot if !isSequenceActive| Engine
    Engine -->|Deduplicated Write Plan| SyncHelper
    SyncHelper -->|1. Filter Live Devices| Modbus
    SyncHelper -->|2. PENDING + Grace Window| Cache
    SyncHelper -->|3. Batch Upsert| DB
    SyncHelper -->|4. Rollback Failures / Broadcast Success| IPC_Evt
    IPC_Evt --> UI_Switches
    UI_Switches --> UI_Macros
    SeqGuard -.->|Hard Suspend + Reseed Baseline| Engine
    SeqGuard -.->|Lock / Unlock + Resync DOM| UI_Lockout
```

---

## 3. Codebase Inspection Findings & Subtle Gaps Addressed

Inspection of the current codebase uncovered four important details that this architecture explicitly resolves:

1. **Canonical Tag Format:** Both [`resolveSignal()`](../src/sequence-engine/signal-map.js:606) and [`SIGNAL_LABELS`](../src/renderer/signal-labels.js:10) use **2-digit zero-padded canonical tags** (`I-00`..`I-09`, `I-10`..`I-127`, `O-00`..`O-09`, `O-10`..`O-79`), while [`src/renderer/macro-switches.js`](../src/renderer/macro-switches.js:15) uses unpadded inputs (`I-7`). All tags stored in SQLite and evaluated by the engine MUST be normalized via `normalizeTag()` to canonical zero-padded format (`O-5` → `O-05`, `I-5` → `I-05`, `I-105` → `I-105`).
2. **Non-Monotonic `O-XX` Coil Addressing:** Digital input mirrors (`di-{dev}-{addr}`) use the non-sequential mapping [`DI_POS_TO_ADDR`](../src/sequence-engine/signal-map.js:13) (`1:23, 2:17, 3:22, 4:16, 5:21, 6:20, 7:19, 8:18`). The engine MUST delegate address resolution to [`resolveSignal()`](../src/sequence-engine/signal-map.js:606) rather than re-implementing bit math.
3. **V3 Output Alias Discrepancy in `signal-map.js`:** [`LOGICAL_SIGNAL_ALIASES`](../src/sequence-engine/signal-map.js:171) defines V3 `L1_3: "O-02"`, `L4_6: "O-03"`, `CTF_BRK: "O-26"`, `C145: "O-27"`, whereas [`SIGNAL_LABELS`](../src/renderer/signal-labels.js:531) and [`src/sequences/05-reverser-notch1.js`](../src/sequences/05-reverser-notch1.js:77) map `O-02`/`O-03` to `VEPT1`/`VEPT2`, `O-26`/`O-27` to `L1, L2, L3`/`L4, L5, L6`, `O-13` to `CTF (BRK)`, and `O-15` to `C 145` for both V2 and V3. To prevent raising Pantograph 1 (`O-02`) from spuriously asserting `L1_FB`, V3 default `O_TO_I` seed rules follow the physical front-panel legend in [`SIGNAL_LABELS`](../src/renderer/signal-labels.js:523) (`O-26`/`O-27` → `I-25`, `O-13` → `I-33`, `O-15` → `I-68`) while preserving `signal-map.js` untouched.
4. **Unwired `#manual-lockout` & Post-Sequence DOM Drift:**
   - [`#manual-lockout`](../src/renderer/index.html:1290) exists in HTML/CSS but is never toggled by [`onSequenceStarted`](../src/renderer/renderer.js:2462) or [`onSequenceFinished`](../src/renderer/renderer.js:2628).
   - [`onSequenceFinished`](../src/renderer/renderer.js:2628) never refreshes `.v2-do-switch` / `.v2-ao-slider` controls from [`getDesiredStates()`](../src/preload.js:52) after [`resetAllDesiredStates()`](../src/main.js:200) clears setpoints to `0`.
   - Manual write IPC handlers (`modbus:directWrite`, `db:setDesiredState`, `db:setDesiredStatesBatch`, `db:resetAllDesiredStates`, `db:resetManualDefaults`) lack an `isSequenceActive` rejection guard in [`src/main.js`](../src/main.js:1257).
   - All three defects are closed as part of this specification.

---

## 4. SQLite Schema & Default Seeding (`src/db.js`)

### 4.1 Tables

Add two tables inside [`initDatabase()`](../src/db.js:16) in [`src/db.js`](../src/db.js) before the final `db.run(..., callback)` completion handler:

```sql
CREATE TABLE IF NOT EXISTS interlock_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    rule_type TEXT NOT NULL CHECK (rule_type IN ('I_TO_I', 'O_TO_I')),
    hardware_version TEXT NOT NULL DEFAULT 'all'
        CHECK (hardware_version IN ('v2', 'v3', 'all')),
    source_tag TEXT NOT NULL,
    trigger_edge TEXT NOT NULL DEFAULT 'both'
        CHECK (trigger_edge IN ('rising', 'falling', 'both')),
    bidirectional INTEGER NOT NULL DEFAULT 0
        CHECK (bidirectional IN (0, 1)),
    targets_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1
        CHECK (enabled IN (0, 1)),
    is_default INTEGER NOT NULL DEFAULT 0
        CHECK (is_default IN (0, 1)),
    notes TEXT NOT NULL DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_interlock_rules_lookup
    ON interlock_rules (rule_type, hardware_version, enabled);

CREATE TABLE IF NOT EXISTS interlock_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

#### Column & Payload Semantics
| Field | Type / Values | Semantics |
|---|---|---|
| `id` | `INTEGER` PK | Deterministic tie-breaker for rule evaluation ordering (`ORDER BY id ASC`). |
| `name` | `TEXT` (1..120 chars) | Human-readable rule label shown in Rules Editor (e.g. `"Step 5: Blower C107 Feedback"`). |
| `rule_type` | `'I_TO_I'` \| `'O_TO_I'` | `'I_TO_I'` requires `source_tag` matching `I-XX`; `'O_TO_I'` requires `source_tag` matching `O-XX`. |
| `hardware_version` | `'v2'` \| `'v3'` \| `'all'` | `'all'` applies in both V2 and V3 sessions; `'v2'`/`'v3'` apply only when active session version matches. |
| `source_tag` | `TEXT` | Canonical zero-padded tag (`I-00`..`I-127` for `I_TO_I`; `O-00`..`O-79` for `O_TO_I`). |
| `trigger_edge` | `'rising'` \| `'falling'` \| `'both'` | Which source transition(s) fire the rule. `I_TO_I` rules default to `'both'`. |
| `bidirectional` | `0` \| `1` | Allowed only when `rule_type === 'I_TO_I'` (coerced to `0` for `O_TO_I`). When `1`, toggling any target `I-XX` mirrors back to `source_tag`. |
| `targets_json` | JSON Array | Non-empty array of `{ tag: "I-XX", value: 0\|1, onFallingValue: 0\|1\|null }`. Targets must always be `I-00`..`I-127` and must not equal `source_tag`. |
| `enabled` | `0` \| `1` | Active toggle for individual rule without deleting it. |
| `is_default` | `0` \| `1` | `1` for factory-seeded rules; `0` for user-created or imported custom rules. |
| `notes` | `TEXT` | Optional engineering rationale / step reference (max 300 chars). |

#### Target Action Matrix (`targets_json` entry)
Each element of `targets_json` is normalized on save/import to `{ tag, value, onFallingValue }`:
- **Normal Mirror (`trigger_edge: 'both'`):** `{ tag: "I-66", value: 1, onFallingValue: 0 }` — rising `0→1` writes `1`; falling `1→0` writes `0`.
- **Inverted N/C Contact (`trigger_edge: 'both'`):** `{ tag: "I-63", value: 0, onFallingValue: 1 }` — rising `0→1` writes `0`; falling `1→0` writes `1`.
- **Bistable Latch / Rising-Only (`trigger_edge: 'rising'`):** `{ tag: "I-28", value: 1, onFallingValue: null }` — rising `0→1` writes `1`; falling `1→0` is a no-op (prevents clearing mechanical drum position contacts like `J1/J2` or `CTF` when the electrovalve de-energizes).
- **Mixed Multi-Target on `'both'`:** Any individual target with `onFallingValue: null` is written on rising edge and skipped on falling edge.
- **Falling-Only (`trigger_edge: 'falling'`):** Falling `1→0` writes `onFallingValue !== null ? onFallingValue : value`; rising `0→1` is a no-op.
- **Shorthand Normalization:** If JSON input omits `onFallingValue`:
  - When `trigger_edge === 'both'`, default `onFallingValue = value === 1 ? 0 : 1`.
  - When `trigger_edge === 'rising'`, default `onFallingValue = null`.
  - When `trigger_edge === 'falling'`, default `onFallingValue = value`.

### 4.2 Default Seed Rules Catalog

Seed definitions live in a dedicated pure data export `DEFAULT_INTERLOCK_RULES` inside `src/interlock-engine.js` (so both `src/db.js` and unit tests share a single source of truth).

#### A. Default `O_TO_I` Rules (Medha V2 Reference Chart + V3 Equivalents)

| # | Name | HW Ver | Source | Edge | Targets | Default Enabled | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Step 3: DJ Close Coil 1 → DJ_FB & CHBA (V2) | `v2` | `O-00` | `both` | `I-35: 1/0`, `I-71: 1/0` | `1` | Medha V2 DJ (`O-00`) → `DJ_FB` (`I-35`) & `CHBA` (`I-71`) |
| 2 | Step 3: DJ Close Coil 2 → DJ_FB & CHBA (V2) | `v2` | `O-04` | `both` | `I-35: 1/0`, `I-71: 1/0` | `1` | Medha V2 redundant DJ (`O-04`) → `DJ_FB` (`I-35`) & `CHBA` (`I-71`) |
| 3 | Step 3: DJ Close Coil 1 → DJ_NO1 & CHBA (V3) | `v3` | `O-00` | `both` | `I-60: 1/0`, `I-71: 1/0` | `1` | V3 `DJ_NO1` (`I-60`, auto-mirrors to `I-108` via `I→I`) & `CHBA` (`I-71`) |
| 4 | Step 3: DJ Close Coil 2 → DJ_NO1 & CHBA (V3) | `v3` | `O-04` | `both` | `I-60: 1/0`, `I-71: 1/0` | `1` | V3 redundant DJ (`O-04`) → `DJ_NO1` (`I-60`) & `CHBA` (`I-71`) |
| 5 | Step 4: Compressor C101/C103 Feedback | `all` | `O-08` | `both` | `I-18: 1/0` | `1` | `O-08` (C101/C103) → `I-18` (`C101_3FB`) |
| 6 | Step 5: Oil Cooler Blower C107 Feedback | `all` | `O-05` | `both` | `I-66: 1/0` | `1` | `O-05` (C107) → `I-66` (`C107_FB`) |
| 7 | Step 5: TM Blower 2 C106 Feedback (V2) | `v2` | `O-06` | `both` | `I-56: 1/0` | `1` | Medha V2 `O-06` (C106) → `I-56` (`C106_FB`) |
| 8 | Step 5: TM Blower 2 C106 Feedback (V3) | `v3` | `O-06` | `both` | `I-17: 1/0` | `1` | V3 `O-06` (C106) → `I-17` (`C106_FB`) |
| 9 | Step 5: TM Blower 1 C105 Feedback | `all` | `O-07` | `both` | `I-23: 1/0` | `1` | `O-07` (C105) → `I-23` (`C105_FB`) |
| 10 | Step 6: Reverser Forward Drum Position | `all` | `O-10` | `rising` | `I-28: 1/null`, `I-36: 0/null` | `1` | `O-10` (`J1,J2 FOR`) latches `I-28=1` and clears `I-36=0` |
| 11 | Step 6: Reverser Reverse Drum Position | `all` | `O-11` | `rising` | `I-36: 1/null`, `I-28: 0/null` | `1` | `O-11` (`J1,J2 REV`) latches `I-36=1` and clears `I-28=0` |
| 12 | Step 7: CTF Traction Drum Position | `all` | `O-12` | `rising` | `I-31: 1/null`, `I-33: 0/null` | `1` | `O-12` (`CTF RUN`) latches `I-31=1` and clears `I-33=0` |
| 13 | Step 7: Line Contactors L1-L3 Feedback (V2) | `v2` | `O-26` | `both` | `I-61: 1/0` | `1` | Medha V2 `O-26` (L1-3) → `I-61` (`L1 TO L6_FB`) |
| 14 | Step 7: Line Contactors L4-L6 Feedback (V2) | `v2` | `O-27` | `both` | `I-61: 1/0` | `1` | Medha V2 `O-27` (L4-6) → `I-61` (`L1 TO L6_FB`) |
| 15 | Step 7: Line Contactors L1-L3 Feedback (V3) | `v3` | `O-26` | `both` | `I-25: 1/0` | `1` | V3 `O-26` (L1-3) → `I-25` (`L1_FB`) |
| 16 | Step 7: Line Contactors L4-L6 Feedback (V3) | `v3` | `O-27` | `both` | `I-25: 1/0` | `1` | V3 `O-27` (L4-6) → `I-25` (`L1_FB`) |
| 17 | Step 8: CTF Dynamic Brake Drum Position | `all` | `O-13` | `rising` | `I-33: 1/null`, `I-31: 0/null` | `1` | `O-13` (`CTF BRK`) latches `I-33=1` and clears `I-31=0` |
| 18 | Step 8: DBR Contactor C145 Feedback | `all` | `O-15` | `both` | `I-68: 1/0` | `1` | `O-15` (C145) → `I-68` (`C 145 N/O`) |
| 19 | [Optional] Step 3 ARNO C118 N/C Inverted | `all` | `O-01` | `both` | `I-63: 0/1` | **`0`** | Disabled by default. Opens `I-63` (and Card-7 twin `I-107` V2 / `I-111` V3) while `O-01` (`C118 BLSI`) is energized. |
| 20 | [Optional] Step 7 GR-0 Drop on Notch-Up | `all` | `O-14` | `rising` | `I-19: 0/null` | **`0`** | Disabled by default. Drops `I-19` (`GR-0`) when `O-14` (`VE UP`) energizes off Notch 0. |

> **Why Reverser (`O-10`/`O-11`) and CTF (`O-12`/`O-13`) use `trigger_edge: 'rising'`:** On the locomotive, `J1/J2` and `CTF` are bistable pneumatic drums whose mechanical position contacts (`I-28`/`I-36`, `I-31`/`I-33`) stay latched after the electrovalve de-energizes. Using `rising` with opposing-contact clearing guarantees that de-energizing `O-10` never drops both `I-28` and `I-36` to `0` (which would falsely trigger a drum-stuck fault).
>
> **Why `O-01` (ARNO C118 N/C) and `O-14` (GR-0 drop) default to `enabled: 0`:** ARNO C118 behavior does not apply to SIV locomotives (`I-82=1`), and operators frequently leave `I-19` (`GR-0`) under manual control during Notch-0 standstill testing. Seeding them disabled-by-default makes them one click away in the Rules Editor without surprising existing workflows.

#### B. Default `I_TO_I` Rules (Card-7 Redundant Pairs — 16 V2 + 16 V3)
Generated programmatically in `DEFAULT_INTERLOCK_RULES` directly from [`REDUNDANT_INPUT_PAIRS`](../src/sequence-engine/signal-map.js:110) (read-only import, zero mutation of `signal-map.js`):
- **16 V2 pairs** (`hardware_version: 'v2'`, `rule_type: 'I_TO_I'`, `trigger_edge: 'both'`, `bidirectional: 1`, `enabled: 1`, `is_default: 1`):  
  `I-13 ↔ I-96`, `I-21 ↔ I-97`, `I-22 ↔ I-98`, `I-25 ↔ I-99`, `I-49 ↔ I-100`, `I-50 ↔ I-101`, `I-51 ↔ I-102`, `I-52 ↔ I-103`, `I-53 ↔ I-104`, `I-54 ↔ I-105`, `I-64 ↔ I-106`, `I-63 ↔ I-107`, `I-48 ↔ I-108`, `I-15 ↔ I-109`, `I-17 ↔ I-110`, `I-65 ↔ I-111`.
- **16 V3 pairs** (`hardware_version: 'v3'`, `rule_type: 'I_TO_I'`, `trigger_edge: 'both'`, `bidirectional: 1`, `enabled: 1`, `is_default: 1`):  
  `I-48 ↔ I-96`, `I-49 ↔ I-97`, `I-50 ↔ I-98`, `I-51 ↔ I-99`, `I-52 ↔ I-100`, `I-53 ↔ I-101`, `I-54 ↔ I-102`, `I-55 ↔ I-103`, `I-56 ↔ I-104`, `I-57 ↔ I-105`, `I-58 ↔ I-106`, `I-59 ↔ I-107`, `I-60 ↔ I-108`, `I-61 ↔ I-109`, `I-62 ↔ I-110`, `I-63 ↔ I-111`.

### 4.3 Idempotent Seeding, Reset & DB CRUD Methods (`src/db.js`)

1. **Idempotent Startup Seeding (`seedDefaultInterlockRulesIfNeeded()`):**
   - Called inside [`initDatabase()`](../src/db.js:138) right after `migrateLegacyTestMetadata()`.
   - Checks `SELECT value FROM interlock_meta WHERE key = 'seeded_v1'`.
   - If absent: inside a single SQLite `BEGIN TRANSACTION ... COMMIT`, inserts all 52 `DEFAULT_INTERLOCK_RULES` rows and writes `INSERT OR REPLACE INTO interlock_meta (key, value) VALUES ('seeded_v1', '1')`.
   - Using `interlock_meta` ensures upgrading an existing `database.sqlite` seeds cleanly once, while intentionally deleting all rules in the UI does **not** resurrect them on restart.
2. **DB Functions Exported by `src/db.js`:**
   - `getInterlockRules(filter?)` — returns parsed rows (`targets` array hydrated from `targets_json`, booleans `bidirectional`, `enabled`, `is_default`), ordered by `id ASC`.
   - `saveInterlockRule(rule)` — validates via `validateInterlockRule()` (from `src/interlock-engine.js`), inserts when `!rule.id` or updates when `rule.id` exists (`updated_at = CURRENT_TIMESTAMP`). Returns `{ success, rule, error?, fieldErrors? }`.
   - `deleteInterlockRule(id)` — deletes by `id`. Returns `{ success, changes }`.
   - `toggleInterlockRule(id, enabled)` — updates `enabled` (`0`/`1`) and `updated_at`. Returns `{ success, rule }`.
   - `resetInterlockRulesToDefaults()` — atomic transaction: `DELETE FROM interlock_rules`, resets `sqlite_sequence` for `interlock_rules`, re-inserts all `DEFAULT_INTERLOCK_RULES`, updates `interlock_meta`. Returns `{ success, count, rules }`.
   - `importInterlockRules(rules, mode)` — atomic transaction supporting `mode: 'replace' | 'merge'`:
     - Validates **all** incoming rules upfront before mutating DB (fail-fast with indexed error list if any rule is invalid).
     - `'replace'`: deletes existing rules and inserts imported rules (`is_default: 0`).
     - `'merge'`: appends imported rules (deduplicating exact `(rule_type, hardware_version, source_tag, trigger_edge, targets_json)` matches).

### 4.4 JSON Export / Import File Schema

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-30T21:18:13.368Z",
  "appVersion": "1.13.11",
  "rules": [
    {
      "name": "Step 5: Oil Cooler Blower C107 Feedback",
      "rule_type": "O_TO_I",
      "hardware_version": "all",
      "source_tag": "O-05",
      "trigger_edge": "both",
      "bidirectional": false,
      "targets": [
        { "tag": "I-66", "value": 1, "onFallingValue": 0 }
      ],
      "enabled": true,
      "notes": "O-05 (C107) -> I-66 (C107_FB)"
    }
  ]
}
```

Validation rejects unsupported `schemaVersion`, non-array `rules`, unknown tags, out-of-range pins (`I > 127` or `O > 79`), `O_TO_I` rules with `I-XX` source, `I_TO_I` rules with `O-XX` source, non-`I-XX` targets, self-targeting (`source_tag === target.tag`), empty `targets`, or non-binary target values.

---

## 5. Pure Generic Interlocking Engine (`src/interlock-engine.js`)

Create a new, zero-Electron, zero-SQLite, pure Node.js module [`src/interlock-engine.js`](../src/interlock-engine.js) so every rule evaluation, edge-detection, cycle-prevention, and conflict-resolution case can be unit-tested exhaustively with Jest.

### 5.1 Tag Normalization & Signal Resolution
- `normalizeTag(rawTag)`:
  - Trims, uppercases, matches `/^([IO])-(\d+)$/` (also accepts direct `do-{d}-{a}` / `di-{d}-{a}` via [`resolveSignal()`](../src/sequence-engine/signal-map.js:606)).
  - Validates `I` in `0..127` and `O` in `0..79`.
  - Returns zero-padded canonical string: `I-5` → `"I-05"`, `O-0` → `"O-00"`, `I-105` → `"I-105"`.
- `resolveInterlockTag(tag)`:
  - Delegates directly to [`resolveSignal(normalizeTag(tag))`](../src/sequence-engine/signal-map.js:606) to return `{ tag, type, devId, address, guiId }`.
  - Guarantees 100% consistency with [`DI_POS_TO_ADDR`](../src/sequence-engine/signal-map.js:13) and `do-{dev}-{addr}` addressing.
- `validateInterlockRule(rawRule)`:
  - Validates and returns `{ valid, errors, fieldErrors, normalized }`.

### 5.2 Stateful Edge-Detection Engine (`class InterlockEngine`)

```js
class InterlockEngine {
  constructor() {
    // Map<guiId, 0 | 1> for observed MPCS outputs (di-{dev}-{addr})
    this.lastObservedOutputs = new Map();
    // Optional suppression deadline (ms epoch) used after sequence end
    this.suppressUntilMs = 0;
  }

  /** Clear all baseline entries so the next fresh poll re-establishes baseline without firing edges. */
  resetBaseline(suppressMs = 0) { ... }

  /** Populate baseline directly from latestIndicatorState snapshot (e.g., when toggling O->I ON or switching V2/V3). */
  reseedBaseline(indicatorSnapshot) { ... }

  /** Clear baseline entries belonging to a single board (di-{devId}-*) on disconnect / reconnect. */
  clearDeviceBaseline(devId) { ... }

  /**
   * Detect rising/falling edges on di-* outputs and evaluate matching O_TO_I rules
   * (plus optional transitive I_TO_I expansion).
   *
   * @param {Object} currentSnapshot - { [guiId]: 0|1 | { processValue: 0|1 } }
   * @param {Array} activeRules - All rules loaded from DB (engine filters by enabled & hardwareVersion)
   * @param {'v2'|'v3'} hardwareVersion
   * @param {Object} [options] - { expandIToI: boolean, nowMs?: number }
   * @returns {{
   *   writes: Array<{ tag, guiId, devId, addr, value, triggeredByRuleIds, depth }>,
   *   edges: Array<{ tag, guiId, prev, next, edge: 'rising'|'falling' }>,
   *   conflicts: Array<{ tag, guiId, keptValue, droppedValue, winningRuleIds, droppedRuleIds }>
   * }}
   */
  evaluateOutputEdges(currentSnapshot, activeRules, hardwareVersion, options = {}) { ... }

  /**
   * Evaluate I_TO_I rules for a manual switch toggle (with bidirectional support,
   * multi-hop transitive expansion, and visited-set cycle detection).
   *
   * @param {string} sourceTagOrGuiId - e.g. "I-54" or "do-4-6"
   * @param {0|1|boolean} newValue
   * @param {Array} activeRules
   * @param {'v2'|'v3'} hardwareVersion
   * @returns {{
   *   writes: Array<{ tag, guiId, devId, addr, value, triggeredByRuleIds, depth }>,
   *   conflicts: Array<{ ... }>
   * }}
   */
  evaluateInputChange(sourceTagOrGuiId, newValue, activeRules, hardwareVersion) { ... }
}
```

### 5.3 Evaluation Semantics, Cycle Detection & Conflict Resolution

1. **First-Observation Baseline Invariant:**
   - In `evaluateOutputEdges()`, for every `di-{dev}-{addr}` key in `currentSnapshot`:
     - Extract binary `nextVal = raw ? 1 : 0`.
     - If `!this.lastObservedOutputs.has(guiId)`: record `this.lastObservedOutputs.set(guiId, nextVal)` and **do not emit an edge**.
     - Else if `nowMs < this.suppressUntilMs`: update `this.lastObservedOutputs.set(guiId, nextVal)` silently and **do not emit an edge**.
     - Else if `prevVal !== nextVal`: update `this.lastObservedOutputs.set(guiId, nextVal)` and record `{ tag, guiId, prev: prevVal, next: nextVal, edge: nextVal === 1 ? 'rising' : 'falling' }`.
   - This guarantees zero spurious writes on app startup, enabling `O -> I`, switching V2/V3, device reconnect, or post-sequence settle.
2. **Matching Rules Filter:**
   - A rule matches if `rule.enabled` is truthy AND `(rule.hardware_version === 'all' || rule.hardware_version === hardwareVersion)`.
   - Rules are processed in deterministic `rule.id ASC` order.
3. **Transitive `I -> I` Expansion & Cycle Detection (BFS with Visited Set):**
   - Used in both `evaluateInputChange()` and `evaluateOutputEdges()` (when `options.expandIToI !== false`).
   - Initialize `visited = new Set([initialTags...])` (the triggering pin(s) are never written back to themselves).
   - Queue entries `{ tag, value, depth }`. For each popped item:
     - Check every matching `I_TO_I` rule:
       - **Forward match:** `rule.source_tag === item.tag` → compute target action using `edge = item.value === 1 ? 'rising' : 'falling'` against `rule.trigger_edge` and each `target`'s `{ value, onFallingValue }`.
       - **Reverse match (when `rule.bidirectional` is true):** any `target` with `target.tag === item.tag` → infer polarity:
         - Normal mirror (`target.value === 1 && target.onFallingValue === 0`): drives `rule.source_tag` to `item.value`.
         - Inverted mirror (`target.value === 0 && target.onFallingValue === 1`): drives `rule.source_tag` to `item.value === 1 ? 0 : 1`.
         - Non-symmetric unidirectional target (`onFallingValue === null`): reverse match only fires if `item.value === target.value`, driving `rule.source_tag` to `1` (or skipped if ambiguous).
     - If a resulting `targetTag` is already in `visited`: do **not** re-enqueue (terminates all 2-cycles `A↔B` and N-cycles `A→B→C→A` in `O(V + E)`).
     - Otherwise add `targetTag` to `visited` and enqueue `{ tag: targetTag, value: targetVal, depth: item.depth + 1 }`.
4. **Deterministic Deduplication & Conflict Resolution:**
   - Maintain `plannedByGuiId = new Map()`.
   - When a candidate write `{ tag, guiId, devId, addr, value, ruleId, depth }` arrives:
     - If not present in `plannedByGuiId`: insert `{ ..., triggeredByRuleIds: [ruleId] }`.
     - If present with the **same `value`**: append `ruleId` to `triggeredByRuleIds` (deduplicated).
     - If present with a **different `value`**:
       - **Precedence rule:** Lower `depth` always wins (a direct `O -> I` rule at `depth 0` is never overridden by a transitive `I -> I` rule at `depth >= 1`). Within the same `depth`, higher `rule.id` wins (explicit later rule overrides earlier default).
       - Record the conflict in `conflicts[]` so Main Process logs a `log.warn` diagnostic.
5. **Deterministic Sort Order:**
   - Return `writes` sorted by `(devId ASC, addr ASC)` so multi-board writes are predictable and easy to assert in unit/E2E tests.

---

## 6. Main Process Integration (`src/main.js` & `src/preload.js`)

### 6.1 Runtime State & Rule Caching in `src/main.js`

```js
const { InterlockEngine } = require("./interlock-engine");
const interlockEngine = new InterlockEngine();

// Runtime toggle state (Manual Dashboard ONLY)
const interlockConfig = {
  iToIEnabled: true,   // Defaults ON for E2E backward compatibility (#btn-manual-interlock)
  oToIEnabled: false,  // Defaults OFF for operator safety until explicitly enabled
};

let _interlockRulesCache = null; // Invalidated on any interlock:* mutation IPC
```

- `getActiveHardwareVersion()` helper in [`src/main.js`](../src/main.js):
  ```js
  function getActiveHardwareVersion() {
    if (
      sessionMode === SESSION_MODES.CONFIGURED &&
      activeSession &&
      (activeSession.hardware_version === "v2" ||
        activeSession.hardware_version === "v3")
    ) {
      return activeSession.hardware_version;
    }
    return "v3";
  }
  ```
  Matches [`getActiveManualHardwareVersion()`](../src/renderer/renderer.js:499) exactly.

### 6.2 Baseline Lifecycle & Sequence Suspension Hooks

| Lifecycle Event | Action on `interlockEngine` & `interlockConfig` | Rationale |
|---|---|---|
| App startup | `interlockEngine.resetBaseline()` | First poll seeds baseline with zero edges. |
| `oToIEnabled`: `false → true` | `interlockEngine.reseedBaseline(latestIndicatorState)` | Enabling `O→I` while `O-00` is already HIGH must not fire a false rising edge. |
| `isSequenceActive`: `false → true` | Hard-suspend `O→I` evaluation & block manual write IPCs | Sequence Engine owns the bench exclusively. |
| `isSequenceActive`: `true → false` | `interlockEngine.resetBaseline(500)` (clears map + 500 ms post-teardown settle holdoff) | Prevents stale pre-teardown outputs or post-teardown drop lag from firing `O→I` (especially inverted rules like `O-01→I-63`). |
| Sequence finishes with **Debug Freeze on Failure** | Force `interlockConfig.oToIEnabled = false` and emit `interlock:config-updated` | Protects frozen multimeter inspection state from any post-failure relay drop. |
| `session:save` / `session:enter-bench-mode` | `interlockEngine.reseedBaseline(latestIndicatorState)` | Switching V2 ↔ V3 never fires edges on static outputs. |
| `modbusManager.on("live", { ip, port })` | Look up `dev.id` and call `interlockEngine.clearDeviceBaseline(dev.id)` | First poll after board reconnect establishes fresh baseline. |
| `modbusManager.on("statusChanged", statuses)` | For each status where `s.state !== "LIVE"`, call `interlockEngine.clearDeviceBaseline(s.unitId)` | Drops stale output values when a board disconnects. |
| `scheduleTick()` skips offline board | `interlockEngine.clearDeviceBaseline(dev.id)` | Defense-in-depth if socket closes between events. |

### 6.3 Integration Inside `scheduleTick()` (`src/main.js`)

1. **Dynamic Poll Cadence** (updating [`src/main.js:625`](../src/main.js:625)):
   ```js
   const targetCadence = isSequenceActive
     ? 100
     : interlockConfig.oToIEnabled && activeDashboard === "manual-dashboard-v2"
       ? 150
       : 500;
   ```
   - Keeps the self-scheduling recursive `setTimeout` invariant intact (never overlapping ticks).
   - At 150 ms polling + ~15–30 ms `enqueueHighPriority` write RTT, worst-case `O -> I` response time is `< 200 ms`, giving a 5× margin inside `< 1.0 s` contactor watchdogs and a 10× margin inside `< 2.0 s` DJ close windows.

2. **Tick Evaluation Placement** (after `await Promise.all(promises)` and `latestIndicatorState` update at [`src/main.js:603`](../src/main.js:603), before scheduling next tick):
   - Guard: `if (!isSequenceActive && interlockConfig.oToIEnabled && activeDashboard === "manual-dashboard-v2" && updates.length > 0)`:
     - Build `diSnapshot` from the `di-*` entries polled in this tick (`updates.filter(u => u.guiId.startsWith("di-"))`).
     - Fetch `rules = await getCachedInterlockRules()`.
     - Call `const evalRes = interlockEngine.evaluateOutputEdges(diSnapshot, rules, getActiveHardwareVersion(), { expandIToI: interlockConfig.iToIEnabled })`.
     - Log any `evalRes.conflicts` via `log.warn(...)`.
     - If `evalRes.writes.length > 0`, execute `await applyInterlockWrites(evalRes.writes, { source: "O_TO_I", edges: evalRes.edges })`.
   - Note: Re-check `if (isSequenceActive) return;` immediately before executing writes in case `sequence:start` arrived mid-tick!

### 6.4 ADR 0001 3-Way Sync Execution Helper (`applyInterlockWrites`)

A single shared helper in [`src/main.js`](../src/main.js) executes BOTH `O_TO_I` and `I_TO_I` write plans with full ADR 0001 compliance:

```mermaid
sequenceDiagram
    participant Engine as InterlockEngine
    participant Sync as applyInterlockWrites
    participant Cache as outputStateCache & SQLite
    participant Modbus as ModbusManager
    participant UI as Renderer

    Engine->>Sync: writes [guiId, devId, addr, value, triggeredByRuleIds]
    Sync->>Sync: Guard !isSequenceActive & filter LIVE devices
    Sync->>Cache: Capture prevSetpoint; set PENDING + grace window (1500ms)
    Sync->>Cache: db.setDesiredStatesBatch(eligibleEntries)
    par Parallel across devices, sequential per device
        Sync->>Modbus: enqueueHighPriority writeCoil(addr, !!value) [setID(devId)]
    end
    alt Any write failed
        Sync->>Cache: Rollback outputStateCache & db.setDesiredStatesBatch(prevSetpoint)
    end
    Sync->>UI: webContents.send("manual:setpoints-updated", appliedUpdates)
    UI->>UI: setSwitchElementValue(el, value) + syncAllMacroSwitchStates()
```

Detailed steps inside `applyInterlockWrites(writes, meta)`:
1. **Sequence Abort Guard:** If `isSequenceActive`, abort immediately and return `{ success: false, code: "SEQUENCE_ACTIVE", applied: [], failed: [], offline: [] }`.
2. **Device Filtering:** Fetch `devices = await db.getDevices()`. Partition `writes` into `eligible` (device exists with `ip`/`port` AND `conn && conn.isConnected && conn.client && conn.client.isOpen`) and `offline` (not connected). Never mutate `outputStateCache` or SQLite for offline devices.
3. **Capture Previous Setpoints & Mark PENDING (ADR 0001):**
   - For each `w` in `eligible`, record `prevSetpoint = outputStateCache[w.guiId]?.setpoint ?? 0`.
   - Upsert `outputStateCache[w.guiId]` with:
     - `setpoint: w.value`
     - `confirmationState: "PENDING"`
     - `pendingUntil: Date.now() + CONFIRMATION_GRACE_MS`
     - `consecutiveFails: 0` (clears any prior `FAULT` state on intentional interlock command)
   - Persist all eligible targets atomically via `await db.setDesiredStatesBatch(eligible.map(w => ({ guiId: w.guiId, value: w.value })))`.
4. **Hardware Writes (Parallel Across Boards, Sequential Per Board):**
   - Group `eligible` by `devId`.
   - Run `Promise.all` across boards; inside each board loop sequentially calling:
     ```js
     await modbusManager.enqueueHighPriority(dev.ip, dev.port, async (client) => {
       client.setID(dev.id);
       await client.writeCoil(w.addr, !!w.value);
     });
     ```
   - Track `applied[]` and `failed[]`.
5. **Failure Rollback:**
   - If `failed.length > 0`: restore `outputStateCache[f.guiId].setpoint = f.prevSetpoint`, `pendingUntil = Date.now() + CONFIRMATION_GRACE_MS`, and call `await db.setDesiredStatesBatch(failed.map(f => ({ guiId: f.guiId, value: f.prevSetpoint })))`.
6. **Broadcast to Renderer:**
   - If `applied.length > 0` and `mainWindow && !mainWindow.isDestroyed()`:
     ```js
     mainWindow.webContents.send("manual:setpoints-updated", {
       source: meta.source, // 'O_TO_I' | 'I_TO_I'
       updates: applied.map((w) => ({
         guiId: w.guiId,
         tag: w.tag,
         value: w.value,
         triggeredByRuleIds: w.triggeredByRuleIds,
       })),
     });
     ```
7. **Audit Logging:** Log concise `log.info("[Interlock] ...")` showing triggering edge/pin, applied pins, and any offline/failed pins.

### 6.5 Sequence Lockout Guards on Existing Manual IPCs (`src/main.js`)

Add a shared guard helper in [`src/main.js`](../src/main.js):
```js
function rejectIfSequenceActive(channel) {
  if (!isSequenceActive) return null;
  log.warn(`[IPC] ${channel} rejected — automated sequence is active`);
  return {
    success: false,
    code: "SEQUENCE_ACTIVE",
    error: "Manual controls are locked while an automated sequence is running.",
  };
}
```
Apply `rejectIfSequenceActive(...)` at the top of:
- `modbus:directWrite` ([`src/main.js:1258`](../src/main.js:1258))
- `db:setDesiredState` ([`src/main.js:1338`](../src/main.js:1338))
- `db:setDesiredStatesBatch` ([`src/main.js:1353`](../src/main.js:1353))
- `db:resetAllDesiredStates` ([`src/main.js:1377`](../src/main.js:1377))
- `db:resetManualDefaults` ([`src/main.js:1489`](../src/main.js:1489))
- `interlock:triggerInput` (new)

> **Verification:** [`sequenceRunner`](../src/main.js:157) invokes its own injected `directWrite` and `resetAllDesiredStates` closures directly in Main Process (never through `ipcMain`), so these IPC guards cannot interfere with sequence execution or teardown.

### 6.6 IPC Contract (`src/main.js` & `src/preload.js`)

| IPC Channel | Preload Method (`window.api.*`) | Request Payload | Response Payload |
|---|---|---|---|
| `interlock:listRules` | `listInterlockRules(filter?)` | `{ rule_type?, hardware_version? }` (optional) | `Rule[]` |
| `interlock:saveRule` | `saveInterlockRule(rule)` | `{ id?, name, rule_type, hardware_version, source_tag, trigger_edge, bidirectional, targets, enabled, notes }` | `{ success, rule?, error?, fieldErrors? }` |
| `interlock:deleteRule` | `deleteInterlockRule(id)` | `id: number` | `{ success, changes?, error? }` |
| `interlock:toggleRule` | `toggleInterlockRule(id, enabled)` | `{ id, enabled }` | `{ success, rule?, error? }` |
| `interlock:resetDefaults` | `resetInterlockRulesToDefaults()` | *(none)* | `{ success, count, rules }` |
| `interlock:exportRules` | `exportInterlockRules()` | *(none — opens native `dialog.showSaveDialog` for `.json`)* | `{ success, canceled?, filePath?, count?, error? }` |
| `interlock:importRules` | `importInterlockRules(options?)` | `{ mode: 'replace' \| 'merge', filePath?, jsonData? }` *(opens `dialog.showOpenDialog` if neither `filePath` nor `jsonData` provided)* | `{ success, canceled?, importedCount?, skippedCount?, errors?, rules? }` |
| `interlock:getConfig` | `getInterlockConfig()` | *(none)* | `{ iToIEnabled, oToIEnabled, activeHardwareVersion, activeRuleCounts: { iToI, oToI } }` |
| `interlock:setConfig` | `setInterlockConfig(patch)` | `{ iToIEnabled?, oToIEnabled? }` | `{ success, config }` |
| `interlock:triggerInput` | `triggerInputInterlock(payload)` | `{ guiId, tag?, value, hardwareVersion? }` | `{ success, applied, failed, offline, error? }` |
| *(event)* `manual:setpoints-updated` | `onManualSetpointsUpdated(cb)` | `{ source, updates: [{ guiId, tag, value, triggeredByRuleIds }] }` | *(push event; removes prior listeners cleanly)* |
| *(event)* `interlock:config-updated` | `onInterlockConfigUpdated(cb)` | `{ iToIEnabled, oToIEnabled, reason? }` | *(push event, e.g., auto-off on Debug Freeze)* |

---

## 7. Manual Dashboard v2 UI & Lockout (`src/renderer/index.html` & `src/renderer/renderer.js`)

### 7.1 Toolbar Controls in `.v2-action-bar` (`src/renderer/index.html:1294`)

Keep all existing buttons and IDs untouched. Extend the interlock cluster at the right end of `.v2-action-bar` (which already uses `display: flex; align-items: center; gap: 8px; flex-wrap: wrap;`):

1. **`#btn-manual-interlock`** *(existing — preserved 100%)*:
   - Default ON (`class="action-btn active"`), text `"🔗 Redundant Interlock: ON"` / `"🔓 Redundant Interlock: OFF"`.
   - Controls `interlockConfig.iToIEnabled` (`I -> I` rules).
   - Syncs with `localStorage` key `manual_dashboard_interlock_enabled` AND calls `window.api.setInterlockConfig({ iToIEnabled })`.
   - On page startup (`DOMContentLoaded`), reads `localStorage.getItem("manual_dashboard_interlock_enabled")` (defaulting to `true` when absent) and calls `window.api.setInterlockConfig({ iToIEnabled })` so E2E tests that clear `localStorage` and reload (`macro-switches.spec.js:87`, `ui-audit.spec.js:411`) always start with `iToIEnabled === true`!
2. **`#btn-manual-o2i-interlock`** *(new)*:
   - Default **OFF** (`class="action-btn"`), text `"⚡ Auto-Feedback (O→I): OFF"` (slate/neutral) when OFF; `"⚡ Auto-Feedback (O→I): ON"` (amber/indigo active accent `#b45309` or `#1d4ed8` with `.active` class and pulse dot/badge) when ON.
   - Calls `window.api.setInterlockConfig({ oToIEnabled: !oToIEnabled })` and persists in `localStorage` key `manual_dashboard_o2i_interlock_enabled` (default `false` when absent; synced to Main on startup).
   - Tooltip clearly states: `"Automatically drives feedback inputs (I-XX) on MPCS output (O-XX) transitions using configured O→I rules (150ms fast polling)"`.
3. **`#btn-interlock-rules`** *(new)*:
   - Text `"⚙ Interlock Rules"` with a subtle count badge `#interlock-rules-count` (e.g., showing active rule count for current V2/V3 spec).
   - Opens `#modal-interlock-rules`.

> **UI-04 Viewport Safety (`640x480`..`1920x1080`):** All three buttons sit inside `.v2-action-bar` with `flex-wrap: wrap`, concise text, and no fixed width exceeding `220px`, ensuring zero horizontal overflow and zero button overlap across all 6 viewports in [`tests/e2e/ui-audit.spec.js`](../tests/e2e/ui-audit.spec.js:769).

### 7.2 Interlock Rules Editor Modal (`#modal-interlock-rules`)

Follows the exact responsive flex-column modal architecture of [`#modal-session-setup`](../src/renderer/index.html:355) (`.modal-overlay` at `z-index: 10000` with `.modal-content.modal-content--interlock` having `width: 900px; max-width: calc(100vw - 32px); max-height: calc(100vh - 32px); display: flex; flex-direction: column; overflow: hidden;` and scrollable `.interlock-modal-body`) so it fits cleanly at `640x480`, `800x600`, and `1200x800` with zero footer occlusion or button clipping (passing UI-06 standards).

#### Modal Layout
1. **Header (fixed):**
   - Title: `"Interlock Rules Engine"` + active session version pill (e.g., `Active Spec: MPCS V2` / `MPCS V3`).
   - Close button `#btn-close-interlock-modal` (`×`), plus `Escape` key & backdrop-click dismissal.
2. **Filter & Action Toolbar (fixed):**
   - Rule Type filter tabs (`role="tablist"`):
     - `#interlock-filter-all` (`All`)
     - `#interlock-filter-o2i` (`O → I Auto-Feedback`)
     - `#interlock-filter-i2i` (`I → I Redundant`)
   - Hardware Version filter dropdown `#interlock-filter-hw`: `All Versions`, `Active Spec Only`, `V2`, `V3`, `All (V2 & V3)`.
   - Search box `#interlock-search-input` (filters by rule name, pin tag, or signal label).
   - Primary button `#btn-add-interlock-rule` (`+ Add Rule`).
3. **Scrollable Body (`.interlock-modal-body`):**
   - **Rules Table (`#interlock-rules-table`):**
     - Columns: `Enabled` (checkbox toggle calling `toggleInterlockRule`), `Type` (`O→I` / `I→I` pill), `Spec` (`V2` / `V3` / `ALL` pill), `Rule Name & Notes`, `Source Pin` (shows canonical tag + human label from [`SIGNAL_LABELS`](../src/renderer/signal-labels.js:10) for active spec, e.g., `O-05 (C107)`), `Edge` (`Rising` / `Falling` / `Both` + `⇄` badge if bidirectional), `Targets` (chips e.g. `I-66: 1/0`), `Actions` (`Edit`, `Delete`).
   - **Inline Add/Edit Rule Drawer / Form (`#interlock-rule-form`, hidden until `+ Add Rule` or `Edit` clicked):**
     - `Rule Name` (`#interlock-form-name`, required text)
     - `Rule Type` (`#interlock-form-type`: `O_TO_I` | `I_TO_I`)
     - `Hardware Version` (`#interlock-form-hw`: `all` | `v2` | `v3`)
     - `Source Pin` (`#interlock-form-source`: searchable `<select>` dynamically populated with `O-00`..`O-63` for `O_TO_I` or `I-00`..`I-127` for `I_TO_I`, displaying `"O-05 — C107"` / `"I-54 — QLM"` from `window.SIGNAL_LABELS`)
     - `Trigger Edge` (`#interlock-form-edge`: `both` | `rising` | `falling`)
     - `Bidirectional` (`#interlock-form-bidirectional` checkbox — visible/enabled only when `Rule Type === 'I_TO_I'`)
     - **Dynamic Multi-Target Rows (`#interlock-form-targets`):**
       - Each row has: Target `I-XX` pin selector (with human-readable label), `On Trigger Value` (`1 (HIGH)` / `0 (LOW)`), `On Falling Edge` (`0 (LOW)` / `1 (HIGH)` / `No Change`, shown when `Trigger Edge === 'both'`), and Remove row (`×`) button.
       - `+ Add Target Pin` button (`#btn-add-interlock-target`).
     - `Notes` (`#interlock-form-notes`, optional)
     - Inline validation error summary `#interlock-form-error`.
     - Form buttons: `#btn-save-interlock-rule` (`Save Rule`) & `#btn-cancel-interlock-rule` (`Cancel`).
4. **Footer (fixed):**
   - Left actions:
     - `#btn-export-interlock-rules` (`Export JSON`)
     - `#btn-import-interlock-rules` (`Import JSON` — prompts `Replace all rules` vs `Merge with existing`)
     - `#btn-reset-interlock-rules` (`Reset Defaults` — guarded by `confirm(...)`)
   - Right action:
     - `#btn-done-interlock-modal` (`Close`)

### 7.3 Renderer Event Wiring (`src/renderer/renderer.js`)

1. **Migrate `.v2-do-switch` `change` Handler ([`renderer.js:753–797`](../src/renderer/renderer.js:753)):**
   - Keep primary switch write (`getDeviceTarget` → `setDesiredState` → `directWrite` → rollback on failure) unchanged.
   - Replace the old `window.api.getRedundantPartners(...)` loop with:
     ```js
     if (isManualInterlockEnabled && window.api.triggerInputInterlock) {
       const activeVersion = getActiveManualHardwareVersion();
       const iRes = await window.api.triggerInputInterlock({
         guiId,
         value: val ? 1 : 0,
         hardwareVersion: activeVersion,
       });
       if (iRes && iRes.offline && iRes.offline.length > 0) {
         const tags = iRes.offline.map((o) => `${o.tag} (Device ${o.devId})`).join(", ");
         window.showStatus(`Interlock target offline: ${tags}`, true);
       } else if (iRes && iRes.failed && iRes.failed.length > 0) {
         const msg = iRes.failed.map((f) => `${f.tag}: ${f.error}`).join("; ");
         window.showStatus(`Interlock target write failed: ${msg}`, true);
       }
     }
     ```
   - Notice that successful target switches are updated via `onManualSetpointsUpdated` (and we can also defensively apply `iRes.applied` synchronously before returning so UI state is immediately up-to-date within the `change` handler tick, preventing any IPC ordering race with fast E2E assertions!).
2. **`onManualSetpointsUpdated` Listener:**
   ```js
   if (window.api && window.api.onManualSetpointsUpdated) {
     window.api.onManualSetpointsUpdated((payload) => {
       if (!payload || !Array.isArray(payload.updates)) return;
       for (const item of payload.updates) {
         const el = document.getElementById(item.guiId);
         if (el) {
           setSwitchElementValue(el, item.value ? 1 : 0);
         }
         const dot = document.getElementById(getFeedbackDotId(item.guiId));
         if (dot && dot !== el) {
           dot.className = "v2-feedback-dot pending";
           dot.title = "State: PENDING";
         }
       }
       syncAllMacroSwitchStates();
     });
   }
   ```
   - [`setSwitchElementValue()`](../src/renderer/renderer.js:506) invokes `el.setValue(targetVal, false)` (`fire=false`), so programmatic interlock updates **never** emit synthetic `change` events or trigger feedback loops!
3. **`#manual-lockout` & Post-Sequence DOM Resync:**
   - In [`onSequenceStarted`](../src/renderer/renderer.js:2462):
     - Set `document.getElementById("manual-lockout").style.display = "flex"`.
     - Close `#modal-interlock-rules` if open.
   - In [`onSequenceFinished`](../src/renderer/renderer.js:2628):
     - Set `document.getElementById("manual-lockout").style.display = "none"`.
     - Re-hydrate Manual Dashboard widgets from SQLite: `initDesiredStates().then(syncAllMacroSwitchStates)`.
   - On page init: query `window.api.getSequenceStatus()`; if `status.isRunning`, show `#manual-lockout` immediately.
4. **`onInterlockConfigUpdated` Listener:**
   - Syncs `isManualInterlockEnabled` / `isO2IInterlockEnabled` UI button states if Main Process changes config (e.g., auto-disabling `O -> I` on Debug Freeze failure).

---

## 8. File-by-File Implementation Checklist

| File | Action | Key Changes |
|---|---|---|
| `src/interlock-engine.js` | **Create** | `normalizeTag`, `resolveInterlockTag`, `validateInterlockRule`, `DEFAULT_INTERLOCK_RULES` (V2/V3 `O→I` + V2/V3 `I→I`), `InterlockEngine` class (`resetBaseline`, `reseedBaseline`, `clearDeviceBaseline`, `evaluateOutputEdges`, `evaluateInputChange`). |
| `src/db.js` | **Modify** | Add `interlock_rules` & `interlock_meta` tables; idempotent `seedDefaultInterlockRulesIfNeeded()`; export `getInterlockRules`, `saveInterlockRule`, `deleteInterlockRule`, `toggleInterlockRule`, `resetInterlockRulesToDefaults`, `importInterlockRules`. |
| `src/main.js` | **Modify** | Instantiate `InterlockEngine`, `interlockConfig`, `_interlockRulesCache`; add `applyInterlockWrites` (ADR 0001 3-way sync); integrate edge evaluation & 150 ms fast polling in `scheduleTick()`; wire baseline resets on sequence/session/disconnect/live transitions; add `rejectIfSequenceActive` guards on manual write IPCs; register all `interlock:*` IPC handlers. |
| `src/preload.js` | **Modify** | Expose `listInterlockRules`, `saveInterlockRule`, `deleteInterlockRule`, `toggleInterlockRule`, `resetInterlockRulesToDefaults`, `exportInterlockRules`, `importInterlockRules`, `getInterlockConfig`, `setInterlockConfig`, `triggerInputInterlock`, `onManualSetpointsUpdated`, `onInterlockConfigUpdated`. |
| `src/renderer/index.html` | **Modify** | Add `#btn-manual-o2i-interlock` and `#btn-interlock-rules` to `.v2-action-bar`; add `#modal-interlock-rules` markup and responsive CSS (matching `.modal-content--session`). |
| `src/renderer/renderer.js` | **Modify** | Migrate `.v2-do-switch` mirroring to `interlock:triggerInput`; wire `#btn-manual-o2i-interlock`, `#btn-interlock-rules`, full Rules Editor modal CRUD + Import/Export/Reset; wire `onManualSetpointsUpdated` + `onInterlockConfigUpdated`; wire `#manual-lockout` and post-sequence `initDesiredStates()` refresh in `onSequenceStarted` / `onSequenceFinished`. |
| `tests/interlock-engine.test.js` | **Create** | Comprehensive Jest unit + SQLite integration test suite. |
| `tests/e2e/interlock-engine.spec.js` | **Create** | Playwright Electron E2E suite against 8-board `ModbusSimulatorCluster`. |

---

## 9. Testing & Verification Strategy

### 9.1 Unit & SQLite Integration Tests (`tests/interlock-engine.test.js` — Jest)
Run via `npm test`:
1. **Tag Normalization & Validation:**
   - `O-5` → `O-05`, `i-0` → `I-00`, `I-105` → `I-105`, `do-4-6` → `I-54`, `di-1-23` → `O-00`.
   - Rejects out-of-range (`I-128`, `O-80`), wrong source prefix (`O_TO_I` with `I-01`, `I_TO_I` with `O-01`), non-`I` targets, self-targeting (`I-10 -> I-10`), empty targets.
   - Verifies `resolveInterlockTag("O-00")` → `di-1-23`, `resolveInterlockTag("O-05")` → `di-1-20` (confirming [`DI_POS_TO_ADDR`](../src/sequence-engine/signal-map.js:13) accuracy).
2. **Baseline & Edge Detection (`evaluateOutputEdges`):**
   - First observation of `O-05 = 1` records baseline and emits **zero writes** (no startup spike).
   - Transition `0 -> 1` fires `rising` and `both` rules; transition `1 -> 0` fires `falling` and `both` rules.
   - Bistable drum rules (`O-10`, `O-11`, `O-12`, `O-13` with `trigger_edge: 'rising'`) set target + clear opposing pin on `0 -> 1`, and emit **zero writes** on `1 -> 0`.
   - Inverted rule (`O-01 -> I-63` with `value: 0, onFallingValue: 1`) drives `0` on rise and `1` on fall.
   - `reseedBaseline(snapshot)` and `clearDeviceBaseline(devId)` suppress false edges after toggle-ON, V2↔V3 switch, or board reconnect.
   - `resetBaseline(500)` suppresses edges during the post-teardown holdoff window, then resumes normal edge detection afterward.
3. **Hardware Version Scoping & Transitive `O -> I -> I` Expansion:**
   - V2 `O-06` drives `I-56`; V3 `O-06` drives `I-17`.
   - V3 `O-00` rising drives `I-60 = 1`, `I-71 = 1`, AND (with `expandIToI: true`) transitively drives `I-108 = 1` (Card-7 `DJ_NO1` twin). With `expandIToI: false`, drives only `I-60` and `I-71`.
4. **`I_TO_I` Bidirectional, Chaining & Cycle Detection (`evaluateInputChange`):**
   - V2 `I-54 = 1` → `I-105 = 1`, and `I-105 = 0` → `I-54 = 0`.
   - Multi-hop chain `I-01 -> I-02 -> I-03` expands cleanly in one pass.
   - 2-cycle (`A <-> B`) and 3-cycle (`A -> B -> C -> A`) terminate deterministically without re-writing `A`.
   - Conflict resolution: direct `O -> I` (`depth 0`) overrides conflicting transitive `I -> I` (`depth 1`); within same depth, higher `rule.id` wins and emits a `conflicts` record.
5. **SQLite Persistence & Seeding (`src/db.js` on temp DB):**
   - `initDatabase()` seeds all 52 default rules idempotently; calling `initDatabase()` again does not duplicate rows.
   - Deleting all rules and re-initializing does NOT resurrect deleted rules (verified via `interlock_meta`).
   - `resetInterlockRulesToDefaults()` restores all 52 default rules cleanly.
   - `importInterlockRules()` validates fail-fast (atomic rollback on invalid item) and supports both `'replace'` and `'merge'`.

### 9.2 Playwright E2E Tests (`tests/e2e/interlock-engine.spec.js`)
Using [`ModbusSimulatorCluster`](../tests/mpcs-8board-simulator.js:1) (`_setMpcsOutput(outBit, val)` / `getCoil(board, addr)`):
1. **Default Startup State:** `#btn-manual-interlock` is ON (`.active`), `#btn-manual-o2i-interlock` is OFF (not `.active`).
2. **Baseline Protection:** Drive `O-05 = 1` in simulator while `O -> I` is OFF → enable `#btn-manual-o2i-interlock` → verify `I-66` (`do-5-2`) stays `0` (no false rising edge on already-HIGH output).
3. **V2 `O -> I` Rising & Falling Edges:** In V2 session with `O -> I` ON:
   - Pulse `O-05` `0 -> 1` → verify simulator coil for `I-66` turns `true`, `#do-5-2.value === 1`, within `< 1000 ms`.
   - Operator manually toggles `#do-5-2` OFF while `O-05` remains `1` → verify `I-66` stays `0` (edge-triggered, no level fight).
   - Drop `O-05` `1 -> 0` → verify `I-66` stays/becomes `0`.
   - Drive `O-00` `0 -> 1` → verify `I-35` (`DJ_FB`) and `I-71` (`CHBA`) both become `true` on simulator and UI.
4. **V3 Transitive `O -> I -> I` Expansion & Macro Sync:**
   - Switch session to V3 → drive `O-00` `0 -> 1` → verify `I-60` (`DJ_NO1`), `I-108` (Card-7 twin), and `I-71` (`CHBA`) all turn `true`.
   - Trigger an `O -> I` rule that completes or perturbs a macro pin (e.g. `O-10` or custom rule on `I-19`) → verify macro button `data-state` updates automatically via `syncAllMacroSwitchStates()`.
5. **Rules Editor Modal CRUD + Persistence + Import/Export + Reset:**
   - Open `#btn-interlock-rules`, filter `O → I` / `I → I`, create a custom rule (`O-22 -> I-44 = 1`), reload Electron window, verify rule persists and triggers live hardware coil `I-44`.
   - Toggle rule disabled → verify `O-22` no longer drives `I-44`.
   - Export JSON & Import JSON (`merge` / `replace`), then click `Reset Defaults` and verify factory rules return.
6. **Sequence Lockout & Hard Suspension:**
   - Start a sequence while `O -> I` is ON → verify `#manual-lockout` becomes visible (`display: flex`), manual IPC write `directWrite` returns `{ success: false, code: "SEQUENCE_ACTIVE" }`, and simulator output transitions during sequence do NOT fire manual `O -> I` rules.
   - Wait for sequence finish → verify `#manual-lockout` hides and Manual Dashboard `.v2-do-switch` controls resync to `0` (no post-teardown DOM drift).

### 9.3 Regression Verification Suite
Before marking implementation complete, run and verify **zero regressions** across:
- `npm test` (all Jest unit tests including new `tests/interlock-engine.test.js`, `tests/macro-switches.test.js`, `tests/db-recording.test.js`)
- `npx playwright test tests/e2e/sequence-engine.spec.js` (specifically `#btn-manual-interlock` V2/V3 mirroring tests at lines 553–665 and all TC-02..TC-09 runs)
- `npx playwright test tests/e2e/macro-switches.spec.js`
- `npx playwright test tests/e2e/ui-audit.spec.js` (all 6 viewports + modal z-index/clipping + zero console/page errors)
- `npx playwright test tests/e2e/interlock-engine.spec.js`
- `npm run ci` (`biome check .`)
