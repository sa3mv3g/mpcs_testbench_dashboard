/**
 * Generic Interlocking Engine (pure Node.js: no Electron, no SQLite).
 *
 * Implements plans/generic-interlocking-plan.md §4.1–4.4 (rule schema,
 * validation, default seeds) and §5 (tag normalization and edge/BFS evaluation).
 *
 * Address resolution is delegated to src/sequence-engine/signal-map.js
 * (read-only import; that module is never mutated here).
 */

const {
	resolveSignal,
	REDUNDANT_INPUT_PAIRS,
} = require("./sequence-engine/signal-map");

const RULE_TYPES = ["I_TO_I", "O_TO_I"];
const HARDWARE_VERSIONS = ["v2", "v3", "all"];
const TRIGGER_EDGES = ["rising", "falling", "both"];
const IMPORT_SCHEMA_VERSION = 1;
const I_MAX = 127;
const O_MAX = 79;
const NAME_MAX = 120;
const NOTES_MAX = 300;

// ---------------------------------------------------------------------------
// Tag normalization & signal resolution
// ---------------------------------------------------------------------------

/**
 * Normalizes a stimulus/response tag to canonical zero-padded form.
 * Accepts `I-5`, `i-05`, `O-0`, `I-105`, `do-4-6` (-> I-54) and `di-1-23` (-> O-00).
 * Throws on malformed or out-of-range input.
 *
 * @param {string} rawTag
 * @returns {string} e.g. "I-05", "O-00", "I-105"
 */
function normalizeTag(rawTag) {
	if (typeof rawTag !== "string" || rawTag.trim() === "") {
		throw new Error(`Invalid signal tag: ${JSON.stringify(rawTag)}`);
	}
	const trimmed = rawTag.trim();
	let prefix;
	let num;

	const direct = trimmed.toUpperCase().match(/^([IO])-(\d+)$/);
	if (direct) {
		prefix = direct[1];
		num = parseInt(direct[2], 10);
	} else if (/^(do|di)-\d+-\d+$/i.test(trimmed)) {
		const resolved = resolveSignal(trimmed);
		const m = resolved.tag.match(/^([IO])-(\d+)$/);
		if (!m) {
			throw new Error(`Signal ${JSON.stringify(rawTag)} has no valid tag`);
		}
		prefix = m[1];
		num = parseInt(m[2], 10);
	} else {
		throw new Error(`Unrecognised signal tag: ${JSON.stringify(rawTag)}`);
	}

	const max = prefix === "I" ? I_MAX : O_MAX;
	if (!Number.isInteger(num) || num < 0 || num > max) {
		throw new Error(
			`${prefix}-XX out of range (${prefix}-00..${prefix}-${String(max).padStart(2, "0")})`,
		);
	}
	return `${prefix}-${String(num).padStart(2, "0")}`;
}

/**
 * Resolves a canonical tag to its hardware target via resolveSignal().
 * @returns {{ tag, type, devId, address, guiId }}
 */
function resolveInterlockTag(tag) {
	return resolveSignal(normalizeTag(tag));
}

/** Internal: hardware coordinates for a canonical tag. */
function describeTag(tag) {
	const r = resolveSignal(tag);
	return { guiId: r.guiId, devId: r.devId, addr: r.address };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function toBit(v) {
	if (v === 1 || v === true || v === "1") return 1;
	if (v === 0 || v === false || v === "0") return 0;
	return null;
}

function toFlag(v, fallback) {
	if (v === undefined || v === null || v === "") {
		return { ok: true, value: fallback };
	}
	if (v === true || v === 1 || v === "1" || v === "true") {
		return { ok: true, value: true };
	}
	if (v === false || v === 0 || v === "0" || v === "false") {
		return { ok: true, value: false };
	}
	return { ok: false, value: fallback };
}

/** Plan §4.1 shorthand: derive onFallingValue when JSON omits it. */
function shorthandOnFalling(value, edge) {
	if (edge === "rising") return null;
	if (edge === "falling") return value;
	return value === 1 ? 0 : 1;
}

/**
 * Validates and normalizes a single rule (create/update/import payload).
 *
 * Target shape accepted: `{ tag, value, onFallingValue }` (canonical) or the
 * alias shape `{ tag, onRising, onFalling }`. Output is always canonical.
 *
 * @param {Object} raw
 * @returns {{ valid: boolean, errors: string[], fieldErrors: Object, normalized: Object|null }}
 */
function validateInterlockRule(raw) {
	const fieldErrors = {};
	const fail = (field, message) => {
		if (!fieldErrors[field]) fieldErrors[field] = message;
	};

	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return {
			valid: false,
			errors: ["Rule must be an object."],
			fieldErrors: { rule: "Rule must be an object." },
			normalized: null,
		};
	}

	const name = typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > NAME_MAX) {
		fail("name", `Name is required (1-${NAME_MAX} characters).`);
	}

	const ruleType =
		typeof raw.rule_type === "string" ? raw.rule_type.trim().toUpperCase() : "";
	if (!RULE_TYPES.includes(ruleType)) {
		fail("rule_type", "rule_type must be I_TO_I or O_TO_I.");
	}

	const hardwareVersion =
		raw.hardware_version === undefined ||
		raw.hardware_version === null ||
		raw.hardware_version === ""
			? "all"
			: String(raw.hardware_version).trim().toLowerCase();
	if (!HARDWARE_VERSIONS.includes(hardwareVersion)) {
		fail("hardware_version", "hardware_version must be v2, v3 or all.");
	}

	let sourceTag = null;
	try {
		sourceTag = normalizeTag(raw.source_tag);
	} catch (e) {
		fail("source_tag", e.message);
	}
	if (sourceTag && RULE_TYPES.includes(ruleType)) {
		const expected = ruleType === "I_TO_I" ? "I" : "O";
		if (sourceTag[0] !== expected) {
			fail(
				"source_tag",
				`${ruleType} rules require an ${expected}-XX source tag.`,
			);
		}
	}

	const edgeInput =
		raw.trigger_edge === undefined ||
		raw.trigger_edge === null ||
		raw.trigger_edge === ""
			? "both"
			: String(raw.trigger_edge).trim().toLowerCase();
	if (!TRIGGER_EDGES.includes(edgeInput)) {
		fail("trigger_edge", "trigger_edge must be rising, falling or both.");
	}
	const triggerEdge = TRIGGER_EDGES.includes(edgeInput) ? edgeInput : "both";

	const bidiFlag = toFlag(raw.bidirectional, false);
	if (!bidiFlag.ok) fail("bidirectional", "bidirectional must be a boolean.");
	// Plan §4.1: bidirectional is only meaningful for I_TO_I; coerced to 0 for O_TO_I.
	const bidirectional = ruleType === "I_TO_I" ? bidiFlag.value : false;

	const enabledFlag = toFlag(raw.enabled, true);
	if (!enabledFlag.ok) fail("enabled", "enabled must be a boolean.");

	let notes = "";
	if (raw.notes !== undefined && raw.notes !== null) {
		if (typeof raw.notes !== "string") {
			fail("notes", "notes must be a string.");
		} else {
			notes = raw.notes.trim();
			if (notes.length > NOTES_MAX) {
				fail("notes", `notes must be at most ${NOTES_MAX} characters.`);
			}
		}
	}

	const targets = [];
	if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
		fail("targets", "At least one target is required.");
	} else {
		const seen = new Set();
		raw.targets.forEach((t, i) => {
			const label = `targets[${i}]`;
			if (!t || typeof t !== "object" || Array.isArray(t)) {
				fail(label, "Target must be an object.");
				return;
			}
			let tag = null;
			try {
				tag = normalizeTag(t.tag);
			} catch (e) {
				fail(`${label}.tag`, e.message);
				return;
			}
			if (tag[0] !== "I") {
				fail(`${label}.tag`, "Targets must be I-XX input tags.");
				return;
			}
			if (sourceTag && tag === sourceTag) {
				fail(`${label}.tag`, "A rule cannot target its own source tag.");
				return;
			}
			if (seen.has(tag)) {
				fail(`${label}.tag`, `Duplicate target ${tag}.`);
				return;
			}
			seen.add(tag);

			const rawValue = t.value !== undefined ? t.value : t.onRising;
			const value = toBit(rawValue);
			if (value === null) {
				fail(`${label}.value`, "Target value must be 0 or 1.");
				return;
			}

			const rawFalling =
				t.onFallingValue !== undefined ? t.onFallingValue : t.onFalling;
			let onFallingValue;
			if (rawFalling === undefined) {
				onFallingValue = shorthandOnFalling(value, triggerEdge);
			} else if (rawFalling === null) {
				onFallingValue = null;
			} else {
				onFallingValue = toBit(rawFalling);
				if (onFallingValue === null) {
					fail(
						`${label}.onFallingValue`,
						"onFallingValue must be 0, 1 or null.",
					);
					return;
				}
			}
			targets.push({ tag, value, onFallingValue });
		});
	}

	const valid = Object.keys(fieldErrors).length === 0;
	return {
		valid,
		errors: Object.values(fieldErrors),
		fieldErrors,
		normalized: valid
			? {
					name,
					rule_type: ruleType,
					hardware_version: hardwareVersion,
					source_tag: sourceTag,
					trigger_edge: triggerEdge,
					bidirectional,
					targets,
					enabled: enabledFlag.value,
					is_default: toFlag(raw.is_default, false).value,
					notes,
				}
			: null,
	};
}

/**
 * Validates a JSON import payload `{ schemaVersion, rules: [] }` (a bare array
 * of rules or a JSON string is also accepted). Fail-fast: every rule is checked
 * before any DB mutation.
 *
 * @returns {{ valid: boolean, errors: Array<{index, field?, fieldErrors?, message}>, rules: Object[] }}
 */
function validateImportPayload(payload) {
	const errors = [];
	let src = payload;

	if (typeof src === "string") {
		try {
			src = JSON.parse(src);
		} catch (_e) {
			return {
				valid: false,
				errors: [
					{
						index: null,
						field: "payload",
						message: "Import payload is not valid JSON.",
					},
				],
				rules: [],
			};
		}
	}

	let rulesInput = null;
	if (Array.isArray(src)) {
		rulesInput = src;
	} else if (src && typeof src === "object") {
		if (src.schemaVersion !== IMPORT_SCHEMA_VERSION) {
			errors.push({
				index: null,
				field: "schemaVersion",
				message: `Unsupported schemaVersion ${JSON.stringify(src.schemaVersion)} (expected ${IMPORT_SCHEMA_VERSION}).`,
			});
		}
		if (!Array.isArray(src.rules)) {
			errors.push({
				index: null,
				field: "rules",
				message: "rules must be an array.",
			});
		} else {
			rulesInput = src.rules;
		}
	} else {
		errors.push({
			index: null,
			field: "payload",
			message: "Import payload must be an object or an array.",
		});
	}

	const rules = [];
	if (rulesInput) {
		if (rulesInput.length === 0) {
			errors.push({
				index: null,
				field: "rules",
				message: "rules must contain at least one rule.",
			});
		}
		rulesInput.forEach((raw, index) => {
			const result = validateInterlockRule(raw);
			if (!result.valid) {
				errors.push({
					index,
					fieldErrors: result.fieldErrors,
					message: result.errors.join(" "),
				});
			} else {
				rules.push(result.normalized);
			}
		});
	}

	return { valid: errors.length === 0, errors, rules };
}

/** Identity key used for import/merge de-duplication (plan §4.3). */
function interlockRuleIdentityKey(rule) {
	return [
		rule.rule_type,
		rule.hardware_version,
		rule.source_tag,
		rule.trigger_edge,
		JSON.stringify(rule.targets),
	].join("|");
}

// ---------------------------------------------------------------------------
// Default seed rules (plan §4.2)
// ---------------------------------------------------------------------------

const mirror = (tag) => ({ tag, value: 1, onFallingValue: 0 });
const inverted = (tag) => ({ tag, value: 0, onFallingValue: 1 });
const latch = (tag, value) => ({ tag, value, onFallingValue: null });

/** Plan §4.2 A: 20 O_TO_I rules (V2 and V3 hardware variants). */
const O_TO_I_DEFAULT_SPECS = [
	{
		name: "DJ Close Coil 1 -> DJ_FB & CHBA (V2)",
		hardware_version: "v2",
		source_tag: "O-00",
		trigger_edge: "both",
		targets: [mirror("I-35"), mirror("I-71")],
		enabled: true,
		notes: "O-00 (DJ) -> I-35 (DJ_FB) & I-71 (CHBA)",
	},
	{
		name: "DJ Close Coil 2 -> DJ_FB & CHBA (V2)",
		hardware_version: "v2",
		source_tag: "O-04",
		trigger_edge: "both",
		targets: [mirror("I-35"), mirror("I-71")],
		enabled: true,
		notes: "O-04 (DJ redundant) -> I-35 (DJ_FB) & I-71 (CHBA)",
	},
	{
		name: "DJ Close Coil 1 -> DJ_NO1 & CHBA (V3)",
		hardware_version: "v3",
		source_tag: "O-00",
		trigger_edge: "both",
		targets: [mirror("I-60"), mirror("I-71")],
		enabled: true,
		notes: "O-00 (DJ) -> I-60 (DJ_NO1) & I-71 (CHBA)",
	},
	{
		name: "DJ Close Coil 2 -> DJ_NO1 & CHBA (V3)",
		hardware_version: "v3",
		source_tag: "O-04",
		trigger_edge: "both",
		targets: [mirror("I-60"), mirror("I-71")],
		enabled: true,
		notes: "O-04 (DJ redundant) -> I-60 (DJ_NO1) & I-71 (CHBA)",
	},
	{
		name: "Compressor C101/C103 Feedback",
		hardware_version: "all",
		source_tag: "O-08",
		trigger_edge: "both",
		targets: [mirror("I-18")],
		enabled: true,
		notes: "O-08 (C101/C103) -> I-18 (C101_3FB)",
	},
	{
		name: "Oil Cooler Blower C107 Feedback",
		hardware_version: "all",
		source_tag: "O-05",
		trigger_edge: "both",
		targets: [mirror("I-66")],
		enabled: true,
		notes: "O-05 (C107) -> I-66 (C107_FB)",
	},
	{
		name: "TM Blower 2 C106 Feedback (V2)",
		hardware_version: "v2",
		source_tag: "O-06",
		trigger_edge: "both",
		targets: [mirror("I-56")],
		enabled: true,
		notes: "O-06 (C106) -> I-56 (C106_FB)",
	},
	{
		name: "TM Blower 2 C106 Feedback (V3)",
		hardware_version: "v3",
		source_tag: "O-06",
		trigger_edge: "both",
		targets: [mirror("I-17")],
		enabled: true,
		notes: "V3 O-06 (C106) -> I-17 (C106_FB)",
	},
	{
		name: "TM Blower 1 C105 Feedback",
		hardware_version: "all",
		source_tag: "O-07",
		trigger_edge: "both",
		targets: [mirror("I-23")],
		enabled: true,
		notes: "O-07 (C105) -> I-23 (C105_FB)",
	},
	{
		name: "Reverser Forward J_FOR -> J1_J2_FOR",
		hardware_version: "all",
		source_tag: "O-10",
		trigger_edge: "rising",
		targets: [latch("I-28", 1), latch("I-36", 0)],
		enabled: true,
		notes: "O-10 (J1,J2 FOR) latches I-28=1 and clears I-36=0",
	},
	{
		name: "Reverser Reverse J_REV -> J1_J2_REV",
		hardware_version: "all",
		source_tag: "O-11",
		trigger_edge: "rising",
		targets: [latch("I-36", 1), latch("I-28", 0)],
		enabled: true,
		notes: "O-11 (J1,J2 REV) latches I-36=1 and clears I-28=0",
	},
	{
		name: "CTF Traction Drum Position",
		hardware_version: "all",
		source_tag: "O-12",
		trigger_edge: "rising",
		targets: [latch("I-31", 1), latch("I-33", 0)],
		enabled: true,
		notes: "O-12 (CTF RUN) latches I-31=1 and clears I-33=0",
	},
	{
		name: "Line Contactors L1-L3 Feedback (V2)",
		hardware_version: "v2",
		source_tag: "O-26",
		trigger_edge: "both",
		targets: [mirror("I-61")],
		enabled: true,
		notes: "O-26 (L1-3) -> I-61 (L1 TO L6_FB)",
	},
	{
		name: "Line Contactors L4-L6 Feedback (V2)",
		hardware_version: "v2",
		source_tag: "O-27",
		trigger_edge: "both",
		targets: [mirror("I-61")],
		enabled: true,
		notes: "O-27 (L4-6) -> I-61 (L1 TO L6_FB)",
	},
	{
		name: "Line Contactors L1-L3 Feedback (V3)",
		hardware_version: "v3",
		source_tag: "O-26",
		trigger_edge: "both",
		targets: [mirror("I-25")],
		enabled: true,
		notes: "V3 O-26 (L1-3) -> I-25 (L1_FB)",
	},
	{
		name: "Line Contactors L4-L6 Feedback (V3)",
		hardware_version: "v3",
		source_tag: "O-27",
		trigger_edge: "both",
		targets: [mirror("I-25")],
		enabled: true,
		notes: "V3 O-27 (L4-6) -> I-25 (L1_FB)",
	},
	{
		name: "CTF Dynamic Brake Drum Position",
		hardware_version: "all",
		source_tag: "O-13",
		trigger_edge: "rising",
		targets: [latch("I-33", 1), latch("I-31", 0)],
		enabled: true,
		notes: "O-13 (CTF BRK) latches I-33=1 and clears I-31=0",
	},
	{
		name: "DBR Contactor C145 Feedback",
		hardware_version: "all",
		source_tag: "O-15",
		trigger_edge: "both",
		targets: [mirror("I-68")],
		enabled: true,
		notes: "O-15 (C145) -> I-68 (C 145 N/O)",
	},
	{
		name: "[Optional] ARNO C118 N/C Inverted",
		hardware_version: "all",
		source_tag: "O-01",
		trigger_edge: "both",
		targets: [inverted("I-63")],
		enabled: false,
		notes:
			"Disabled by default. Opens I-63 while O-01 (C118 BLSI) is energized",
	},
	{
		name: "[Optional] GR-0 Drop on Notch-Up",
		hardware_version: "all",
		source_tag: "O-14",
		trigger_edge: "rising",
		targets: [latch("I-19", 0)],
		enabled: false,
		notes: "Disabled by default. Drops I-19 (GR-0) when O-14 (VE UP) energizes",
	},
];

/** Plan §4.2 B: 16 V2 + 16 V3 Card-7 I_TO_I bidirectional pairs (read-only source). */
function buildCard7InterlockSpecs() {
	const specs = [];
	for (const version of ["v2", "v3"]) {
		const pairs = REDUNDANT_INPUT_PAIRS[version];
		for (const [primary, twins] of Object.entries(pairs)) {
			for (const twin of twins) {
				specs.push({
					name: `Redundant Input Pair: ${primary} <-> ${twin} (${version.toUpperCase()})`,
					rule_type: "I_TO_I",
					hardware_version: version,
					source_tag: primary,
					trigger_edge: "both",
					bidirectional: true,
					targets: [mirror(twin)],
					enabled: true,
					notes: `Bidirectional redundant input pair (${version.toUpperCase()})`,
				});
			}
		}
	}
	return specs;
}

/**
 * Builds all 52 factory rules (20 O_TO_I + 32 I_TO_I), validated and normalized.
 * Every rule is marked is_default: true.
 */
function buildDefaultInterlockRules() {
	const specs = [
		...O_TO_I_DEFAULT_SPECS.map((s) => ({
			...s,
			rule_type: "O_TO_I",
			bidirectional: false,
			is_default: true,
		})),
		...buildCard7InterlockSpecs().map((s) => ({ ...s, is_default: true })),
	];
	return specs.map((spec, index) => {
		const result = validateInterlockRule(spec);
		if (!result.valid) {
			throw new Error(
				`Invalid default interlock rule #${index + 1} (${spec.name}): ${result.errors.join("; ")}`,
			);
		}
		return result.normalized;
	});
}

const DEFAULT_INTERLOCK_RULES = buildDefaultInterlockRules();

// ---------------------------------------------------------------------------
// Evaluation primitives
// ---------------------------------------------------------------------------

/** Snapshot value -> binary. Accepts raw 0|1|bool or { processValue }. */
function snapshotBit(raw) {
	const v = raw && typeof raw === "object" ? raw.processValue : raw;
	return v ? 1 : 0;
}

/** Input-change value -> binary (strict: only 1/true/'1' are HIGH). */
function inputBit(v) {
	return v === true || v === 1 || v === "1" ? 1 : 0;
}

function isDiGuiId(key) {
	return typeof key === "string" && /^di-\d+-\d+$/i.test(key);
}

function edgeOfValue(value) {
	return value === 1 ? "rising" : "falling";
}

function triggerAllows(rule, edge) {
	return rule.trigger_edge === "both" || rule.trigger_edge === edge;
}

/**
 * Forward action: value a target should take for a source edge (plan §4.1).
 * Returns null when the edge is a no-op for this target.
 */
function actionForEdge(rule, target, edge) {
	if (edge === "rising") {
		if (rule.trigger_edge === "falling") return null;
		return target.value;
	}
	if (rule.trigger_edge === "rising") return null;
	if (rule.trigger_edge === "falling") {
		return target.onFallingValue !== null
			? target.onFallingValue
			: target.value;
	}
	return target.onFallingValue;
}

/**
 * Reverse action for bidirectional I_TO_I: given a toggled target value, the
 * value the rule's source should take. Returns null when ambiguous/skipped.
 */
function reverseActionFor(target, itemValue) {
	if (target.onFallingValue === null) {
		// Rising-only latch: partner is driven to 1 only when the target matches its trigger value.
		return itemValue === target.value ? 1 : null;
	}
	if (target.value === 1 && target.onFallingValue === 0) return itemValue;
	if (target.value === 0 && target.onFallingValue === 1)
		return itemValue ? 0 : 1;
	return null;
}

/**
 * Filters to enabled + hardware-matching rules and sorts by rule.id ASC.
 * Rules without an id (factory defaults before persistence) fall back to array index.
 */
function prepareRules(activeRules, hardwareVersion) {
	if (!Array.isArray(activeRules)) return [];
	const matched = [];
	activeRules.forEach((rule, index) => {
		if (!rule?.enabled) return;
		if (
			rule.hardware_version !== "all" &&
			rule.hardware_version !== hardwareVersion
		) {
			return;
		}
		const id = Number(rule.id);
		const rank =
			rule.id !== undefined && rule.id !== null && Number.isFinite(id)
				? id
				: index;
		matched.push({
			...rule,
			targets: Array.isArray(rule.targets) ? rule.targets : [],
			_rank: rank,
		});
	});
	return matched.sort((a, b) => a._rank - b._rank);
}

/**
 * Deterministic write planner. Lower depth wins; on equal depth the higher
 * rule rank wins. Every decided conflict is recorded.
 */
function createPlanner() {
	const plan = new Map();
	const conflicts = [];
	return {
		plan,
		conflicts,
		/**
		 * @returns {{ propagate: boolean, replaced: boolean }}
		 */
		add(tag, value, ruleRank, depth) {
			const existing = plan.get(tag);
			if (!existing) {
				plan.set(tag, { tag, value, depth, triggeredByRuleIds: [ruleRank] });
				return { propagate: true, replaced: false };
			}
			if (existing.value === value) {
				if (!existing.triggeredByRuleIds.includes(ruleRank)) {
					existing.triggeredByRuleIds = [
						...existing.triggeredByRuleIds,
						ruleRank,
					].sort((a, b) => a - b);
				}
				if (depth < existing.depth) {
					existing.depth = depth;
					return { propagate: true, replaced: true };
				}
				return { propagate: false, replaced: false };
			}
			const existingRank = Math.max(...existing.triggeredByRuleIds);
			const candidateWins =
				depth < existing.depth ||
				(depth === existing.depth && ruleRank > existingRank);
			if (candidateWins) {
				conflicts.push({
					tag,
					guiId: describeTag(tag).guiId,
					keptValue: value,
					droppedValue: existing.value,
					winningRuleIds: [ruleRank],
					droppedRuleIds: [...existing.triggeredByRuleIds],
				});
				plan.set(tag, { tag, value, depth, triggeredByRuleIds: [ruleRank] });
				return { propagate: true, replaced: true };
			}
			conflicts.push({
				tag,
				guiId: describeTag(tag).guiId,
				keptValue: existing.value,
				droppedValue: value,
				winningRuleIds: [...existing.triggeredByRuleIds],
				droppedRuleIds: [ruleRank],
			});
			return { propagate: false, replaced: false };
		},
	};
}

function buildWrites(planner) {
	return [...planner.plan.values()]
		.map((entry) => {
			const d = describeTag(entry.tag);
			return {
				tag: entry.tag,
				guiId: d.guiId,
				devId: d.devId,
				addr: d.addr,
				value: entry.value,
				triggeredByRuleIds: [...entry.triggeredByRuleIds],
				depth: entry.depth,
			};
		})
		.sort((a, b) => a.devId - b.devId || a.addr - b.addr);
}

/**
 * BFS transitive I_TO_I expansion with a visited set.
 * Queue items: { tag, value, depth, source? }. The `source` item (input-change
 * trigger) is never stale-checked; planned items are skipped if superseded.
 * Candidates targeting an `excluded` tag are dropped (no self-loops).
 */
function propagateInterlock({ queue, visited, planner, iRules, excluded }) {
	const offer = (tag, value, depth, ruleRank) => {
		if (excluded.has(tag)) return;
		const res = planner.add(tag, value, ruleRank, depth);
		if (!res.propagate) return;
		if (visited.has(tag) && !res.replaced) return;
		visited.add(tag);
		queue.push({ tag, value, depth });
	};

	let head = 0;
	while (head < queue.length) {
		const item = queue[head++];
		if (!item.source) {
			const current = planner.plan.get(item.tag);
			if (
				!current ||
				current.value !== item.value ||
				current.depth !== item.depth
			) {
				continue;
			}
		}
		const edge = edgeOfValue(item.value);

		for (const rule of iRules) {
			// Forward: rule source toggled -> drive its targets.
			if (rule.source_tag === item.tag) {
				for (const target of rule.targets) {
					const v = actionForEdge(rule, target, edge);
					if (v !== null) offer(target.tag, v, item.depth + 1, rule._rank);
				}
			}
			// Reverse: bidirectional rule, one of its targets toggled -> drive source back.
			if (rule.bidirectional && triggerAllows(rule, edge)) {
				for (const target of rule.targets) {
					if (target.tag !== item.tag) continue;
					const v = reverseActionFor(target, item.value);
					if (v !== null) offer(rule.source_tag, v, item.depth + 1, rule._rank);
				}
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Stateful engine
// ---------------------------------------------------------------------------

class InterlockEngine {
	constructor() {
		// Map<guiId ("di-{dev}-{addr}"), 0 | 1>
		this.lastObservedOutputs = new Map();
		// Suppression deadline (ms epoch); 0 = inactive.
		this.suppressUntilMs = 0;
	}

	/** Clears the baseline; optional settle holdoff of `suppressMs` after now. */
	resetBaseline(suppressMs = 0) {
		this.lastObservedOutputs.clear();
		const ms = Number(suppressMs);
		this.suppressUntilMs = Number.isFinite(ms) && ms > 0 ? Date.now() + ms : 0;
	}

	/** Replaces the baseline from a snapshot (`{ [guiId]: 0|1|{processValue} }`). */
	reseedBaseline(indicatorSnapshot) {
		this.lastObservedOutputs.clear();
		if (!indicatorSnapshot || typeof indicatorSnapshot !== "object") return;
		for (const [key, raw] of Object.entries(indicatorSnapshot)) {
			if (!isDiGuiId(key)) continue;
			this.lastObservedOutputs.set(key.toLowerCase(), snapshotBit(raw));
		}
	}

	/** Drops baseline entries for one board (`di-{devId}-*`). */
	clearDeviceBaseline(devId) {
		const prefix = `di-${Number(devId)}-`;
		for (const key of [...this.lastObservedOutputs.keys()]) {
			if (key.startsWith(prefix)) this.lastObservedOutputs.delete(key);
		}
	}

	/** @returns {boolean} true while the post-teardown holdoff is active. */
	isSuppressed(now = Date.now()) {
		return now < this.suppressUntilMs;
	}

	/**
	 * Detects rising/falling edges on `di-*` outputs and evaluates O_TO_I rules,
	 * then (unless options.expandIToI === false) expands I_TO_I transitively.
	 *
	 * @param {Object} currentSnapshot - { [guiId]: 0|1|{ processValue } }
	 * @param {Array} activeRules - rules from DB (filtered internally)
	 * @param {'v2'|'v3'} hardwareVersion
	 * @param {{ expandIToI?: boolean, nowMs?: number }} [options]
	 * @returns {{ writes: Object[], edges: Object[], conflicts: Object[] }}
	 */
	evaluateOutputEdges(
		currentSnapshot,
		activeRules,
		hardwareVersion,
		options = {},
	) {
		const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
		const suppressed = this.isSuppressed(nowMs);
		const edges = [];

		if (currentSnapshot && typeof currentSnapshot === "object") {
			for (const [rawKey, raw] of Object.entries(currentSnapshot)) {
				if (!isDiGuiId(rawKey)) continue;
				const guiId = rawKey.toLowerCase();
				const next = snapshotBit(raw);

				// First-observation baseline protection: never fire on an unseen key.
				if (!this.lastObservedOutputs.has(guiId)) {
					this.lastObservedOutputs.set(guiId, next);
					continue;
				}
				const prev = this.lastObservedOutputs.get(guiId);
				if (suppressed) {
					this.lastObservedOutputs.set(guiId, next);
					continue;
				}
				if (prev === next) continue;

				this.lastObservedOutputs.set(guiId, next);
				edges.push({
					tag: resolveSignal(guiId).tag,
					guiId,
					prev,
					next,
					edge: next === 1 ? "rising" : "falling",
				});
			}
		}

		const rules = prepareRules(activeRules, hardwareVersion);
		const oRules = rules.filter((r) => r.rule_type === "O_TO_I");
		const planner = createPlanner();

		// Depth 0: direct O -> I writes.
		for (const edge of edges) {
			for (const rule of oRules) {
				if (rule.source_tag !== edge.tag) continue;
				for (const target of rule.targets) {
					const v = actionForEdge(rule, target, edge.edge);
					if (v !== null) planner.add(target.tag, v, rule._rank, 0);
				}
			}
		}

		// Depth >= 1: transitive I -> I expansion seeded by depth-0 writes.
		if (options.expandIToI !== false) {
			const iRules = rules.filter((r) => r.rule_type === "I_TO_I");
			const seeds = [...planner.plan.values()].sort((a, b) =>
				a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0,
			);
			propagateInterlock({
				queue: seeds.map((s) => ({
					tag: s.tag,
					value: s.value,
					depth: s.depth,
				})),
				visited: new Set(seeds.map((s) => s.tag)),
				planner,
				iRules,
				excluded: new Set(),
			});
		}

		return {
			writes: buildWrites(planner),
			edges,
			conflicts: planner.conflicts,
		};
	}

	/**
	 * Evaluates I_TO_I rules for a single input change (manual switch toggle).
	 * Honors bidirectional rules, expands transitively, and never re-emits the source.
	 *
	 * @param {string} sourceTagOrGuiId - e.g. "I-54" or "do-4-6"
	 * @param {0|1|boolean} newValue
	 * @param {Array} activeRules
	 * @param {'v2'|'v3'} hardwareVersion
	 * @param {Object} [_options] - reserved
	 * @returns {{ writes: Object[], conflicts: Object[] }}
	 */
	evaluateInputChange(
		sourceTagOrGuiId,
		newValue,
		activeRules,
		hardwareVersion,
		_options = {},
	) {
		const sourceTag = normalizeTag(sourceTagOrGuiId);
		if (sourceTag[0] !== "I") {
			throw new Error(
				`evaluateInputChange requires an I-XX source, got ${sourceTag}`,
			);
		}
		const value = inputBit(newValue);
		const iRules = prepareRules(activeRules, hardwareVersion).filter(
			(r) => r.rule_type === "I_TO_I",
		);
		const planner = createPlanner();

		propagateInterlock({
			queue: [{ tag: sourceTag, value, depth: 0, source: true }],
			visited: new Set([sourceTag]),
			planner,
			iRules,
			excluded: new Set([sourceTag]),
		});

		return { writes: buildWrites(planner), conflicts: planner.conflicts };
	}
}

module.exports = {
	RULE_TYPES,
	HARDWARE_VERSIONS,
	TRIGGER_EDGES,
	IMPORT_SCHEMA_VERSION,
	normalizeTag,
	resolveInterlockTag,
	validateInterlockRule,
	validateImportPayload,
	interlockRuleIdentityKey,
	buildDefaultInterlockRules,
	DEFAULT_INTERLOCK_RULES,
	InterlockEngine,
};
