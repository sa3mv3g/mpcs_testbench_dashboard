const MS = require("../src/renderer/macro-switches");
const db = require("../src/db");

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Build a full 128-pin GUI state map (all LOW), keyed by guiId. */
function allZeroStates() {
	const states = {};
	for (let dev = 1; dev <= 8; dev++) {
		for (let addr = 0; addr < 16; addr++) {
			states[`do-${dev}-${addr}`] = 0;
		}
	}
	return states;
}

/** Build a state map where the given pin tags are HIGH (1), everything else LOW. */
function statesWithHigh(pinTags) {
	const states = allZeroStates();
	for (const tag of pinTags) {
		states[MS.pinToGuiId(tag)] = 1;
	}
	return states;
}

function macroStateOf(macroId, states) {
	return MS.evaluateMacroState(macroId, states);
}

/** Simple device list with IP addresses for the requested ids. */
function devicesFor(ids) {
	return ids.map((id) => ({ id, ip: "127.0.0.1", port: 15600 + id }));
}

/** Dependency-injection harness for executeMacroPlan. */
function makeDeps({ devices, states = allZeroStates(), writeFails = null }) {
	const log = [];
	const deps = {
		getDevices: () => devices,
		getCurrentPinValue: (guiId) => states[guiId] ?? 0,
		setDesiredStatesBatch: jest.fn(async (entries) => {
			log.push({ type: "db", entries });
			return { success: true };
		}),
		setFeedbackDotPending: jest.fn(),
		clearFeedbackDot: jest.fn(),
		setSwitchValue: jest.fn(),
		showStatus: jest.fn(),
		directWrite: jest.fn(async (params) => {
			log.push({ type: "modbus", params });
			if (writeFails && writeFails(params)) {
				return { success: false, error: "simulated timeout" };
			}
			return { success: true };
		}),
	};
	return { deps, log };
}

/* ------------------------------------------------------------------ */
/* Pin helpers                                                        */
/* ------------------------------------------------------------------ */

describe("Pin helpers", () => {
	test("parsePinNumber accepts I-0 through I-127 (including zero-padded)", () => {
		expect(MS.parsePinNumber("I-0")).toBe(0);
		expect(MS.parsePinNumber("I-7")).toBe(7);
		expect(MS.parsePinNumber("I-07")).toBe(7);
		expect(MS.parsePinNumber("I-127")).toBe(127);
	});

	test("parsePinNumber rejects out-of-range and malformed tags", () => {
		expect(() => MS.parsePinNumber("I-128")).toThrow(/out of range/);
		expect(() => MS.parsePinNumber("I-")).toThrow(/Invalid pin tag/);
		expect(() => MS.parsePinNumber("O-1")).toThrow(/Invalid pin tag/);
		expect(() => MS.parsePinNumber("I-1.5")).toThrow(/Invalid pin tag/);
		expect(() => MS.parsePinNumber("")).toThrow(/Invalid pin tag/);
	});

	test("pinToGuiId maps pins to do-{devId}-{address} (16 pins per board)", () => {
		expect(MS.pinToGuiId("I-0")).toBe("do-1-0");
		expect(MS.pinToGuiId("I-15")).toBe("do-1-15");
		expect(MS.pinToGuiId("I-16")).toBe("do-2-0");
		expect(MS.pinToGuiId("I-19")).toBe("do-2-3");
		expect(MS.pinToGuiId("I-85")).toBe("do-6-5");
		expect(MS.pinToGuiId("I-55")).toBe("do-4-7");
		expect(MS.pinToGuiId("I-127")).toBe("do-8-15");
	});

	test("pinToGuiId rejects out-of-range pins", () => {
		expect(() => MS.pinToGuiId("I-128")).toThrow();
	});

	test("resolvePinTarget returns full target metadata", () => {
		expect(MS.resolvePinTarget("I-85")).toEqual({
			pin: "I-85",
			canonicalTag: "I-85",
			pinNumber: 85,
			devId: 6,
			address: 5,
			guiId: "do-6-5",
		});
		expect(MS.resolvePinTarget("I-7")).toMatchObject({
			pin: "I-7",
			canonicalTag: "I-07",
			devId: 1,
			address: 7,
			guiId: "do-1-7",
		});
	});

	test("resolvePinTarget rejects invalid tags", () => {
		expect(() => MS.resolvePinTarget("I-200")).toThrow();
		expect(() => MS.resolvePinTarget("bogus")).toThrow();
	});
});

/* ------------------------------------------------------------------ */
/* Fixed V2 definitions: pin counts and guiId mappings                */
/* ------------------------------------------------------------------ */

describe("Macro definitions: pin counts and guiId mappings", () => {
	const expectedGuiIds = {
		"loco-wag5": ["do-6-0", "do-6-1", "do-6-2", "do-6-3"],
		"gr-health": ["do-2-0", "do-2-3", "do-2-4", "do-2-8", "do-4-9", "do-4-10"],
		"isolating-switches": [
			"do-1-7",
			"do-1-9",
			"do-1-11",
			"do-1-13",
			"do-1-14",
			"do-2-5",
			"do-2-6",
			"do-2-9",
			"do-4-12",
			"do-7-0",
			"do-7-1",
			"do-7-2",
			"do-7-3",
		],
		"protection-relays": [
			"do-4-1",
			"do-4-2",
			"do-4-3",
			"do-4-4",
			"do-4-5",
			"do-4-6",
			"do-5-0",
			"do-7-4",
			"do-7-5",
			"do-7-6",
			"do-7-7",
			"do-7-8",
			"do-7-9",
			"do-7-10",
		],
		"c118-pressure": ["do-3-13", "do-4-15", "do-5-1", "do-7-11", "do-7-15"],
		"emergency-low": ["do-6-5", "do-4-7"],
		"bl-key": ["do-4-0", "do-5-8", "do-7-12"],
		blvmt: ["do-1-15", "do-7-13"],
		blcp: ["do-2-1", "do-7-14"],
		"mp-up": ["do-2-10", "do-2-13", "do-2-14"],
		"mp-down": ["do-2-10", "do-2-13", "do-2-14"],
		"mps-1": ["do-3-6", "do-3-7", "do-3-8", "do-3-9"],
		"mps-2": ["do-3-6", "do-3-7", "do-3-8", "do-3-9"],
		"mps-3": ["do-3-6", "do-3-7", "do-3-8", "do-3-9"],
		"mps-4": ["do-3-6", "do-3-7", "do-3-8", "do-3-9"],
	};

	test("defines exactly 16 macros", () => {
		expect(MS.MACRO_DEFINITIONS).toHaveLength(16);
	});

	test.each([
		["loco-wag5", 4],
		["gr-health", 6],
		["isolating-switches", 13],
		["protection-relays", 14],
		["c118-pressure", 5],
		["emergency-low", 2],
		["all-initial-healthy", 44],
		["bl-key", 3],
		["blvmt", 2],
		["blcp", 2],
		["mp-up", 3],
		["mp-down", 3],
		["mps-1", 4],
		["mps-2", 4],
		["mps-3", 4],
		["mps-4", 4],
	])("%s has %i on-pins", (macroId, count) => {
		const macro = MS.getMacroDefinition(macroId);
		expect(Object.keys(macro.onPins)).toHaveLength(count);
	});

	test.each(
		Object.entries(expectedGuiIds),
	)("%s resolves to the expected guiIds", (macroId, guiIds) => {
		const macro = MS.getMacroDefinition(macroId);
		const resolved = Object.keys(macro.onPins).map((tag) => MS.pinToGuiId(tag));
		expect([...resolved].sort()).toEqual([...guiIds].sort());
	});

	test("all-initial-healthy has 44 unique pins with zero duplicates", () => {
		const macro = MS.getMacroDefinition("all-initial-healthy");
		const tags = Object.keys(macro.onPins);
		expect(new Set(tags).size).toBe(tags.length);
		expect(tags).toHaveLength(44);
	});

	test("all-initial-healthy has 39 HIGH and 5 LOW pins", () => {
		const macro = MS.getMacroDefinition("all-initial-healthy");
		const values = Object.values(macro.onPins);
		expect(values.filter((v) => v === 1)).toHaveLength(39);
		expect(values.filter((v) => v === 0)).toHaveLength(5);
		expect(macro.onPins["I-81"]).toBe(0);
		expect(macro.onPins["I-82"]).toBe(0);
		expect(macro.onPins["I-83"]).toBe(0);
		expect(macro.onPins["I-85"]).toBe(0);
		expect(macro.onPins["I-55"]).toBe(0);
	});

	test("all-initial-healthy offPins has 42 pins and excludes I-85 and I-55", () => {
		const macro = MS.getMacroDefinition("all-initial-healthy");
		const tags = Object.keys(macro.offPins);
		expect(tags).toHaveLength(42);
		expect(tags).not.toContain("I-85");
		expect(tags).not.toContain("I-55");
	});

	test("all-initial-healthy is the master and latches its 6 children", () => {
		const macro = MS.getMacroDefinition("all-initial-healthy");
		expect(macro.isMaster).toBe(true);
		expect(macro.childIds).toEqual([
			"loco-wag5",
			"gr-health",
			"isolating-switches",
			"protection-relays",
			"c118-pressure",
			"emergency-low",
		]);
	});

	test("getMacroDefinition throws on unknown id", () => {
		expect(() => MS.getMacroDefinition("nope")).toThrow(/Unknown macro id/);
	});
});

/* ------------------------------------------------------------------ */
/* computeMacroWritePlan                                              */
/* ------------------------------------------------------------------ */

describe("computeMacroWritePlan", () => {
	test("loco-wag5 ON writes I-80=1 and I-81..83=0 on Device 6", () => {
		const plan = MS.computeMacroWritePlan("loco-wag5", true);
		expect(plan.noop).toBe(false);
		expect(plan.nextState).toBe(true);
		expect(plan.pins).toHaveLength(4);
		const byGui = Object.fromEntries(plan.pins.map((p) => [p.guiId, p.value]));
		expect(byGui).toEqual({
			"do-6-0": 1,
			"do-6-1": 0,
			"do-6-2": 0,
			"do-6-3": 0,
		});
		expect(Object.keys(plan.byDevice)).toEqual(["6"]);
	});

	test("loco-wag5 OFF writes all four pins to 0", () => {
		const plan = MS.computeMacroWritePlan("loco-wag5", false);
		expect(plan.pins).toHaveLength(4);
		expect(plan.pins.every((p) => p.value === 0)).toBe(true);
	});

	test("standard group OFF writes every off-pin to 0", () => {
		const plan = MS.computeMacroWritePlan("gr-health", false);
		expect(plan.pins).toHaveLength(6);
		expect(plan.pins.every((p) => p.value === 0)).toBe(true);
	});

	test("all-initial-healthy ON writes 44 pins with exact values", () => {
		const plan = MS.computeMacroWritePlan("all-initial-healthy", true);
		expect(plan.pins).toHaveLength(44);
		const high = plan.pins.filter((p) => p.value === 1);
		const low = plan.pins.filter((p) => p.value === 0);
		expect(high).toHaveLength(39);
		expect(low).toHaveLength(5);
	});

	test("all-initial-healthy OFF never touches I-85 or I-55", () => {
		const plan = MS.computeMacroWritePlan("all-initial-healthy", false);
		expect(plan.pins).toHaveLength(42);
		const guiIds = plan.pins.map((p) => p.guiId);
		expect(guiIds).not.toContain("do-6-5"); // I-85
		expect(guiIds).not.toContain("do-4-7"); // I-55
		expect(plan.pins.every((p) => p.value === 0)).toBe(true);
	});

	test("all-initial-healthy byDevice spans Devices 1-7 and never Device 8", () => {
		const plan = MS.computeMacroWritePlan("all-initial-healthy", true);
		const devIds = Object.keys(plan.byDevice).map(Number);
		expect(devIds).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect(devIds).not.toContain(8);
	});

	test("pins are sorted by (devId ASC, address ASC)", () => {
		const plan = MS.computeMacroWritePlan("all-initial-healthy", true);
		for (let i = 1; i < plan.pins.length; i++) {
			const prev = plan.pins[i - 1];
			const cur = plan.pins[i];
			const ordered =
				prev.devId < cur.devId ||
				(prev.devId === cur.devId && prev.address < cur.address);
			expect(ordered).toBe(true);
		}
	});

	test("emergency-low ON writes I-85=0 and I-55=0", () => {
		const plan = MS.computeMacroWritePlan("emergency-low", true);
		expect(plan.noop).toBe(false);
		const byGui = Object.fromEntries(plan.pins.map((p) => [p.guiId, p.value]));
		expect(byGui).toEqual({ "do-6-5": 0, "do-4-7": 0 });
	});

	test("emergency-low OFF is a no-op with zero pins", () => {
		const plan = MS.computeMacroWritePlan("emergency-low", false);
		expect(plan.noop).toBe(true);
		expect(plan.pins).toEqual([]);
		expect(plan.byDevice).toEqual({});
		expect(plan.reason).toMatch(/already safely LOW/);
	});

	test("mp-up ON sets I-30=1, I-26=1, I-29=0", () => {
		const plan = MS.computeMacroWritePlan("mp-up", true);
		const byGui = Object.fromEntries(plan.pins.map((p) => [p.guiId, p.value]));
		expect(byGui).toEqual({ "do-2-14": 1, "do-2-10": 1, "do-2-13": 0 });
	});

	test("mp-down ON sets I-30=1, I-29=1, I-26=0", () => {
		const plan = MS.computeMacroWritePlan("mp-down", true);
		const byGui = Object.fromEntries(plan.pins.map((p) => [p.guiId, p.value]));
		expect(byGui).toEqual({ "do-2-14": 1, "do-2-13": 1, "do-2-10": 0 });
	});

	test("mp-up OFF clears all three MP pins (I-30, I-26, I-29)", () => {
		const plan = MS.computeMacroWritePlan("mp-up", false);
		expect(plan.pins).toHaveLength(3);
		expect(plan.pins.every((p) => p.value === 0)).toBe(true);
		expect(plan.pins.map((p) => p.pin).sort()).toEqual(
			["I-26", "I-29", "I-30"].sort(),
		);
	});

	test("mps-3 ON sets the cumulative ladder I-38=1, I-39=1, I-40=1, I-41=0", () => {
		const plan = MS.computeMacroWritePlan("mps-3", true);
		const byGui = Object.fromEntries(plan.pins.map((p) => [p.guiId, p.value]));
		expect(byGui).toEqual({
			"do-3-6": 1,
			"do-3-7": 1,
			"do-3-8": 1,
			"do-3-9": 0,
		});
	});

	test("mps-4 ON sets I-38..I-41 all HIGH", () => {
		const plan = MS.computeMacroWritePlan("mps-4", true);
		expect(plan.pins.every((p) => p.value === 1)).toBe(true);
	});

	test("mps-1..4 OFF each clear I-38..I-41", () => {
		for (const id of ["mps-1", "mps-2", "mps-3", "mps-4"]) {
			const plan = MS.computeMacroWritePlan(id, false);
			expect(plan.pins.map((p) => p.pin).sort()).toEqual([
				"I-38",
				"I-39",
				"I-40",
				"I-41",
			]);
			expect(plan.pins.every((p) => p.value === 0)).toBe(true);
		}
	});

	test("byDevice grouping keeps MP pins together on Device 2", () => {
		const plan = MS.computeMacroWritePlan("mp-up", true);
		expect(Object.keys(plan.byDevice)).toEqual(["2"]);
		expect(plan.byDevice[2]).toHaveLength(3);
	});

	test("computeMacroWritePlan throws on unknown macro", () => {
		expect(() => MS.computeMacroWritePlan("ghost", true)).toThrow();
	});
});

/* ------------------------------------------------------------------ */
/* evaluateMacroState / evaluateAllMacroStates / getNextMacroToggle   */
/* ------------------------------------------------------------------ */

describe("Macro state evaluation", () => {
	test("all-zero board: emergency-low is 'on', the other 15 macros are 'off'", () => {
		const states = evaluateAllStatesFor(allZeroStates());
		expect(states["emergency-low"]).toBe("on");
		const others = Object.entries(states).filter(
			([id]) => id !== "emergency-low",
		);
		expect(others).toHaveLength(15);
		for (const [id, state] of others) {
			expect([id, state]).toEqual([id, "off"]);
		}
		expect(Object.values(states)).not.toContain("partial");
	});

	test("all-initial-healthy ON board: master and all 6 children are 'on'", () => {
		const onStates = statesWithHigh(
			Object.keys(MS.getMacroDefinition("all-initial-healthy").onPins).filter(
				(t) => MS.getMacroDefinition("all-initial-healthy").onPins[t] === 1,
			),
		);
		const states = evaluateAllStatesFor(onStates);
		expect(states["all-initial-healthy"]).toBe("on");
		for (const childId of MS.getMacroDefinition("all-initial-healthy")
			.childIds) {
			expect(states[childId]).toBe("on");
		}
	});

	test("single-pin perturbation: toggling one pin OFF drops the group to 'partial'", () => {
		const states = allZeroStates();
		const gr = MS.getMacroDefinition("gr-health");
		for (const tag of Object.keys(gr.onPins)) {
			states[MS.pinToGuiId(tag)] = gr.onPins[tag];
		}
		expect(macroStateOf("gr-health", states)).toBe("on");
		states[MS.pinToGuiId("I-19")] = 0;
		expect(macroStateOf("gr-health", states)).toBe("partial");
	});

	test("tripping I-85=1 drops emergency-low and the master to 'partial'", () => {
		const states = allZeroStates();
		states[MS.pinToGuiId("I-85")] = 1;
		expect(macroStateOf("emergency-low", states)).toBe("partial");
		expect(macroStateOf("all-initial-healthy", states)).not.toBe("on");
	});

	test("all-initial-healthy with all 39 HIGH pins latched and I-85 tripped to 1 reports 'partial'", () => {
		const master = MS.getMacroDefinition("all-initial-healthy");
		const highPins = Object.keys(master.onPins).filter(
			(tag) => master.onPins[tag] === 1,
		);
		expect(highPins).toHaveLength(39);
		const states = statesWithHigh([...highPins, "I-85"]);
		expect(macroStateOf("all-initial-healthy", states)).toBe("partial");
		expect(macroStateOf("emergency-low", states)).toBe("partial");
	});

	test("all-zero board with only I-85=1 reports all-initial-healthy 'off' and emergency-low 'partial'", () => {
		const states = statesWithHigh(["I-85"]);
		expect(macroStateOf("all-initial-healthy", states)).toBe("off");
		expect(macroStateOf("emergency-low", states)).toBe("partial");
	});

	test("mp-up ON -> mp-down reports 'off' (mutual exclusion)", () => {
		const states = statesWithHigh(["I-30", "I-26"]);
		expect(macroStateOf("mp-up", states)).toBe("on");
		expect(macroStateOf("mp-down", states)).toBe("off");
	});

	test("invalid MP state I-30=1, I-26=1, I-29=1 -> both mp-up and mp-down are 'partial'", () => {
		const states = statesWithHigh(["I-30", "I-26", "I-29"]);
		expect(macroStateOf("mp-up", states)).toBe("partial");
		expect(macroStateOf("mp-down", states)).toBe("partial");
	});

	test("mps-3 ON -> mps-1, mps-2, mps-4 report 'off'", () => {
		const states = statesWithHigh(["I-38", "I-39", "I-40"]);
		expect(macroStateOf("mps-3", states)).toBe("on");
		expect(macroStateOf("mps-1", states)).toBe("off");
		expect(macroStateOf("mps-2", states)).toBe("off");
		expect(macroStateOf("mps-4", states)).toBe("off");
	});

	test("broken MPS ladder (I-38=0, I-40=1) reports 'partial' for the upper rungs", () => {
		const states = statesWithHigh(["I-40"]);
		expect(macroStateOf("mps-3", states)).toBe("partial");
		expect(macroStateOf("mps-4", states)).toBe("partial");
		expect(macroStateOf("mps-1", states)).toBe("off");
	});

	test("Reset-to-Default V2 state yields the documented macro map", () => {
		const v2Default = [
			"I-19",
			"I-28",
			"I-31",
			"I-48",
			"I-57",
			"I-63",
			"I-80",
			"I-107",
			"I-108",
		];
		const states = evaluateAllStatesFor(statesWithHigh(v2Default));
		expect(states["loco-wag5"]).toBe("on");
		expect(states["emergency-low"]).toBe("on");
		expect(states["all-initial-healthy"]).toBe("partial");
		expect(states["gr-health"]).toBe("partial");
		expect(states["c118-pressure"]).toBe("partial");
		expect(states["bl-key"]).toBe("partial");
		for (const id of [
			"isolating-switches",
			"protection-relays",
			"blvmt",
			"blcp",
			"mp-up",
			"mp-down",
			"mps-1",
			"mps-2",
			"mps-3",
			"mps-4",
		]) {
			expect(states[id]).toBe("off");
		}
	});

	test("evaluateAllMacroStates returns one entry per macro", () => {
		const states = evaluateAllMacroStates(allZeroStates());
		expect(Object.keys(states)).toHaveLength(16);
	});

	test("getNextMacroToggleState: 'on' -> false; 'off' and 'partial' -> true", () => {
		expect(MS.getNextMacroToggleState("gr-health", "on")).toBe(false);
		expect(MS.getNextMacroToggleState("gr-health", "off")).toBe(true);
		expect(MS.getNextMacroToggleState("gr-health", "partial")).toBe(true);
	});

	test("formatMacroTooltip lists pins and off-pins", () => {
		const text = MS.formatMacroTooltip("emergency-low");
		expect(text).toContain("I-85 (do-6-5)");
		expect(text).toContain("Safety: Enforce-only");
	});
});

function evaluateAllStatesFor(states) {
	return evaluateAllMacroStates(states);
}

function evaluateAllMacroStates(states) {
	return MS.evaluateAllMacroStates(states);
}

/* ------------------------------------------------------------------ */
/* executeMacroPlan                                                   */
/* ------------------------------------------------------------------ */

describe("executeMacroPlan", () => {
	test("ADR-0001 ordering: setDesiredStatesBatch is called BEFORE any directWrite", async () => {
		const plan = MS.computeMacroWritePlan("loco-wag5", true);
		const { deps, log } = makeDeps({
			devices: devicesFor([1, 2, 3, 4, 5, 6, 7]),
		});
		await MS.executeMacroPlan(plan, deps);

		const firstDb = log.findIndex((e) => e.type === "db");
		const firstModbus = log.findIndex((e) => e.type === "modbus");
		expect(firstDb).toBeGreaterThanOrEqual(0);
		expect(firstModbus).toBeGreaterThan(firstDb);
	});

	test("offline device: skips DB and Modbus writes for its pins, writes online devices, reports partial failure", async () => {
		// Devices 6 and 7 are not configured; plan spans 1-7.
		const plan = MS.computeMacroWritePlan("all-initial-healthy", true);
		const { deps } = makeDeps({ devices: devicesFor([1, 2, 3, 4, 5]) });
		const result = await MS.executeMacroPlan(plan, deps);

		// DB batch must contain only online-device guiIds
		const dbEntries = deps.setDesiredStatesBatch.mock.calls.flatMap(
			(c) => c[0],
		);
		expect(dbEntries.length).toBeGreaterThan(0);
		for (const e of dbEntries) {
			expect(e.guiId).not.toMatch(/^do-[67]-/);
		}

		// Modbus writes must not target unitId 6 or 7
		const writtenUnits = deps.directWrite.mock.calls.map((c) => c[0].unitId);
		expect(writtenUnits.length).toBeGreaterThan(0);
		expect(writtenUnits).not.toContain(6);
		expect(writtenUnits).not.toContain(7);

		expect(result.ok).toBe(false);
		expect(result.offlineDevices.sort()).toEqual([6, 7]);
		expect(result.failed.length).toBeGreaterThan(0);
		expect(deps.showStatus).toHaveBeenLastCalledWith(
			expect.stringContaining("offline"),
			{ type: "warning" },
		);
	});

	test("offline device: derived macro state is 'partial' after applying succeeded writes", async () => {
		const plan = MS.computeMacroWritePlan("all-initial-healthy", true);
		const states = allZeroStates();
		const { deps } = makeDeps({ devices: devicesFor([1, 2, 3, 4, 5]), states });
		deps.setSwitchValue = jest.fn((guiId, val) => {
			states[guiId] = val;
		});
		await MS.executeMacroPlan(plan, deps);
		expect(macroStateOf("all-initial-healthy", states)).toBe("partial");
	});

	test("runtime directWrite failure: rolls back only the failed pin to prevVal and preserves successes", async () => {
		// loco-wag5 ON: I-80=1 (do-6-0, address 0), I-81..83=0 (addresses 1..3)
		const plan = MS.computeMacroWritePlan("loco-wag5", true);
		const { deps } = makeDeps({
			devices: devicesFor([6]),
			writeFails: (p) => p.address === 0,
		});
		const result = await MS.executeMacroPlan(plan, deps);

		// DB: first batch is the full plan, second batch is the single rollback entry
		expect(deps.setDesiredStatesBatch).toHaveBeenCalledTimes(2);
		expect(deps.setDesiredStatesBatch.mock.calls[0][0]).toHaveLength(4);
		expect(deps.setDesiredStatesBatch.mock.calls[1][0]).toEqual([
			{ guiId: "do-6-0", value: 0 },
		]);

		// Failed widget reverted to prevVal (0)
		expect(deps.setSwitchValue).toHaveBeenCalledWith("do-6-0", 0);
		expect(deps.clearFeedbackDot).toHaveBeenCalledWith("do-6-0");

		// Succeeded pins keep their target values on the UI
		expect(deps.setSwitchValue).toHaveBeenCalledWith("do-6-1", 0);
		expect(deps.setSwitchValue).toHaveBeenCalledWith("do-6-2", 0);
		expect(deps.setSwitchValue).toHaveBeenCalledWith("do-6-3", 0);

		expect(result.ok).toBe(false);
		expect(result.succeeded).toHaveLength(3);
		expect(result.failed).toHaveLength(1);
		expect(deps.showStatus).toHaveBeenLastCalledWith(
			expect.stringContaining("failed on device(s): 6"),
			true,
		);
	});

	test("rollback restores prevVal of 1 when the pin was previously HIGH", async () => {
		const plan = MS.computeMacroWritePlan("loco-wag5", false); // OFF: all 0
		const states = allZeroStates();
		states["do-6-0"] = 1;
		const { deps } = makeDeps({
			devices: devicesFor([6]),
			states,
			writeFails: (p) => p.address === 0,
		});
		await MS.executeMacroPlan(plan, deps);
		expect(deps.setDesiredStatesBatch.mock.calls[1][0]).toEqual([
			{ guiId: "do-6-0", value: 1 },
		]);
		expect(deps.setSwitchValue).toHaveBeenCalledWith("do-6-0", 1);
	});

	test("emergency-low noop path calls showStatus and performs zero writes", async () => {
		const plan = MS.computeMacroWritePlan("emergency-low", false);
		const { deps } = makeDeps({ devices: devicesFor([1, 2, 3, 4, 5, 6, 7]) });
		const result = await MS.executeMacroPlan(plan, deps);

		expect(deps.showStatus).toHaveBeenCalledWith(plan.reason, false);
		expect(deps.directWrite).not.toHaveBeenCalled();
		expect(deps.setDesiredStatesBatch).not.toHaveBeenCalled();
		expect(deps.setSwitchValue).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			ok: true,
			noop: true,
			succeeded: [],
			failed: [],
		});
	});
});

/* ------------------------------------------------------------------ */
/* db.setDesiredStatesBatch (:memory: SQLite)                         */
/* ------------------------------------------------------------------ */

describe("db.setDesiredStatesBatch (in-memory SQLite)", () => {
	beforeAll(async () => {
		await db.initDatabase(":memory:");
	});

	afterAll(() => {
		db.closeDatabase();
	});

	test("atomically upserts multiple rows in one batch", async () => {
		const res = await db.setDesiredStatesBatch([
			{ guiId: "do-6-0", value: 1 },
			{ guiId: "do-6-1", value: 0 },
			{ guiId: "do-6-2", value: 1 },
		]);
		expect(res.success).toBe(true);

		const states = await db.getDesiredStates();
		expect(states["do-6-0"]).toBe(1);
		expect(states["do-6-1"]).toBe(0);
		expect(states["do-6-2"]).toBe(1);
	});

	test("re-upserting an existing guiId updates the value without duplicating rows", async () => {
		await db.setDesiredStatesBatch([{ guiId: "do-6-0", value: 0 }]);
		const states = await db.getDesiredStates();
		expect(states["do-6-0"]).toBe(0);
		expect(Object.keys(states).filter((k) => k === "do-6-0")).toHaveLength(1);
	});

	test("empty batch succeeds without touching the table", async () => {
		const res = await db.setDesiredStatesBatch([]);
		expect(res.success).toBe(true);
	});

	test("entries without a guiId are skipped; valid entries still commit", async () => {
		const res = await db.setDesiredStatesBatch([
			{ value: 1 },
			{ guiId: "do-8-3", value: 1 },
		]);
		expect(res.success).toBe(true);
		const states = await db.getDesiredStates();
		expect(states["do-8-3"]).toBe(1);
	});
});
