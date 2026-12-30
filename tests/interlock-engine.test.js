const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const engine = require("../src/interlock-engine");
const db = require("../src/db");

const {
	normalizeTag,
	resolveInterlockTag,
	validateInterlockRule,
	validateImportPayload,
	DEFAULT_INTERLOCK_RULES,
	InterlockEngine,
} = engine;

/** Default rules with deterministic ids (1-based, factory order). */
function withIds(rules) {
	return rules.map((r, i) => ({ ...r, id: i + 1 }));
}

function enableRule(rules, pred) {
	return rules.map((r) => (pred(r) ? { ...r, enabled: true } : r));
}

const guiOf = (tag) => resolveInterlockTag(tag).guiId;

/** Builds a di-* snapshot keyed by guiId from `{ tag: value }`. */
function diSnapshot(map) {
	const out = {};
	for (const [tag, v] of Object.entries(map)) out[guiOf(tag)] = v;
	return out;
}

const DEFAULT_RULES = withIds(DEFAULT_INTERLOCK_RULES);

// ---------------------------------------------------------------------------
// 1. Tag normalization
// ---------------------------------------------------------------------------
describe("normalizeTag", () => {
	test.each([
		["O-5", "O-05"],
		["O-0", "O-00"],
		["I-5", "I-05"],
		["i-0", "I-00"],
		["I-105", "I-105"],
		["  o-79 ", "O-79"],
		["do-4-6", "I-54"],
		["di-1-23", "O-00"],
	])("normalizes %s -> %s", (raw, expected) => {
		expect(normalizeTag(raw)).toBe(expected);
	});

	test.each([
		"I-128",
		"O-80",
		"O-100",
		"X-1",
		"",
		"   ",
		"I-",
		null,
		42,
	])("rejects invalid tag %p", (raw) => {
		expect(() => normalizeTag(raw)).toThrow();
	});
});

describe("resolveInterlockTag", () => {
	test("O-00 resolves to di-1-23 (DI_POS_TO_ADDR accuracy)", () => {
		expect(resolveInterlockTag("O-00").guiId).toBe("di-1-23");
	});

	test("O-05 resolves to di-1-20", () => {
		expect(resolveInterlockTag("O-05").guiId).toBe("di-1-20");
	});

	test("I-54 resolves to do-4-6", () => {
		expect(resolveInterlockTag("I-54").guiId).toBe("do-4-6");
	});
});

// ---------------------------------------------------------------------------
// 2. Rule & import validation
// ---------------------------------------------------------------------------
describe("validateInterlockRule", () => {
	const base = () => ({
		name: "Test rule",
		rule_type: "O_TO_I",
		hardware_version: "all",
		source_tag: "O-05",
		trigger_edge: "both",
		targets: [{ tag: "I-66", value: 1 }],
	});

	test("accepts a valid O->I rule and normalizes shorthand target", () => {
		const res = validateInterlockRule(base());
		expect(res.valid).toBe(true);
		expect(res.normalized.source_tag).toBe("O-05");
		expect(res.normalized.targets).toEqual([
			{ tag: "I-66", value: 1, onFallingValue: 0 },
		]);
	});

	test("accepts onRising/onFalling alias shape", () => {
		const r = base();
		r.targets = [{ tag: "I-63", onRising: 0, onFalling: 1 }];
		const res = validateInterlockRule(r);
		expect(res.valid).toBe(true);
		expect(res.normalized.targets).toEqual([
			{ tag: "I-63", value: 0, onFallingValue: 1 },
		]);
	});

	test("rejects rising-only shorthand as onFallingValue null", () => {
		const r = base();
		r.trigger_edge = "rising";
		r.targets = [{ tag: "I-28", value: 1 }];
		expect(
			validateInterlockRule(r).normalized.targets[0].onFallingValue,
		).toBeNull();
	});

	test("rejects unknown rule_type", () => {
		const r = { ...base(), rule_type: "FOO" };
		const res = validateInterlockRule(r);
		expect(res.valid).toBe(false);
		expect(res.fieldErrors.rule_type).toBeDefined();
	});

	test("rejects O_TO_I with I-XX source", () => {
		const r = { ...base(), source_tag: "I-01" };
		expect(validateInterlockRule(r).fieldErrors.source_tag).toBeDefined();
	});

	test("rejects I_TO_I with O-XX source", () => {
		const r = { ...base(), rule_type: "I_TO_I", source_tag: "O-01" };
		expect(validateInterlockRule(r).fieldErrors.source_tag).toBeDefined();
	});

	test("rejects out-of-range source tags", () => {
		expect(validateInterlockRule({ ...base(), source_tag: "O-80" }).valid).toBe(
			false,
		);
	});

	test("rejects empty targets", () => {
		const r = { ...base(), targets: [] };
		expect(validateInterlockRule(r).fieldErrors.targets).toBeDefined();
	});

	test("rejects non-I targets", () => {
		const r = { ...base(), targets: [{ tag: "O-10", value: 1 }] };
		expect(validateInterlockRule(r).valid).toBe(false);
	});

	test("rejects self-targeting", () => {
		const r = {
			...base(),
			rule_type: "I_TO_I",
			source_tag: "I-10",
			targets: [{ tag: "I-10", value: 1 }],
		};
		expect(validateInterlockRule(r).valid).toBe(false);
	});

	test("rejects non-binary target values", () => {
		const r = { ...base(), targets: [{ tag: "I-66", value: 2 }] };
		expect(validateInterlockRule(r).valid).toBe(false);
	});

	test("rejects duplicate targets", () => {
		const r = {
			...base(),
			targets: [
				{ tag: "I-66", value: 1 },
				{ tag: "I-66", value: 0 },
			],
		};
		expect(validateInterlockRule(r).valid).toBe(false);
	});

	test("rejects non-object input", () => {
		expect(validateInterlockRule(null).valid).toBe(false);
		expect(validateInterlockRule([]).valid).toBe(false);
	});

	test("coerces bidirectional to false for O_TO_I", () => {
		const r = { ...base(), bidirectional: true };
		expect(validateInterlockRule(r).normalized.bidirectional).toBe(false);
	});
});

describe("validateImportPayload", () => {
	const good = {
		name: "Imported",
		rule_type: "O_TO_I",
		source_tag: "O-05",
		targets: [{ tag: "I-66", value: 1 }],
	};

	test("accepts schemaVersion 1 payload", () => {
		const res = validateImportPayload({ schemaVersion: 1, rules: [good] });
		expect(res.valid).toBe(true);
		expect(res.rules).toHaveLength(1);
	});

	test("accepts a JSON string and a bare array", () => {
		expect(
			validateImportPayload(JSON.stringify({ schemaVersion: 1, rules: [good] }))
				.valid,
		).toBe(true);
		expect(validateImportPayload([good]).valid).toBe(true);
	});

	test("rejects unsupported schemaVersion", () => {
		const res = validateImportPayload({ schemaVersion: 2, rules: [good] });
		expect(res.valid).toBe(false);
		expect(res.errors[0].field).toBe("schemaVersion");
	});

	test("rejects non-array rules", () => {
		const res = validateImportPayload({ schemaVersion: 1, rules: "nope" });
		expect(res.valid).toBe(false);
	});

	test("rejects empty rules array", () => {
		expect(validateImportPayload({ schemaVersion: 1, rules: [] }).valid).toBe(
			false,
		);
	});

	test("reports indexed errors and rejects the whole payload on one bad rule", () => {
		const res = validateImportPayload({
			schemaVersion: 1,
			rules: [good, { ...good, source_tag: "I-01" }],
		});
		expect(res.valid).toBe(false);
		expect(res.errors.some((e) => e.index === 1)).toBe(true);
	});

	test("rejects unparseable JSON string", () => {
		expect(validateImportPayload("{not json").valid).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// 3. Default rule catalogue
// ---------------------------------------------------------------------------
describe("DEFAULT_INTERLOCK_RULES catalogue", () => {
	test("contains 52 rules: 20 O_TO_I + 32 I_TO_I", () => {
		expect(DEFAULT_INTERLOCK_RULES).toHaveLength(52);
		expect(
			DEFAULT_INTERLOCK_RULES.filter((r) => r.rule_type === "O_TO_I"),
		).toHaveLength(20);
		expect(
			DEFAULT_INTERLOCK_RULES.filter((r) => r.rule_type === "I_TO_I"),
		).toHaveLength(32);
	});

	test("every default is is_default and bidirectional I_TO_I pairs", () => {
		for (const r of DEFAULT_INTERLOCK_RULES) {
			expect(r.is_default).toBe(true);
			if (r.rule_type === "I_TO_I") expect(r.bidirectional).toBe(true);
		}
	});

	test("optional O-01 and O-14 rules are disabled by default", () => {
		const o01 = DEFAULT_INTERLOCK_RULES.find((r) => r.source_tag === "O-01");
		const o14 = DEFAULT_INTERLOCK_RULES.find((r) => r.source_tag === "O-14");
		expect(o01.enabled).toBe(false);
		expect(o14.enabled).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// 4. SQLite persistence (isolated temp DB)
// ---------------------------------------------------------------------------
describe("SQLite interlock persistence", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interlock-db-"));
	const dbFile = path.join(tmpDir, "interlock-test.sqlite");

	const reopen = async () => {
		db.closeDatabase();
		await db.initDatabase(dbFile);
	};

	beforeAll(async () => {
		await db.initDatabase(dbFile);
	});

	afterAll(() => {
		db.closeDatabase();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test("startup seeding inserts 52 defaults (20 O_TO_I + 32 I_TO_I)", async () => {
		const rules = await db.listInterlockRules();
		expect(rules).toHaveLength(52);
		expect(rules.filter((r) => r.rule_type === "O_TO_I")).toHaveLength(20);
		expect(rules.filter((r) => r.rule_type === "I_TO_I")).toHaveLength(32);
	});

	test("seeding is idempotent across re-initialisation", async () => {
		await reopen();
		expect(await db.listInterlockRules()).toHaveLength(52);
	});

	test("deleted rules stay deleted across re-init (seeded_v1 sentinel)", async () => {
		const rules = await db.listInterlockRules();
		for (const r of rules) await db.deleteInterlockRule(r.id);
		expect(await db.listInterlockRules()).toHaveLength(0);
		await reopen();
		expect(await db.listInterlockRules()).toHaveLength(0);
		// Restore factory set for later tests.
		await db.resetInterlockRulesToDefaults();
	});

	test("saveInterlockRule inserts, then updates by id", async () => {
		const created = await db.saveInterlockRule({
			name: "Custom O-02",
			rule_type: "O_TO_I",
			hardware_version: "all",
			source_tag: "O-02",
			trigger_edge: "rising",
			targets: [{ tag: "I-77", value: 1 }],
			enabled: true,
			notes: "",
		});
		expect(created.success).toBe(true);
		expect(created.rule.is_default).toBe(false);
		expect(created.rule.targets).toEqual([
			{ tag: "I-77", value: 1, onFallingValue: null },
		]);

		const updated = await db.saveInterlockRule({
			...created.rule,
			name: "Custom O-02 renamed",
		});
		expect(updated.success).toBe(true);
		expect(updated.rule.name).toBe("Custom O-02 renamed");
		expect(updated.rule.id).toBe(created.rule.id);
	});

	test("saveInterlockRule rejects invalid rules with fieldErrors", async () => {
		const res = await db.saveInterlockRule({
			name: "",
			rule_type: "O_TO_I",
			source_tag: "O-02",
			targets: [],
		});
		expect(res.success).toBe(false);
		expect(res.fieldErrors).toBeDefined();
	});

	test("saveInterlockRule with unknown id fails", async () => {
		const res = await db.saveInterlockRule({
			id: 999999,
			name: "ghost",
			rule_type: "O_TO_I",
			source_tag: "O-02",
			targets: [{ tag: "I-77", value: 1 }],
		});
		expect(res.success).toBe(false);
	});

	test("toggleInterlockRule flips enabled", async () => {
		const rule = (await db.listInterlockRules()).find(
			(r) => r.source_tag === "O-05",
		);
		const off = await db.toggleInterlockRule(rule.id, false);
		expect(off.success).toBe(true);
		expect(off.rule.enabled).toBe(false);
		const on = await db.toggleInterlockRule(rule.id, true);
		expect(on.rule.enabled).toBe(true);
	});

	test("toggleInterlockRule on missing id reports failure", async () => {
		const res = await db.toggleInterlockRule(987654, true);
		expect(res.success).toBe(false);
	});

	test("deleteInterlockRule removes a row", async () => {
		const created = await db.saveInterlockRule({
			name: "Temp",
			rule_type: "O_TO_I",
			source_tag: "O-03",
			targets: [{ tag: "I-78", value: 1 }],
		});
		const res = await db.deleteInterlockRule(created.rule.id);
		expect(res.success).toBe(true);
		expect(res.changes).toBe(1);
		expect(await db.getInterlockRule(created.rule.id)).toBeNull();
	});

	test("resetInterlockRulesToDefaults atomically restores 52 factory rules", async () => {
		const rules = await db.listInterlockRules();
		await db.deleteInterlockRule(rules[0].id);
		const res = await db.resetInterlockRulesToDefaults();
		expect(res.success).toBe(true);
		expect(res.count).toBe(52);
		expect((await db.listInterlockRules()).every((r) => r.is_default)).toBe(
			true,
		);
	});

	test("exportInterlockRules produces schemaVersion 1 payload with 52 rules", async () => {
		const res = await db.exportInterlockRules();
		expect(res.success).toBe(true);
		expect(res.payload.schemaVersion).toBe(1);
		expect(res.payload.rules).toHaveLength(52);
		expect(res.payload.rules[0]).not.toHaveProperty("id");
	});

	test("importInterlockRules replace mode swaps the full rule set", async () => {
		const payload = {
			schemaVersion: 1,
			rules: [
				{
					name: "Only rule",
					rule_type: "O_TO_I",
					source_tag: "O-05",
					targets: [{ tag: "I-66", value: 1 }],
				},
			],
		};
		const res = await db.importInterlockRules(payload, "replace");
		expect(res.success).toBe(true);
		expect(res.importedCount).toBe(1);
		const rules = await db.listInterlockRules();
		expect(rules).toHaveLength(1);
		expect(rules[0].is_default).toBe(false);
	});

	test("importInterlockRules merge mode appends and de-duplicates identical rules", async () => {
		await db.resetInterlockRulesToDefaults();
		const exported = await db.exportInterlockRules();
		const dupe = exported.payload.rules[0];
		const fresh = {
			name: "Merged new",
			rule_type: "O_TO_I",
			source_tag: "O-03",
			targets: [{ tag: "I-78", value: 1 }],
		};
		const res = await db.importInterlockRules(
			{ schemaVersion: 1, rules: [dupe, fresh] },
			"merge",
		);
		expect(res.success).toBe(true);
		expect(res.importedCount).toBe(1);
		expect(res.skippedCount).toBe(1);
		expect(res.rules).toHaveLength(53);
	});

	test("importInterlockRules fail-fast: invalid rule leaves DB untouched", async () => {
		await db.resetInterlockRulesToDefaults();
		const before = (await db.listInterlockRules()).length;
		const res = await db.importInterlockRules(
			{
				schemaVersion: 1,
				rules: [
					{
						name: "good",
						rule_type: "O_TO_I",
						source_tag: "O-05",
						targets: [{ tag: "I-66", value: 1 }],
					},
					{
						name: "bad",
						rule_type: "O_TO_I",
						source_tag: "I-05",
						targets: [{ tag: "I-66", value: 1 }],
					},
				],
			},
			"replace",
		);
		expect(res.success).toBe(false);
		expect(res.code).toBe("VALIDATION_ERROR");
		expect((await db.listInterlockRules()).length).toBe(before);
	});

	test("importInterlockRules rejects unsupported mode", async () => {
		const res = await db.importInterlockRules(
			{ schemaVersion: 1, rules: [] },
			"bogus",
		);
		expect(res.success).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// 5. InterlockEngine: O -> I edge evaluation
// ---------------------------------------------------------------------------
describe("InterlockEngine.evaluateOutputEdges", () => {
	let engineUnderTest;
	beforeEach(() => {
		engineUnderTest = new InterlockEngine();
	});

	test("first observation of O-05=1 records baseline with zero writes", () => {
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
		);
		expect(res.writes).toHaveLength(0);
		expect(res.edges).toHaveLength(0);
	});

	test("rising 0->1 drives I-66=1 (both-edge rule)", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
			{ expandIToI: false },
		);
		expect(res.edges[0]).toMatchObject({ tag: "O-05", edge: "rising" });
		expect(res.writes).toHaveLength(1);
		expect(res.writes[0]).toMatchObject({
			tag: "I-66",
			value: 1,
			devId: 5,
			addr: 2,
		});
	});

	test("falling 1->0 drives I-66=0 (both-edge rule)", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		expect(res.edges[0].edge).toBe("falling");
		expect(res.writes.find((w) => w.tag === "I-66").value).toBe(0);
	});

	test("hardware version scoping: V2 O-06 -> I-56, V3 O-06 -> I-17", () => {
		const v2 = new InterlockEngine();
		v2.evaluateOutputEdges(diSnapshot({ "O-06": 0 }), DEFAULT_RULES, "v2");
		const r2 = v2.evaluateOutputEdges(
			diSnapshot({ "O-06": 1 }),
			DEFAULT_RULES,
			"v2",
			{
				expandIToI: false,
			},
		);
		expect(r2.writes.map((w) => w.tag)).toEqual(["I-56"]);

		const v3 = new InterlockEngine();
		v3.evaluateOutputEdges(diSnapshot({ "O-06": 0 }), DEFAULT_RULES, "v3");
		const r3 = v3.evaluateOutputEdges(
			diSnapshot({ "O-06": 1 }),
			DEFAULT_RULES,
			"v3",
			{
				expandIToI: false,
			},
		);
		expect(r3.writes.map((w) => w.tag)).toEqual(["I-17"]);
	});

	test("disabled rules are ignored", () => {
		const rules = DEFAULT_RULES.map((r) =>
			r.source_tag === "O-05" ? { ...r, enabled: false } : r,
		);
		engineUnderTest.evaluateOutputEdges(diSnapshot({ "O-05": 0 }), rules, "v3");
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			rules,
			"v3",
		);
		expect(res.writes).toHaveLength(0);
	});

	test("multi-target: O-00 rising drives I-60 and I-71 on V3 (no expansion)", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-00": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-00": 1 }),
			DEFAULT_RULES,
			"v3",
			{ expandIToI: false },
		);
		expect(res.writes.map((w) => w.tag).sort()).toEqual(["I-60", "I-71"]);
		expect(res.writes.every((w) => w.value === 1)).toBe(true);
	});

	test("V3 transitive O -> I -> I: O-00 rising reaches I-108 via I-60 mirror", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-00": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-00": 1 }),
			DEFAULT_RULES,
			"v3",
		);
		const tags = res.writes.map((w) => w.tag);
		expect(tags).toEqual(expect.arrayContaining(["I-60", "I-71", "I-108"]));
		expect(res.writes.find((w) => w.tag === "I-108").depth).toBe(1);
	});

	test("inverted N/C rule (O-01 -> I-63=0) drives 0 on rise and 1 on fall", () => {
		const rules = enableRule(DEFAULT_RULES, (r) => r.source_tag === "O-01");
		// Baseline O-01 = 0, then rising 0->1 opens I-63 (value 0); falling 1->0 closes it (value 1).
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-01": 0 }),
			rules,
			"v3",
			{
				expandIToI: false,
			},
		);
		const rise = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-01": 1 }),
			rules,
			"v3",
			{
				expandIToI: false,
			},
		);
		expect(rise.edges[0].edge).toBe("rising");
		expect(rise.writes.find((w) => w.tag === "I-63").value).toBe(0);
		const fall = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-01": 0 }),
			rules,
			"v3",
			{
				expandIToI: false,
			},
		);
		expect(fall.edges[0].edge).toBe("falling");
		expect(fall.writes.find((w) => w.tag === "I-63").value).toBe(1);
	});

	test("bistable reverser: O-10 rising latches I-28=1 and clears I-36=0; falling is a no-op", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-10": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const rise = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-10": 1 }),
			DEFAULT_RULES,
			"v3",
			{
				expandIToI: false,
			},
		);
		expect(rise.writes.map((w) => [w.tag, w.value]).sort()).toEqual([
			["I-28", 1],
			["I-36", 0],
		]);
		const fall = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-10": 0 }),
			DEFAULT_RULES,
			"v3",
			{
				expandIToI: false,
			},
		);
		expect(fall.writes).toHaveLength(0);
	});

	test("bistable CTF: O-12 rising latches I-31=1, I-33=0; O-13 rising latches I-33=1, I-31=0", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-12": 0, "O-13": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const r12 = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-12": 1, "O-13": 0 }),
			DEFAULT_RULES,
			"v3",
			{ expandIToI: false },
		);
		expect(r12.writes.map((w) => [w.tag, w.value]).sort()).toEqual([
			["I-31", 1],
			["I-33", 0],
		]);
		const r13 = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-12": 1, "O-13": 1 }),
			DEFAULT_RULES,
			"v3",
			{ expandIToI: false },
		);
		expect(r13.writes.map((w) => [w.tag, w.value]).sort()).toEqual([
			["I-31", 0],
			["I-33", 1],
		]);
	});

	test("deterministic conflict resolution: same depth, higher rule.id wins and is recorded", () => {
		const custom = withIds([
			{
				name: "A",
				rule_type: "O_TO_I",
				source_tag: "O-02",
				trigger_edge: "both",
				targets: [{ tag: "I-66", value: 1 }],
			},
			{
				name: "B",
				rule_type: "O_TO_I",
				source_tag: "O-03",
				trigger_edge: "both",
				targets: [{ tag: "I-66", value: 0 }],
			},
		]).map((r) => ({
			...validateInterlockRule(r).normalized,
			id: r.id,
			enabled: true,
			hardware_version: "all",
		}));
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-02": 0, "O-03": 0 }),
			custom,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-02": 1, "O-03": 1 }),
			custom,
			"v3",
			{
				expandIToI: false,
			},
		);
		const w = res.writes.find((x) => x.tag === "I-66");
		expect(w.value).toBe(0);
		expect(w.triggeredByRuleIds).toEqual([2]);
		expect(res.conflicts).toHaveLength(1);
		expect(res.conflicts[0]).toMatchObject({
			tag: "I-66",
			keptValue: 0,
			droppedValue: 1,
		});
	});

	test("direct O->I (depth 0) beats conflicting transitive I->I (depth 1)", () => {
		const rules = withIds([
			{
				name: "O-00 DJ",
				rule_type: "O_TO_I",
				hardware_version: "v3",
				source_tag: "O-00",
				trigger_edge: "both",
				targets: [
					{ tag: "I-60", value: 1 },
					{ tag: "I-71", value: 1 },
				],
			},
			{
				name: "I-71 inverts I-60",
				rule_type: "I_TO_I",
				hardware_version: "v3",
				source_tag: "I-71",
				trigger_edge: "both",
				targets: [{ tag: "I-60", value: 0, onFallingValue: 1 }],
			},
		]).map((r) => ({
			...validateInterlockRule(r).normalized,
			id: r.id,
			enabled: true,
			hardware_version: r.hardware_version,
		}));
		engineUnderTest.evaluateOutputEdges(diSnapshot({ "O-00": 0 }), rules, "v3");
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-00": 1 }),
			rules,
			"v3",
		);
		expect(res.writes.find((w) => w.tag === "I-60").value).toBe(1);
		expect(
			res.conflicts.some((c) => c.tag === "I-60" && c.keptValue === 1),
		).toBe(true);
	});

	test("resetBaseline(500) suppresses edges during holdoff then resumes", () => {
		const t0 = Date.now();
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
			{ nowMs: t0 },
		);
		engineUnderTest.resetBaseline(500);
		// Re-baseline while suppressed (no edge, first observation).
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
			{ nowMs: t0 },
		);
		// Edge inside holdoff window is silently absorbed.
		const during = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
			{
				nowMs: t0 + 100,
			},
		);
		expect(during.writes).toHaveLength(0);
		// After the holdoff, a fresh edge fires.
		const after = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
			{
				nowMs: t0 + 1000,
				expandIToI: false,
			},
		);
		expect(after.writes.map((w) => w.tag)).toEqual(["I-66"]);
	});

	test("reseedBaseline suppresses false edge on already-high output", () => {
		engineUnderTest.reseedBaseline({ ...diSnapshot({ "O-05": 1 }) });
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
		);
		expect(res.writes).toHaveLength(0);
		const fall = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		expect(fall.writes.map((w) => w.tag)).toEqual(["I-66"]);
	});

	test("clearDeviceBaseline drops one board's baseline so reconnect re-baselines", () => {
		engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		engineUnderTest.clearDeviceBaseline(1);
		const res = engineUnderTest.evaluateOutputEdges(
			diSnapshot({ "O-05": 1 }),
			DEFAULT_RULES,
			"v3",
		);
		expect(res.writes).toHaveLength(0);
	});

	test("ignores non-di keys in the snapshot", () => {
		const res = engineUnderTest.evaluateOutputEdges(
			{ "do-5-2": 1, "ao-1-0": 5 },
			DEFAULT_RULES,
			"v3",
		);
		expect(res.edges).toHaveLength(0);
		expect(res.writes).toHaveLength(0);
	});

	test("accepts { processValue } snapshot shape", () => {
		engineUnderTest.evaluateOutputEdges(
			{ [guiOf("O-05")]: { processValue: 0 } },
			DEFAULT_RULES,
			"v3",
		);
		const res = engineUnderTest.evaluateOutputEdges(
			{ [guiOf("O-05")]: { processValue: 1 } },
			DEFAULT_RULES,
			"v3",
			{ expandIToI: false },
		);
		expect(res.writes.map((w) => w.tag)).toEqual(["I-66"]);
	});
});

// ---------------------------------------------------------------------------
// 6. InterlockEngine: I -> I evaluation
// ---------------------------------------------------------------------------
describe("InterlockEngine.evaluateInputChange", () => {
	const engineUnderTest = new InterlockEngine();

	test("V2 bidirectional forward: I-54=1 -> I-105=1", () => {
		const res = engineUnderTest.evaluateInputChange(
			"I-54",
			1,
			DEFAULT_RULES,
			"v2",
		);
		expect(res.writes.map((w) => [w.tag, w.value])).toEqual([["I-105", 1]]);
	});

	test("V2 bidirectional reverse: I-105=0 -> I-54=0", () => {
		const res = engineUnderTest.evaluateInputChange(
			"I-105",
			0,
			DEFAULT_RULES,
			"v2",
		);
		expect(res.writes.map((w) => [w.tag, w.value])).toEqual([["I-54", 0]]);
	});

	test("accepts do-{dev}-{addr} source id", () => {
		const res = engineUnderTest.evaluateInputChange(
			"do-4-6",
			1,
			DEFAULT_RULES,
			"v2",
		);
		expect(res.writes.map((w) => w.tag)).toEqual(["I-105"]);
	});

	test("I-48=1 -> I-108=1 on V2 and reverse I-108=0 -> I-48=0", () => {
		expect(
			engineUnderTest
				.evaluateInputChange("I-48", 1, DEFAULT_RULES, "v2")
				.writes.map((w) => w.tag),
		).toEqual(["I-108"]);
		expect(
			engineUnderTest
				.evaluateInputChange("I-108", 0, DEFAULT_RULES, "v2")
				.writes.map((w) => w.tag),
		).toEqual(["I-48"]);
	});

	test("never writes back to the triggering pin (self-loop excluded)", () => {
		const res = engineUnderTest.evaluateInputChange(
			"I-48",
			1,
			DEFAULT_RULES,
			"v2",
		);
		expect(res.writes.some((w) => w.tag === "I-48")).toBe(false);
	});

	test("multi-hop chain I-01 -> I-02 -> I-03 expands in one pass", () => {
		const rules = withIds([
			{
				name: "h1",
				rule_type: "I_TO_I",
				source_tag: "I-01",
				trigger_edge: "both",
				targets: [{ tag: "I-02", value: 1 }],
			},
			{
				name: "h2",
				rule_type: "I_TO_I",
				source_tag: "I-02",
				trigger_edge: "both",
				targets: [{ tag: "I-03", value: 1 }],
			},
		]).map((r) => ({ ...validateInterlockRule(r).normalized, id: r.id }));
		const res = engineUnderTest.evaluateInputChange("I-01", 1, rules, "v3");
		expect(res.writes.map((w) => [w.tag, w.depth])).toEqual([
			["I-02", 1],
			["I-03", 2],
		]);
	});

	test("3-cycle A -> B -> C -> A terminates without re-writing A", () => {
		const rules = withIds([
			{
				name: "ab",
				rule_type: "I_TO_I",
				source_tag: "I-01",
				trigger_edge: "both",
				targets: [{ tag: "I-02", value: 1 }],
			},
			{
				name: "bc",
				rule_type: "I_TO_I",
				source_tag: "I-02",
				trigger_edge: "both",
				targets: [{ tag: "I-03", value: 1 }],
			},
			{
				name: "ca",
				rule_type: "I_TO_I",
				source_tag: "I-03",
				trigger_edge: "both",
				targets: [{ tag: "I-01", value: 1 }],
			},
		]).map((r) => ({ ...validateInterlockRule(r).normalized, id: r.id }));
		const res = engineUnderTest.evaluateInputChange("I-01", 1, rules, "v3");
		expect(res.writes.map((w) => w.tag)).toEqual(["I-02", "I-03"]);
	});

	test("2-cycle A <-> B terminates", () => {
		const rules = withIds([
			{
				name: "ab",
				rule_type: "I_TO_I",
				source_tag: "I-10",
				bidirectional: true,
				trigger_edge: "both",
				targets: [{ tag: "I-11", value: 1 }],
			},
			{
				name: "ba",
				rule_type: "I_TO_I",
				source_tag: "I-11",
				bidirectional: true,
				trigger_edge: "both",
				targets: [{ tag: "I-10", value: 1 }],
			},
		]).map((r) => ({ ...validateInterlockRule(r).normalized, id: r.id }));
		const res = engineUnderTest.evaluateInputChange("I-10", 1, rules, "v3");
		expect(res.writes.map((w) => w.tag)).toEqual(["I-11"]);
	});

	test("rejects non-I source", () => {
		expect(() =>
			engineUnderTest.evaluateInputChange("O-05", 1, DEFAULT_RULES, "v3"),
		).toThrow();
	});

	test("ignores O_TO_I rules during input evaluation", () => {
		const res = engineUnderTest.evaluateInputChange(
			"I-66",
			1,
			DEFAULT_RULES,
			"v3",
		);
		expect(res.writes).toHaveLength(0);
	});
});

// ---------------------------------------------------------------------------
// 7. Engine: write-plan sort order
// ---------------------------------------------------------------------------
describe("write plan ordering", () => {
	test("writes are sorted by (devId, addr)", () => {
		const e = new InterlockEngine();
		e.evaluateOutputEdges(
			diSnapshot({ "O-00": 0, "O-08": 0 }),
			DEFAULT_RULES,
			"v3",
		);
		const res = e.evaluateOutputEdges(
			diSnapshot({ "O-00": 1, "O-08": 1 }),
			DEFAULT_RULES,
			"v3",
			{
				expandIToI: false,
			},
		);
		const keys = res.writes.map((w) => w.devId * 1000 + w.addr);
		expect(keys).toEqual([...keys].sort((a, b) => a - b));
	});
});

// ---------------------------------------------------------------------------
// 8. Vendor-neutral default names + legacy name migration
// ---------------------------------------------------------------------------
describe("generic default rule names", () => {
	const STEP_RE = /\bstep\s*\d+/i;
	const VENDOR_RE = /\b(medha|mcs\s*657|rdso|tc\s*119|annexure)\b/i;

	test("no default rule name or notes contain step labels or vendor names", () => {
		expect(DEFAULT_INTERLOCK_RULES).toHaveLength(52);
		for (const rule of DEFAULT_INTERLOCK_RULES) {
			for (const text of [rule.name, rule.notes || ""]) {
				expect(text).not.toMatch(STEP_RE);
				expect(text).not.toMatch(VENDOR_RE);
			}
		}
	});
});

describe("migrateGenericDefaultInterlockNames", () => {
	const sqlite3 = require("sqlite3");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interlock-migrate-"));
	const dbFile = path.join(tmpDir, "legacy.sqlite");

	const runRaw = (sql, params = []) =>
		new Promise((resolve, reject) => {
			const raw = new sqlite3.Database(dbFile);
			raw.run(sql, params, (err) => {
				raw.close();
				if (err) reject(err);
				else resolve();
			});
		});

	afterAll(() => {
		db.closeDatabase();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test("rewrites legacy default names/notes, keeps enabled state and custom rules", async () => {
		// Fresh seed with clean names, then simulate a pre-migration database.
		await db.initDatabase(dbFile);
		db.closeDatabase();

		const legacyName = "Step 3: DJ Close Coil 1 -> DJ_FB & CHBA (V2)";
		const legacyNotes = "Medha V2 DJ (O-00) -> DJ_FB (I-35) & CHBA (I-71)";
		const dj = DEFAULT_INTERLOCK_RULES.find(
			(r) => r.source_tag === "O-00" && r.hardware_version === "v2",
		);
		const djTargets = JSON.stringify(dj.targets);

		await runRaw(
			"UPDATE interlock_rules SET name = ?, notes = ? WHERE is_default = 1 AND source_tag = 'O-00' AND hardware_version = 'v2' AND targets_json = ?",
			[legacyName, legacyNotes, djTargets],
		);
		await runRaw(
			"UPDATE interlock_rules SET enabled = 0 WHERE is_default = 1 AND source_tag = 'O-05'",
		);
		await runRaw(
			"INSERT INTO interlock_rules (name, rule_type, hardware_version, source_tag, trigger_edge, bidirectional, targets_json, enabled, notes, is_default) VALUES ('User Custom', 'O_TO_I', 'all', 'O-02', 'rising', 0, '[{\"tag\":\"I-77\",\"value\":1,\"onFallingValue\":null}]', 1, 'mine', 0)",
		);
		await runRaw(
			"DELETE FROM interlock_meta WHERE key = 'migrated_generic_names_v2'",
		);

		await db.initDatabase(dbFile);
		const rules = await db.listInterlockRules();

		const migrated = rules.find(
			(r) =>
				r.source_tag === "O-00" && r.hardware_version === "v2" && r.is_default,
		);
		expect(migrated.name).toBe(dj.name);
		expect(migrated.notes).toBe(dj.notes);

		const o05 = rules.filter((r) => r.source_tag === "O-05" && r.is_default);
		expect(o05.length).toBeGreaterThan(0);
		for (const r of o05) expect(r.enabled).toBe(false);

		const custom = rules.find((r) => r.name === "User Custom");
		expect(custom).toBeDefined();
		expect(custom.is_default).toBe(false);
		expect(custom.notes).toBe("mine");

		for (const r of rules.filter((x) => x.is_default)) {
			expect(r.name).not.toMatch(/\bstep\s*\d+/i);
			expect(r.name).not.toMatch(/\b(medha|mcs\s*657|rdso|tc\s*119)\b/i);
		}
	});

	test("migration is idempotent once the sentinel is set", async () => {
		const before = await db.listInterlockRules();
		const res = await db.migrateGenericDefaultInterlockNames();
		expect(res.migrated).toBe(false);
		expect(res.updated).toBe(0);
		expect(await db.listInterlockRules()).toEqual(before);
	});
});
