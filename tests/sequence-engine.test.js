/**
 * Action Sequence Engine Unit & Integration Tests
 *
 * Verifies:
 * - Signal Map (I-xx, O-xx, Analog aliases)
 * - Sequence Registry loading and discovery
 * - Testbench Harness (set, pulse, expect, teardown)
 * - Sequence Runner lifecycle & abort
 * - Excel Test Certificate generation
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
	resolveSignal,
	resolveLocoSelection,
	DEFAULT_LOCO_TYPE,
	DEFAULT_AUX_CONVERTER,
	DEFAULT_DBR_TYPE,
	LOCO_SEL3_OPTIONS,
	LOCO_SEL4_OPTIONS,
	getLocoSelectionProfiles,
	getLocoSel3Options,
	getLocoSel4Options,
	normalizeAuxConverter,
	normalizeDbrType,
	getRedundantTwins,
	getRedundantPartners,
	getManualDefaultHighSignals,
	getManualDefaultHighGuiIds,
	REDUNDANT_INPUT_PAIRS,
} = require("../src/sequence-engine/signal-map");
const { applyLocoSelection } = require("../src/sequences/common-presets");
const { SequenceRegistry } = require("../src/sequence-engine/registry");
const {
	TestbenchHarness,
	AssertionError,
	AbortError,
} = require("../src/sequence-engine/harness");
const { SequenceRunner } = require("../src/sequence-engine/runner");
const {
	generateSequenceCertificateWorkbook,
} = require("../src/sequence-engine/exporter");

describe("Action Sequence Engine Test Suite", () => {
	describe("1. Signal Map Resolution", () => {
		test("Resolves stimulus signals (I-00 to I-127) to correct controller & coil", () => {
			const sig0 = resolveSignal("I-00");
			expect(sig0).toEqual({
				tag: "I-00",
				type: "stimulus",
				devId: 1,
				address: 0,
				guiId: "do-1-0",
			});

			const sig15 = resolveSignal("I-15");
			expect(sig15).toEqual({
				tag: "I-15",
				type: "stimulus",
				devId: 1,
				address: 15,
				guiId: "do-1-15",
			});

			const sig16 = resolveSignal("I-16");
			expect(sig16).toEqual({
				tag: "I-16",
				type: "stimulus",
				devId: 2,
				address: 0,
				guiId: "do-2-0",
			});

			const sig80 = resolveSignal("I-80"); // Mode Selection (LOCO-SEL1)
			expect(sig80).toEqual({
				tag: "I-80",
				type: "stimulus",
				devId: 6,
				address: 0,
				guiId: "do-6-0",
			});

			const sig82 = resolveSignal("I-82"); // Aux Converter (LOCO-SEL3)
			expect(sig82).toEqual({
				tag: "I-82",
				type: "stimulus",
				devId: 6,
				address: 2,
				guiId: "do-6-2",
			});

			const sig83 = resolveSignal("I-83"); // DBR Type (LOCO-SEL4)
			expect(sig83).toEqual({
				tag: "I-83",
				type: "stimulus",
				devId: 6,
				address: 3,
				guiId: "do-6-3",
			});
		});

		test("Resolves response signals (O-00 to O-79) to correct controller & discrete input address", () => {
			const o0 = resolveSignal("O-00"); // DJ Coil
			expect(o0).toEqual({
				tag: "O-00",
				type: "response",
				devId: 1,
				address: 23,
				guiId: "di-1-23",
			});

			const o1 = resolveSignal("O-01"); // C118 Contactor
			expect(o1).toEqual({
				tag: "O-01",
				type: "response",
				devId: 1,
				address: 17,
				guiId: "di-1-17",
			});

			const o28 = resolveSignal("O-28"); // LSDJ Red Lamp
			expect(o28).toEqual({
				tag: "O-28",
				type: "response",
				devId: 4,
				address: 21,
				guiId: "di-4-21",
			});
		});

		test("Resolves analog & amplifier control aliases (OHE 110VAC on ao-1-0, EN_AMP_1 on Coil 32)", () => {
			const ohe = resolveSignal("OHE_CATENARY");
			expect(ohe).toEqual({
				tag: "OHE_CATENARY",
				type: "analog-out",
				devId: 1,
				address: 0,
				guiId: "ao-1-0",
				unit: "raw (110V AC)",
			});

			const ao1 = resolveSignal("AO_CH_1");
			expect(ao1.devId).toBe(1);
			expect(ao1.address).toBe(0);
			expect(ao1.guiId).toBe("ao-1-0");

			const enAmp = resolveSignal("EN_AMP_1");
			expect(enAmp).toEqual({
				tag: "EN_AMP_1",
				type: "control",
				devId: 1,
				address: 32,
				guiId: "en_amp-1",
			});

			const enAmpDirect = resolveSignal("en_amp-1");
			expect(enAmpDirect).toEqual({
				tag: "EN_AMP_1",
				type: "control",
				devId: 1,
				address: 32,
				guiId: "en_amp-1",
			});
		});

		test("Throws on invalid signal format", () => {
			expect(() => resolveSignal("INVALID_SIG")).toThrow();
			expect(() => resolveSignal("I-999")).toThrow();
			expect(() => resolveSignal("O-999")).toThrow();
		});

		test("Resolves V2 vs V3 redundant Card 7 pairs and requires explicit hardwareVersion for logical aliases", () => {
			// V2 Annexure VI: I-54 (QLM) <-> I-105, I-48 (BL) <-> I-108
			expect(getRedundantTwins("I-54", "v2")).toEqual(["I-105"]);
			expect(getRedundantTwins("I-48", "v2")).toEqual(["I-108"]);
			expect(REDUNDANT_INPUT_PAIRS.v2["I-65"]).toEqual(["I-111"]);

			// V3 TC 119: I-54 (QLM) <-> I-102, I-48 (BL2) <-> I-96
			expect(getRedundantTwins("I-54", "v3")).toEqual(["I-102"]);
			expect(getRedundantTwins("I-48", "v3")).toEqual(["I-96"]);
			expect(REDUNDANT_INPUT_PAIRS.v3["I-63"]).toEqual(["I-111"]);

			// Shifted logical aliases resolve per selected version and throw if omitted
			expect(() => resolveSignal("ZSMGR")).toThrow("Hardware version");
			expect(resolveSignal("ZSMGR", "v2").tag).toBe("I-57");
			expect(resolveSignal("ZSMGR", "v3").tag).toBe("I-21");
			expect(resolveSignal("DJ_FB", "v2").tag).toBe("I-35");
			expect(resolveSignal("DJ_FB", "v3").tag).toBe("I-60");
			expect(resolveSignal("HMCS_QD", "v2").tag).toBe("I-62");
			expect(resolveSignal("HMCS_QD", "v3").tag).toBe("I-14");
			expect(resolveSignal("QPH", "v2").tag).toBe("I-21");
			expect(resolveSignal("QPH", "v3").tag).toBe("I-57");
			expect(resolveSignal("QVSL1", "v2").tag).toBe("I-22");
			expect(resolveSignal("QVSL1", "v3").tag).toBe("I-58");
			expect(resolveSignal("QVSL2", "v2").tag).toBe("I-25");
			expect(resolveSignal("QVSL2", "v3").tag).toBe("I-59");

			// Bidirectional redundant partner lookup (supports GUI IDs & both directions)
			expect(getRedundantPartners("do-4-6", "v2").map((p) => p.guiId)).toEqual([
				"do-7-9",
			]);
			expect(getRedundantPartners("do-7-9", "v2").map((p) => p.guiId)).toEqual([
				"do-4-6",
			]);
			expect(getRedundantPartners("do-4-6", "v3").map((p) => p.guiId)).toEqual([
				"do-7-6",
			]);
			expect(getRedundantPartners("do-7-6", "v3").map((p) => p.guiId)).toEqual([
				"do-4-6",
			]);
		});

		test("Manual Dashboard default HIGH signals resolve cleanly for V2 and V3 and reject missing version", () => {
			const expectedSignals = [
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
			const expectedGuiIds = [
				"do-2-3",
				"do-2-12",
				"do-2-15",
				"do-4-0",
				"do-4-9",
				"do-4-15",
				"do-6-0",
				"do-7-11",
				"do-7-12",
			];
			expect(getManualDefaultHighSignals("v2")).toEqual(expectedSignals);
			expect(getManualDefaultHighSignals("v3")).toEqual(expectedSignals);
			expect(getManualDefaultHighGuiIds("v2")).toEqual(expectedGuiIds);
			expect(getManualDefaultHighGuiIds("v3")).toEqual(expectedGuiIds);
			expect(() => getManualDefaultHighGuiIds(undefined)).toThrow(
				/Hardware version/,
			);
			expect(() => getManualDefaultHighSignals("v99")).toThrow(
				/Hardware version/,
			);
		});

		test("Resolves dynamic locomotive selection profiles (I-80..I-83) per RDSO TC 119 Part III §2.0", () => {
			expect(DEFAULT_LOCO_TYPE).toBe("WAG-5");
			expect(DEFAULT_AUX_CONVERTER).toBe("ARNO");
			expect(DEFAULT_DBR_TYPE).toBe("Roof-Mounted");
			expect(getLocoSelectionProfiles().map((p) => p.id)).toEqual([
				"WAG-5",
				"WAG-7",
				"WAP-4",
				"WAM-4",
			]);
			expect(getLocoSel3Options().map((o) => [o.id, o.value])).toEqual([
				["ARNO", 0],
				["SIV", 1],
			]);
			expect(getLocoSel4Options().map((o) => [o.id, o.value])).toEqual([
				["Roof-Mounted", 0],
				["Vertical", 1],
			]);
			expect(LOCO_SEL3_OPTIONS.SIV.signal).toBe("I-82");
			expect(LOCO_SEL4_OPTIONS.Vertical.signal).toBe("I-83");

			// Normalizers for LOCO-SEL3 and LOCO-SEL4
			expect(normalizeAuxConverter("siv")).toBe("SIV");
			expect(normalizeAuxConverter(1)).toBe("SIV");
			expect(normalizeAuxConverter(false)).toBe("ARNO");
			expect(normalizeAuxConverter("INVALID")).toBeNull();
			expect(normalizeDbrType("vertical")).toBe("Vertical");
			expect(normalizeDbrType("roof")).toBe("Roof-Mounted");
			expect(normalizeDbrType(1)).toBe("Vertical");
			expect(normalizeDbrType(0)).toBe("Roof-Mounted");
			expect(normalizeDbrType("INVALID")).toBeNull();

			// Default when omitted/empty
			expect(resolveLocoSelection()).toMatchObject({
				id: "WAG-5",
				auxConverter: "ARNO",
				dbrType: "Roof-Mounted",
				locoSel3: "ARNO",
				locoSel4: "Roof-Mounted",
				signals: { "I-80": 1, "I-81": 0, "I-82": 0, "I-83": 0 },
			});
			expect(resolveLocoSelection("")).toMatchObject({
				id: "WAG-5",
				signals: { "I-80": 1, "I-81": 0, "I-82": 0, "I-83": 0 },
			});

			// Explicit locomotive classes + case/hyphen normalization
			expect(resolveLocoSelection("WAG-7").signals).toEqual({
				"I-80": 0,
				"I-81": 0,
				"I-82": 0,
				"I-83": 0,
			});
			expect(resolveLocoSelection("wap4").signals).toEqual({
				"I-80": 0,
				"I-81": 1,
				"I-82": 0,
				"I-83": 0,
			});
			expect(resolveLocoSelection("WAM-4").signals).toEqual({
				"I-80": 1,
				"I-81": 1,
				"I-82": 0,
				"I-83": 0,
			});

			// Equipment config overrides (SIV + Vertical DBR via auxConverter/dbrType and locoSel3/locoSel4)
			expect(
				resolveLocoSelection({
					locoType: "WAP-4",
					auxConverter: "SIV",
					dbrType: "Vertical",
				}),
			).toMatchObject({
				id: "WAP-4",
				auxConverter: "SIV",
				dbrType: "Vertical",
				locoSel3: "SIV",
				locoSel4: "Vertical",
				signals: { "I-80": 0, "I-81": 1, "I-82": 1, "I-83": 1 },
			});

			expect(
				resolveLocoSelection({
					locoType: "WAG-7",
					locoSel3: 1,
					locoSel4: "Roof",
				}),
			).toMatchObject({
				id: "WAG-7",
				auxConverter: "SIV",
				dbrType: "Roof-Mounted",
				signals: { "I-80": 0, "I-81": 0, "I-82": 1, "I-83": 0 },
			});

			// Direct signal override syncs auxConverter & dbrType fields
			expect(
				resolveLocoSelection({
					locoType: "WAM-4",
					signals: { "I-82": 1, "I-83": 1 },
				}),
			).toMatchObject({
				id: "WAM-4",
				auxConverter: "SIV",
				dbrType: "Vertical",
				signals: { "I-80": 1, "I-81": 1, "I-82": 1, "I-83": 1 },
			});

			// Invalid loco type / LOCO-SEL3 / LOCO-SEL4 reject cleanly
			expect(() => resolveLocoSelection("WDP-4D")).toThrow(
				/Unsupported loco type/,
			);
			expect(() =>
				resolveLocoSelection({ locoType: "WAG-5", auxConverter: "STATIC-X" }),
			).toThrow(/Unsupported auxConverter/);
			expect(() =>
				resolveLocoSelection({ locoType: "WAG-5", dbrType: "Underframe" }),
			).toThrow(/Unsupported dbrType/);
		});
	});

	describe("2. Sequence Registry", () => {
		test("Discovers and registers all test sequence modules in src/sequences/", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const list = registry.list();
			expect(list.length).toBeGreaterThanOrEqual(11);

			const ids = list.map((s) => s.id);
			expect(ids).toContain("TS-00"); // Master Suite
			expect(ids).toContain("TC-01"); // Cab Activation
			expect(ids).toContain("TC-02"); // Pantograph
			expect(ids).toContain("TC-03"); // DJ Closing
			expect(ids).toContain("TC-04"); // Staggered Blowers
			expect(ids).toContain("TC-05"); // Notch 1
			expect(ids).toContain("TC-06"); // VCD Normal
			expect(ids).toContain("TC-07"); // DJ Watchdog Negative
			expect(ids).toContain("TC-08"); // Compressor Fault Negative
			expect(ids).toContain("TC-09"); // Blower Q118 Trip Negative
			expect(ids).toContain("TC-10"); // VCD Penalty Negative
		});

		test("Can fetch sequence by ID", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const tc03 = registry.get("TC-03");
			expect(tc03).toBeDefined();
			expect(tc03.name).toContain("DJ Circuit Breaker Closing");
			expect(Array.isArray(tc03.steps)).toBe(true);
		});

		test("getSerializable() returns deep-copied sequence without function properties", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const serialized = registry.getSerializable("TC-01");
			expect(serialized).toBeDefined();
			expect(serialized.id).toBe("TC-01");
			expect(serialized.run).toBeUndefined();
			for (const step of serialized.steps) {
				expect(step.run).toBeUndefined();
				expect(step.action).toBeUndefined();
			}
			expect(registry.getSerializable("NON-EXISTENT")).toBeNull();
		});
	});

	describe("3. Testbench Harness API", () => {
		let written = [];
		let mockCache = {};
		let harness;

		beforeEach(() => {
			written = [];
			mockCache = {};
			harness = new TestbenchHarness({
				directWrite: async (params) => {
					written.push(params);
					// Update mock cache so feedback is available
					const target = resolveSignal(
						params.fc === "writeCoil"
							? `do-${params.unitId}-${params.address}`
							: `ao-${params.unitId}-${params.address}`,
					);
					mockCache[target.guiId] = { processValue: params.value };
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: mockCache,
			});
		});

		test("set() sends correct writeCoil and tracks energized signals", async () => {
			await harness.set("I-00", 1);
			expect(written).toHaveLength(1);
			expect(written[0]).toEqual({
				ip: "127.0.0.1",
				port: 502,
				fc: "writeCoil",
				address: 0,
				value: 1,
				unitId: 1,
			});
			expect(harness.energizedSignals.has("I-00")).toBe(true);

			// Clearing removes from energizedSignals
			await harness.set("I-00", 0);
			expect(harness.energizedSignals.has("I-00")).toBe(false);
		});

		test("pulse() sets signal to 1 and reverts to 0 after duration", async () => {
			await harness.pulse("I-01", 1, 50);
			expect(written).toHaveLength(2);
			expect(written[0].value).toBe(1);
			expect(written[1].value).toBe(0);
		});

		test("expect() resolves successfully when signal matches within timeout", async () => {
			// Pre-populate response signal O-00 (di-1-23)
			mockCache["di-1-23"] = { processValue: 1 };

			const res = await harness.expect("O-00", 1, { within: 500 });
			expect(res.passed).toBe(true);
			expect(res.value).toBe(1);
		});

		test("expect() throws AssertionError on timeout if signal never reaches target", async () => {
			mockCache["di-1-23"] = { processValue: 0 };

			await expect(harness.expect("O-00", 1, { within: 150 })).rejects.toThrow(
				AssertionError,
			);
		});

		test("expectAny() resolves when either O-02 or O-03 reaches target and throws on timeout", async () => {
			// O-03 (di-1-16) energized while O-02 (di-1-22) is 0
			mockCache["di-1-22"] = { processValue: 0 };
			mockCache["di-1-16"] = { processValue: 1 };

			const res = await harness.expectAny(["O-02", "O-03"], 1, { within: 500 });
			expect(res.passed).toBe(true);
			expect(res.matchedSignal).toBe("O-03");

			mockCache["di-1-16"] = { processValue: 0 };
			await expect(
				harness.expectAny(["O-02", "O-03"], 1, { within: 120 }),
			).rejects.toThrow(AssertionError);
		});

		test("teardown() de-energizes analog-out (ao-1-0) BEFORE control (EN_AMP_1) BEFORE digital outputs", async () => {
			await harness.set("I-05", 1);
			await harness.set("EN_AMP_1", 1);
			await harness.set("OHE_CATENARY", 10000);
			expect(harness.energizedSignals.size).toBe(3);

			written = []; // Clear
			await harness.teardown();

			expect(written).toHaveLength(3);
			// 1st: analog-out ao-1-0 -> 0
			expect(written[0]).toMatchObject({
				fc: "writeRegister",
				unitId: 1,
				address: 0,
				value: 0,
			});
			// 2nd: control en_amp-1 (Coil 32) -> 0
			expect(written[1]).toMatchObject({
				fc: "writeCoil",
				unitId: 1,
				address: 32,
				value: 0,
			});
			// 3rd: stimulus I-05 -> 0
			expect(written[2]).toMatchObject({
				fc: "writeCoil",
				unitId: 1,
				address: 5,
				value: 0,
			});
			expect(harness.energizedSignals.size).toBe(0);
		});

		test("teardown() drives all energized signals back to 0", async () => {
			await harness.set("I-00", 1);
			await harness.set("I-05", 1);
			await harness.set("I-48", 1);
			expect(harness.energizedSignals.size).toBe(3);

			written = []; // Clear
			await harness.teardown();

			expect(written).toHaveLength(3);
			for (const w of written) {
				expect(w.value).toBe(0);
			}
			expect(harness.energizedSignals.size).toBe(0);
		});

		test("set() supports device object with custom port and teardown() ignores abort state", async () => {
			let aborted = false;
			const customHarness = new TestbenchHarness({
				directWrite: async (params) => {
					written.push(params);
					return { success: true };
				},
				getDeviceIp: async (devId) => ({
					ip: "127.0.0.1",
					port: 15020 + devId,
					id: devId,
				}),
				latestIndicatorState: mockCache,
				isAborted: () => aborted,
			});

			await customHarness.set("I-00", 1);
			expect(written[0]).toEqual({
				ip: "127.0.0.1",
				port: 15021,
				fc: "writeCoil",
				address: 0,
				value: 1,
				unitId: 1,
			});

			aborted = true;
			written = [];
			await customHarness.teardown();
			expect(written).toHaveLength(1);
			expect(written[0].value).toBe(0);
			expect(customHarness.energizedSignals.size).toBe(0);
		});

		test("mirrors Card 7 redundant inputs for V2 (I-54 <-> I-105) and V3 (I-54 <-> I-102) and tears down both", async () => {
			for (const [version, expectedRdtAddr] of [
				["v2", 9], // I-105 = Board 7 Coil 9
				["v3", 6], // I-102 = Board 7 Coil 6
			]) {
				const writes = [];
				const versionHarness = new TestbenchHarness({
					directWrite: async (params) => {
						writes.push(params);
						return { success: true };
					},
					getDeviceIp: async () => "127.0.0.1",
					latestIndicatorState: {},
					hardwareVersion: version,
				});

				await versionHarness.set("I-54", 1);
				expect(writes).toEqual([
					expect.objectContaining({ unitId: 4, address: 6, value: 1 }),
					expect.objectContaining({
						unitId: 7,
						address: expectedRdtAddr,
						value: 1,
					}),
				]);

				// Single-channel opt-out skips Card 7 mirroring
				writes.length = 0;
				await versionHarness.set("I-54", 0, "Single channel test", {
					mirrorRedundant: false,
				});
				expect(writes).toHaveLength(1);
				expect(writes[0]).toMatchObject({ unitId: 4, address: 6, value: 0 });

				// Teardown still cleans up the remaining energized Card 7 twin
				writes.length = 0;
				await versionHarness.teardown();
				expect(writes).toEqual([
					expect.objectContaining({
						unitId: 7,
						address: expectedRdtAddr,
						value: 0,
					}),
				]);
			}
		});
	});

	describe("4. Sequence Runner Execution", () => {
		test("Runs a multi-step sequence to PASS verdict and executes safe teardown", async () => {
			const mockCache = {};
			const written = [];
			let teardownCalled = false;
			const pollingSwitched = [];

			const runner = new SequenceRunner({
				directWrite: async (params) => {
					written.push(params);
					// Auto-simulate MPCS response: if BP1DJ (do-1-1) is written 1, MPCS turns on O-00 (di-1-23)
					if (
						params.fc === "writeCoil" &&
						params.unitId === 1 &&
						params.address === 1 &&
						params.value === 1
					) {
						mockCache["di-1-23"] = { processValue: 1 };
					}
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: mockCache,
				onSequenceStateChange: (isActive) => pollingSwitched.push(isActive),
				resetAllDesiredStates: async () => {
					teardownCalled = true;
				},
			});

			const testSeq = {
				id: "TEST-01",
				name: "Mock Closing Test",
				type: "positive",
				steps: [
					{
						name: "Step 1: Driver Press BP1DJ",
						run: async (bench) => {
							await bench.set("I-01", 1);
						},
					},
					{
						name: "Step 2: Expect DJ Coil O-00 ON",
						run: async (bench) => {
							await bench.expect("O-00", 1, { within: 500 });
						},
					},
				],
			};

			const result = await runner.start(testSeq, { hardwareVersion: "v2" });
			expect(result.status).toBe("PASS");
			expect(result.passedSteps).toBe(2);
			expect(teardownCalled).toBe(true);
			expect(pollingSwitched).toEqual([true, false]);
		});

		test("Catches assertion failure, stops execution, and marks status FAIL", async () => {
			const mockCache = {};
			let teardownCalled = false;

			const runner = new SequenceRunner({
				directWrite: async () => ({ success: true }),
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: mockCache,
				resetAllDesiredStates: async () => {
					teardownCalled = true;
				},
			});

			const testSeq = {
				id: "TEST-FAIL",
				name: "Mock Failing Test",
				type: "positive",
				steps: [
					{
						name: "Step 1: Expect Non-Existent Signal",
						run: async (bench) => {
							await bench.expect("O-00", 1, { within: 100 });
						},
					},
					{
						name: "Step 2: Should Not Execute",
						run: async () => {
							throw new Error("Should never reach step 2");
						},
					},
				],
			};

			const result = await runner.start(testSeq, { hardwareVersion: "v2" });
			expect(result.status).toBe("FAIL");
			expect(result.passedSteps).toBe(0);
			expect(result.failureReason).toContain("O-00");
			expect(teardownCalled).toBe(true);
		});

		test("Supports abort/emergency stop cleanly", async () => {
			const runner = new SequenceRunner({
				directWrite: async () => ({ success: true }),
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
			});

			const testSeq = {
				id: "TEST-ABORT",
				name: "Mock Long Test",
				type: "positive",
				steps: [
					{
						name: "Step 1: Wait Long Time",
						run: async (bench) => {
							await bench.wait(5000);
						},
					},
				],
			};

			// Start sequence in background and abort 50ms later
			const runPromise = runner.start(testSeq, { hardwareVersion: "v2" });
			setTimeout(() => {
				runner.abort();
			}, 50);

			const result = await runPromise;
			expect(result.status).toBe("ABORTED");
		});

		test("bench.pause() holds execution until runner.resume(), emits pause/resume events, and completes with PASS", async () => {
			const writes = [];
			const events = [];
			const logs = [];
			let teardownResetCalled = false;

			const runner = new SequenceRunner({
				directWrite: async (params) => {
					writes.push(params);
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
				emitToRenderer: (channel, payload) => {
					if (channel === "sequence:log") {
						logs.push(payload.message);
					} else {
						events.push({ channel, payload });
					}
				},
				resetAllDesiredStates: async () => {
					teardownResetCalled = true;
				},
			});

			let reachedPause = null;
			const pausedPromise = new Promise((resolve) => {
				reachedPause = resolve;
			});

			const origEmit = runner.emitToRenderer;
			runner.emitToRenderer = (channel, payload) => {
				origEmit(channel, payload);
				if (channel === "sequence:paused") reachedPause(payload);
			};

			const testSeq = {
				id: "TEST-PAUSE-RESUME",
				name: "Pause & Resume Inspection Sequence",
				type: "positive",
				steps: [
					{
						name: "Step 1: Energize I-00 and pause",
						run: async (bench) => {
							await bench.set("I-00", 1, "Energize before inspection");
							await bench.pause("Verify DJ lamp and contactors");
						},
					},
					{
						name: "Step 2: Energize I-01 after resume",
						run: async (bench) => {
							await bench.set("I-01", 1, "Continue after inspection");
						},
					},
				],
			};

			const runPromise = runner.start(testSeq, { hardwareVersion: "v2" });
			const pausedPayload = await pausedPromise;

			// Verify paused state & payload while held
			expect(pausedPayload).toMatchObject({
				sequenceId: "TEST-PAUSE-RESUME",
				stepIndex: 0,
				stepName: "Step 1: Energize I-00 and pause",
				message: "Verify DJ lamp and contactors",
			});
			expect(runner.getStatus()).toMatchObject({
				state: "RUNNING",
				isRunning: true,
				isPaused: true,
				pauseMessage: "Verify DJ lamp and contactors",
			});
			expect(
				logs.some((m) =>
					m.includes("[Harness] PAUSED: Verify DJ lamp and contactors"),
				),
			).toBe(true);

			// First coil energized & held, second coil has NOT fired yet
			expect(
				writes.some(
					(w) => w.unitId === 1 && w.address === 0 && w.value === 1,
				),
			).toBe(true);
			expect(
				writes.some(
					(w) => w.unitId === 1 && w.address === 1 && w.value === 1,
				),
			).toBe(false);

			// Resume execution
			const resumeRes = runner.resume();
			expect(resumeRes).toEqual({ success: true });

			const result = await runPromise;
			expect(result.status).toBe("PASS");
			expect(result.passedSteps).toBe(2);
			expect(teardownResetCalled).toBe(true);
			expect(runner.getStatus()).toMatchObject({
				state: "FINISHED",
				isRunning: false,
				isPaused: false,
				pauseMessage: null,
			});

			// Resumed event & log emitted
			const resumedEvt = events.find((e) => e.channel === "sequence:resumed");
			expect(resumedEvt).toBeDefined();
			expect(resumedEvt.payload).toMatchObject({
				sequenceId: "TEST-PAUSE-RESUME",
				stepIndex: 0,
				stepName: "Step 1: Energize I-00 and pause",
			});
			expect(logs.some((m) => m.includes("[Harness] RESUMED"))).toBe(true);

			// Second coil fired after resume, and both coils were safely torn down to 0
			expect(
				writes.some(
					(w) => w.unitId === 1 && w.address === 1 && w.value === 1,
				),
			).toBe(true);
			const lastI00 = [...writes]
				.reverse()
				.find((w) => w.unitId === 1 && w.address === 0);
			const lastI01 = [...writes]
				.reverse()
				.find((w) => w.unitId === 1 && w.address === 1);
			expect(lastI00.value).toBe(0);
			expect(lastI01.value).toBe(0);
		});

		test("runner.stop() while paused unblocks cleanly, clears pause state, runs Safe Teardown, and returns ABORTED", async () => {
			const writes = [];
			const events = [];
			let teardownResetCalled = false;

			let onPaused = null;
			const pausedPromise = new Promise((resolve) => {
				onPaused = resolve;
			});

			const runner = new SequenceRunner({
				directWrite: async (params) => {
					writes.push(params);
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
				emitToRenderer: (channel, payload) => {
					events.push({ channel, payload });
					if (channel === "sequence:paused" && onPaused) onPaused(payload);
				},
				resetAllDesiredStates: async () => {
					teardownResetCalled = true;
				},
			});

			const testSeq = {
				id: "TEST-PAUSE-STOP",
				name: "Stop While Paused Sequence",
				type: "positive",
				steps: [
					{
						name: "Step 1: Energize I-00 and pause",
						run: async (bench) => {
							await bench.set("I-00", 1);
							await bench.pause("Hold coil before stop");
						},
					},
					{
						name: "Step 2: Should never execute",
						run: async (bench) => {
							await bench.set("I-01", 1);
						},
					},
				],
			};

			const runPromise = runner.start(testSeq, { hardwareVersion: "v2" });
			await pausedPromise;
			expect(runner.getStatus().isPaused).toBe(true);

			// Abort via stop() while paused
			const stopRes = await runner.stop();
			expect(stopRes).toEqual({ success: true });

			const result = await runPromise;
			expect(result.status).toBe("ABORTED");
			expect(teardownResetCalled).toBe(true);
			expect(runner.getStatus()).toMatchObject({
				state: "ABORTED",
				isRunning: false,
				isPaused: false,
				pauseMessage: null,
			});

			// Second step never ran, first coil was de-energized by Safe Teardown
			expect(writes.some((w) => w.unitId === 1 && w.address === 1)).toBe(false);
			const lastI00 = [...writes]
				.reverse()
				.find((w) => w.unitId === 1 && w.address === 0);
			expect(lastI00.value).toBe(0);
			expect(events.some((e) => e.channel === "sequence:resumed")).toBe(false);
		});

		test("Operator-initiated runner.pause() pauses at next harness checkpoint and resumes cleanly", async () => {
			const writes = [];
			const events = [];

			let onPaused = null;
			const pausedPromise = new Promise((resolve) => {
				onPaused = resolve;
			});

			const runner = new SequenceRunner({
				directWrite: async (params) => {
					writes.push(params);
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
				emitToRenderer: (channel, payload) => {
					events.push({ channel, payload });
					if (channel === "sequence:paused" && onPaused) onPaused(payload);
				},
			});

			const testSeq = {
				id: "TEST-OP-PAUSE",
				name: "Operator Initiated Pause Sequence",
				type: "positive",
				steps: [
					{
						name: "Step 1: Energize I-00 and wait",
						run: async (bench) => {
							await bench.set("I-00", 1);
							await bench.wait(120);
						},
					},
					{
						name: "Step 2: Energize I-01",
						run: async (bench) => {
							await bench.set("I-01", 1);
						},
					},
				],
			};

			const runPromise = runner.start(testSeq, { hardwareVersion: "v2" });

			// Request operator pause shortly after sequence starts
			setTimeout(() => {
				const pauseRes = runner.pause("Operator checkpoint inspection");
				expect(pauseRes).toEqual({ success: true });
			}, 25);

			const pausedPayload = await pausedPromise;
			expect(pausedPayload).toMatchObject({
				sequenceId: "TEST-OP-PAUSE",
				message: "Operator checkpoint inspection",
			});
			expect(runner.getStatus()).toMatchObject({
				isRunning: true,
				isPaused: true,
				pauseMessage: "Operator checkpoint inspection",
			});

			// Step 2 (I-01) must NOT have executed yet
			expect(
				writes.some(
					(w) => w.unitId === 1 && w.address === 1 && w.value === 1,
				),
			).toBe(false);

			// Resume and finish cleanly
			expect(runner.resume()).toEqual({ success: true });
			const result = await runPromise;
			expect(result.status).toBe("PASS");
			expect(result.passedSteps).toBe(2);
			expect(
				writes.some(
					(w) => w.unitId === 1 && w.address === 1 && w.value === 1,
				),
			).toBe(true);
			expect(events.some((e) => e.channel === "sequence:resumed")).toBe(true);
			// Safe teardown cleared both signals
			expect(
				[...writes].reverse().find((w) => w.unitId === 1 && w.address === 0)
					.value,
			).toBe(0);
			expect(
				[...writes].reverse().find((w) => w.unitId === 1 && w.address === 1)
					.value,
			).toBe(0);
		});

		test("TestbenchHarness.pause() throws AbortError immediately when already aborted and teardown() never blocks on pending pause", async () => {
			const writes = [];
			const harness = new TestbenchHarness({
				directWrite: async (params) => {
					writes.push(params);
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
			});

			await harness.set("I-00", 1);
			harness.requestPause("Pending pause before teardown");
			await harness.teardown();
			expect(writes[writes.length - 1]).toMatchObject({
				unitId: 1,
				address: 0,
				value: 0,
			});

			harness.abort();
			await expect(harness.pause("Should abort immediately")).rejects.toThrow(
				AbortError,
			);
		});

		test("Rejects start() when hardwareVersion is not explicitly provided", async () => {
			const runner = new SequenceRunner({
				directWrite: async () => ({ success: true }),
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
			});
			await expect(
				runner.start({ id: "TEST-NO-VER", name: "No Version", steps: [] }),
			).rejects.toThrow(
				"Hardware version ('v2' or 'v3') must be explicitly selected",
			);
		});

		test("Runs TC-01 under both V2 and V3 and writes exact versioned ZSMGR & Card 7 coils", async () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();
			const tc01 = registry.get("TC-01");

			for (const [version, expectedZsmgr, expectedQlmRdt, expectedBlRdt] of [
				[
					"v2",
					{ unitId: 4, address: 9 },
					{ unitId: 7, address: 9 },
					{ unitId: 7, address: 12 },
				],
				[
					"v3",
					{ unitId: 2, address: 5 },
					{ unitId: 7, address: 6 },
					{ unitId: 7, address: 0 },
				],
			]) {
				const writes = [];
				const mockCache = { "di-4-21": { processValue: 1 } }; // O-28 LSDJ active
				const runner = new SequenceRunner({
					directWrite: async (params) => {
						writes.push(params);
						return { success: true };
					},
					getDeviceIp: async () => "127.0.0.1",
					latestIndicatorState: mockCache,
				});

				const res = await runner.start(tc01, { hardwareVersion: version });
				expect(res.status).toBe("PASS");

				// Verify ZSMGR wrote to I-57 (v2) vs I-21 (v3)
				expect(writes).toContainEqual(
					expect.objectContaining({ ...expectedZsmgr, value: 1 }),
				);
				// Verify QLM (I-54) mirrored to I-105 (v2) vs I-102 (v3)
				expect(writes).toContainEqual(
					expect.objectContaining({ ...expectedQlmRdt, value: 1 }),
				);
				// Verify BL (I-48) mirrored to I-108 (v2) vs I-96 (v3)
				expect(writes).toContainEqual(
					expect.objectContaining({ ...expectedBlRdt, value: 1 }),
				);
			}
		});

		test("Dynamically conditions I-80..I-83 loco selection signals (LOCO-SEL1..4) in sequences", async () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();
			const tc01 = registry.get("TC-01");

			for (const [
				locoType,
				auxConverter,
				dbrType,
				expectedI80,
				expectedI81,
				expectedI82,
				expectedI83,
			] of [
				["WAG-5", "ARNO", "Roof-Mounted", 1, 0, 0, 0],
				["WAG-7", "SIV", "Roof-Mounted", 0, 0, 1, 0],
				["WAP-4", "ARNO", "Vertical", 0, 1, 0, 1],
				["WAM-4", "SIV", "Vertical", 1, 1, 1, 1],
			]) {
				const writes = [];
				const mockCache = { "di-4-21": { processValue: 1 } }; // O-28 LSDJ active
				const runner = new SequenceRunner({
					directWrite: async (params) => {
						writes.push(params);
						return { success: true };
					},
					getDeviceIp: async () => "127.0.0.1",
					latestIndicatorState: mockCache,
				});

				const res = await runner.start(tc01, {
					hardwareVersion: "v2",
					locoType,
					auxConverter,
					dbrType,
				});
				expect(res.status).toBe("PASS");
				expect(res.locoType).toBe(locoType);
				expect(res.auxConverter).toBe(auxConverter);
				expect(res.dbrType).toBe(dbrType);

				// First writes to I-80..I-83 (Board 6, Coils 0..3) must match selected loco + LOCO-SEL3/4
				const firstI80 = writes.find(
					(w) => w.fc === "writeCoil" && w.unitId === 6 && w.address === 0,
				);
				const firstI81 = writes.find(
					(w) => w.fc === "writeCoil" && w.unitId === 6 && w.address === 1,
				);
				const firstI82 = writes.find(
					(w) => w.fc === "writeCoil" && w.unitId === 6 && w.address === 2,
				);
				const firstI83 = writes.find(
					(w) => w.fc === "writeCoil" && w.unitId === 6 && w.address === 3,
				);
				expect(firstI80).toMatchObject({ value: expectedI80 });
				expect(firstI81).toMatchObject({ value: expectedI81 });
				expect(firstI82).toMatchObject({ value: expectedI82 });
				expect(firstI83).toMatchObject({ value: expectedI83 });

				// Safe teardown must leave I-80..I-83 at 0
				for (const addr of [0, 1, 2, 3]) {
					const lastWrite = [...writes]
						.reverse()
						.find(
							(w) =>
								w.fc === "writeCoil" && w.unitId === 6 && w.address === addr,
						);
					expect(lastWrite.value).toBe(0);
				}
			}

			// Partial override in applyLocoSelection preserves harness locoType while overriding LOCO-SEL3/4
			const partialWrites = [];
			const partialHarness = new TestbenchHarness({
				directWrite: async (params) => {
					partialWrites.push(params);
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
				hardwareVersion: "v2",
				locoType: "WAP-4",
			});
			const applied = await applyLocoSelection(partialHarness, {
				auxConverter: "SIV",
				dbrType: "Vertical",
			});
			expect(applied).toMatchObject({
				id: "WAP-4",
				auxConverter: "SIV",
				dbrType: "Vertical",
				signals: { "I-80": 0, "I-81": 1, "I-82": 1, "I-83": 1 },
			});
			expect(partialWrites.map((w) => [w.unitId, w.address, w.value])).toEqual([
				[6, 0, 0],
				[6, 1, 1],
				[6, 2, 1],
				[6, 3, 1],
			]);

			// Unsupported locoType / auxConverter / dbrType should reject before running
			const runner = new SequenceRunner({
				directWrite: async () => ({ success: true }),
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: {},
			});
			await expect(
				runner.start(tc01, { hardwareVersion: "v2", locoType: "INVALID-LOCO" }),
			).rejects.toThrow(/Unsupported loco type/);
			await expect(
				runner.start(tc01, {
					hardwareVersion: "v2",
					locoType: "WAG-5",
					auxConverter: "BAD-AUX",
				}),
			).rejects.toThrow(/Unsupported auxConverter/);
			await expect(
				runner.start(tc01, {
					hardwareVersion: "v2",
					locoType: "WAG-5",
					dbrType: "BAD-DBR",
				}),
			).rejects.toThrow(/Unsupported dbrType/);
		});

		test("Executes all 11 sequences (TS-00 and TC-01..TC-10) to PASS against reactive MPCS state machine", async () => {
			const { ModbusSimulatorCluster } = require("./mpcs-8board-simulator");
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			// Create in-memory cluster (10 boards so O-77/O-79 VCD sequences are covered too) without opening TCP sockets
			const cluster = new ModbusSimulatorCluster(16601, 10);
			cluster.expectedRedundantVersion = "v2";
			const mockCache = {};

			const syncOutputsToCache = () => {
				for (const [boardId, board] of cluster.boards.entries()) {
					for (let addr = 16; addr < 24; addr++) {
						mockCache[`di-${boardId}-${addr}`] = {
							processValue: board.discreteInputs[addr] ? 1 : 0,
						};
					}
				}
			};
			const origSetOut = cluster._setMpcsOutput.bind(cluster);
			cluster._setMpcsOutput = (outNum, val) => {
				origSetOut(outNum, val);
				syncOutputsToCache();
			};

			const runner = new SequenceRunner({
				directWrite: async ({ fc, address, value, unitId }) => {
					const board = cluster.getBoard(unitId);
					if (fc === "writeCoil") {
						await board.vector.setCoil(address, value, unitId);
					} else if (fc === "writeRegister") {
						await board.vector.setRegister(address, value, unitId);
					}
					syncOutputsToCache();
					return { success: true };
				},
				getDeviceIp: async () => "127.0.0.1",
				latestIndicatorState: mockCache,
			});

			// Speed up both Date.now() and setTimeout() consistently by 10x so TestbenchHarness.wait
			// and simulator reactive timers (DJ watchdog, Q118, VCD) stay 100% synchronized.
			const origNow = Date.now.bind(Date);
			const baseReal = origNow();
			const origSetTimeout = global.setTimeout;
			const speedFactor = 10;
			const dateSpy = jest
				.spyOn(Date, "now")
				.mockImplementation(
					() => baseReal + (origNow() - baseReal) * speedFactor,
				);
			const fastSpy = jest
				.spyOn(global, "setTimeout")
				.mockImplementation((fn, ms, ...args) => {
					const scaled =
						typeof ms === "number" && ms >= 20
							? Math.max(2, Math.floor(ms / speedFactor))
							: ms;
					return origSetTimeout(fn, scaled, ...args);
				});

			try {
				const allIds = [
					"TC-01",
					"TC-02",
					"TC-03",
					"TC-04",
					"TC-05",
					"TC-06",
					"TC-07",
					"TC-08",
					"TC-09",
					"TC-10",
					"TS-00",
				];
				// Sequences with operator inspection pauses (e.g. TC-03 step 5) must be
				// auto-resumed here, since no operator is present in the unit run.
				const origEmitAll = runner.emitToRenderer;
				runner.emitToRenderer = (channel, payload) => {
					origEmitAll(channel, payload);
					if (channel === "sequence:paused") {
						setImmediate(() => runner.resume());
					}
				};
				for (const id of allIds) {
					const seq = registry.get(id);
					const res = await runner.start(seq, { hardwareVersion: "v2" });
					expect(res.status).toBe("PASS");
				}
			} finally {
				dateSpy.mockRestore();
				fastSpy.mockRestore();
				cluster._clearMpcsTimers();
			}
		}, 90000);
	});

	describe("5. Excel Test Certificate Exporter", () => {
		test("Generates valid two-sheet workbook conforming to ADR 0002 & ADR 0003", async () => {
			const mockRun = {
				id: 42,
				sequence_id: "TC-03",
				sequence_name: "DJ Circuit Breaker Closing",
				test_type: "positive",
				status: "PASS",
				started_at: "2026-10-24T04:00:00.000Z",
				duration_ms: 7850,
				total_steps: 7,
				passed_steps: 7,
				metadata: {
					mpcs_serial_number: "MPCS-8891-MEDHA",
					loco_number: "LOCO-23145",
					tested_by: "S. Sharma",
					tester_id: "TECH-884",
				},
				step_details: [
					{
						stepIndex: 0,
						name: "Step 1: Baseline Presets",
						status: "PASS",
						durationMs: 450,
					},
					{
						stepIndex: 1,
						name: "Step 2: BLDJ Switch ON",
						status: "PASS",
						durationMs: 120,
					},
					{
						stepIndex: 2,
						name: "Step 3: Verify C118 Contactor",
						status: "PASS",
						durationMs: 80,
					},
					{
						stepIndex: 3,
						name: "Step 4: BP1DJ Pulse",
						status: "PASS",
						durationMs: 2010,
					},
					{
						stepIndex: 4,
						name: "Step 5: Verify DJ Coil",
						status: "PASS",
						durationMs: 140,
					},
					{
						stepIndex: 5,
						name: "Step 6: Inject Feedback",
						status: "PASS",
						durationMs: 50,
					},
					{
						stepIndex: 6,
						name: "Step 7: Verify LSDJ OFF",
						status: "PASS",
						durationMs: 250,
					},
				],
			};

			const workbook = await generateSequenceCertificateWorkbook(mockRun);
			expect(workbook.worksheets).toHaveLength(2);

			const certSheet = workbook.getWorksheet("Certificate");
			expect(certSheet).toBeDefined();
			expect(certSheet.getCell("A1").value).toContain(
				"AUTOMATED TEST CERTIFICATE",
			);
			expect(certSheet.getCell("B2").value).toContain("Electric Locomotive");
			// Row 3 is the new "MPCS Spec" row (N/A for legacy metadata without hardware_version),
			// which shifts serial to row 4 and verdict to row 13.
			expect(certSheet.getCell("A3").value).toBe("MPCS Spec");
			expect(certSheet.getCell("B3").value).toBe("N/A");
			expect(certSheet.getCell("B4").value).toBe("MPCS-8891-MEDHA");
			expect(certSheet.getCell("B13").value).toBe("PASS");

			const auditSheet = workbook.getWorksheet("Step Details");
			expect(auditSheet).toBeDefined();
			expect(auditSheet.rowCount).toBe(8); // Header + 7 steps

			// Verify dynamic loco_type appears in Locomotive Model row when present
			const wap4Workbook = await generateSequenceCertificateWorkbook({
				...mockRun,
				metadata: { ...mockRun.metadata, loco_type: "WAP-4" },
			});
			expect(wap4Workbook.getWorksheet("Certificate").getCell("B2").value).toBe(
				"WAP-4 Electric Locomotive",
			);

			// Verify LOCO-SEL3 (aux_converter) & LOCO-SEL4 (dbr_type) appear when present
			const sivVertWorkbook = await generateSequenceCertificateWorkbook({
				...mockRun,
				metadata: {
					...mockRun.metadata,
					loco_type: "WAP-4",
					aux_converter: "SIV",
					dbr_type: "Vertical",
				},
			});
			expect(
				sivVertWorkbook.getWorksheet("Certificate").getCell("B2").value,
			).toBe("WAP-4 Electric Locomotive (SIV, Vertical DBR)");
		});
	});

	describe("6. Custom Sequence File Loading & Execution", () => {
		let tmpDir;

		beforeEach(() => {
			tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mpcs-custom-seq-"));
		});

		afterEach(() => {
			if (tmpDir && fs.existsSync(tmpDir)) {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			}
		});

		test("Loads, validates, preserves across loadAll(), reloads edits, and removes custom .js sequence files", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();
			const builtInCount = registry.list().length;

			const customFile = path.join(tmpDir, "custom_sequence.js");
			fs.writeFileSync(
				customFile,
				`module.exports = {
					id: "CUSTOM-01",
					name: "Custom Diagnostic Check",
					description: "Verifies custom sequence loading",
					steps: [
						{
							name: "Step 1: Energize I-00",
							run: async (bench) => {
								await bench.set("I-00", 1);
							},
						},
					],
				};`,
				"utf8",
			);

			const loaded = registry.loadCustomFile(customFile);
			expect(loaded).toMatchObject({
				id: "CUSTOM-01",
				name: "Custom Diagnostic Check",
				type: "positive",
				category: "Custom Sequences",
				stepCount: 1,
				isCustom: true,
				customFilePath: path.resolve(customFile),
				fileName: "custom_sequence.js",
			});

			// Available alongside built-in sequences
			expect(registry.list().length).toBe(builtInCount + 1);
			expect(registry.get("CUSTOM-01")).toBeDefined();
			expect(registry.get("TC-01")).toBeDefined();

			// Serializable copy omits functions while preserving custom metadata
			const serializable = registry.getSerializable("CUSTOM-01");
			expect(serializable.isCustom).toBe(true);
			expect(serializable.customFilePath).toBe(path.resolve(customFile));
			expect(serializable.steps[0].run).toBeUndefined();

			// Survives loadAll() refresh
			registry.loadAll();
			expect(registry.get("CUSTOM-01")).toBeDefined();
			expect(registry.list().length).toBe(builtInCount + 1);

			// Reloads updated file fresh from disk (require cache busted)
			fs.writeFileSync(
				customFile,
				`module.exports = {
					id: "CUSTOM-01",
					name: "Custom Diagnostic Check v2",
					steps: [
						{ name: "Step A", run: async () => {} },
						{ name: "Step B", run: async () => {} },
					],
				};`,
				"utf8",
			);
			const reloaded = registry.loadCustomFile(customFile);
			expect(reloaded.name).toBe("Custom Diagnostic Check v2");
			expect(reloaded.stepCount).toBe(2);

			// Can be removed cleanly
			expect(registry.removeCustomSequence("CUSTOM-01")).toBe(true);
			expect(registry.get("CUSTOM-01")).toBeUndefined();
			expect(registry.removeCustomSequence("CUSTOM-01")).toBe(false);
		});

		test("Supports custom sequences with a top-level run(bench) function", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const customFile = path.join(tmpDir, "top_level_run.js");
			fs.writeFileSync(
				customFile,
				`module.exports = {
					id: "CUSTOM-RUN-01",
					name: "Top-level Run Sequence",
					run: async (bench) => {
						await bench.set("I-00", 1);
					},
				};`,
				"utf8",
			);

			const loaded = registry.loadCustomFile(customFile);
			expect(loaded.id).toBe("CUSTOM-RUN-01");
			expect(loaded.stepCount).toBe(1);
			expect(typeof registry.get("CUSTOM-RUN-01").run).toBe("function");
		});

		test("Rejects invalid custom sequence files and built-in ID collisions", () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			// Missing / invalid path / wrong extension
			expect(() => registry.loadCustomFile("")).toThrow(/valid sequence file/i);
			expect(() =>
				registry.loadCustomFile(path.join(tmpDir, "missing.js")),
			).toThrow(/not found/i);

			const txtFile = path.join(tmpDir, "not_js.txt");
			fs.writeFileSync(txtFile, "module.exports = {};", "utf8");
			expect(() => registry.loadCustomFile(txtFile)).toThrow(/\.js extension/i);

			// Syntax error
			const syntaxErrFile = path.join(tmpDir, "syntax_err.js");
			fs.writeFileSync(syntaxErrFile, "module.exports = { id: ;", "utf8");
			expect(() => registry.loadCustomFile(syntaxErrFile)).toThrow(
				/Failed to load custom sequence/i,
			);

			// Non-object export
			const nonObjFile = path.join(tmpDir, "non_obj.js");
			fs.writeFileSync(nonObjFile, 'module.exports = "invalid";', "utf8");
			expect(() => registry.loadCustomFile(nonObjFile)).toThrow(
				/export a sequence definition object/i,
			);

			// Missing id
			const noIdFile = path.join(tmpDir, "no_id.js");
			fs.writeFileSync(
				noIdFile,
				`module.exports = { name: "No ID", run: async () => {} };`,
				"utf8",
			);
			expect(() => registry.loadCustomFile(noIdFile)).toThrow(
				/non-empty string "id"/i,
			);

			// Empty steps array
			const emptyStepsFile = path.join(tmpDir, "empty_steps.js");
			fs.writeFileSync(
				emptyStepsFile,
				`module.exports = { id: "C-EMPTY", name: "Empty", steps: [] };`,
				"utf8",
			);
			expect(() => registry.loadCustomFile(emptyStepsFile)).toThrow(
				/non-empty "steps" array/i,
			);

			// Step missing run/fn
			const badStepFile = path.join(tmpDir, "bad_step.js");
			fs.writeFileSync(
				badStepFile,
				`module.exports = { id: "C-BADSTEP", name: "Bad Step", steps: [{ name: "No fn" }] };`,
				"utf8",
			);
			expect(() => registry.loadCustomFile(badStepFile)).toThrow(
				/executable run\(bench\) function/i,
			);

			// Missing both steps and run
			const noExecFile = path.join(tmpDir, "no_exec.js");
			fs.writeFileSync(
				noExecFile,
				`module.exports = { id: "C-NOEXEC", name: "No Exec" };`,
				"utf8",
			);
			expect(() => registry.loadCustomFile(noExecFile)).toThrow(
				/non-empty "steps" array or a top-level "run\(bench\)"/i,
			);

			// Built-in ID collision
			const collisionFile = path.join(tmpDir, "collision.js");
			fs.writeFileSync(
				collisionFile,
				`module.exports = { id: "TC-01", name: "Collision", steps: [{ name: "S1", run: async () => {} }] };`,
				"utf8",
			);
			expect(() => registry.loadCustomFile(collisionFile)).toThrow(
				/conflicts with a built-in sequence/i,
			);
		});

		test("Executes a dynamically loaded custom sequence via SequenceRunner and tears down safely", async () => {
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const customFile = path.join(tmpDir, "exec_custom.js");
			fs.writeFileSync(
				customFile,
				`module.exports = {
					id: "CUSTOM-EXEC-01",
					name: "Custom Executable Sequence",
					type: "positive",
					steps: [
						{
							name: "Step 1: Set I-01 HIGH",
							run: async (bench) => {
								await bench.set("I-01", 1, "Custom stimulus I-01");
							},
						},
						{
							name: "Step 2: Verify O-00 HIGH",
							run: async (bench) => {
								await bench.expect("O-00", 1, { within: 500 });
							},
						},
					],
				};`,
				"utf8",
			);

			registry.loadCustomFile(customFile);
			const seq = registry.get("CUSTOM-EXEC-01");
			expect(seq).toBeDefined();

			const writes = [];
			const mockCache = {};
			const runner = new SequenceRunner({
				directWrite: async (params) => {
					writes.push(params);
					if (params.unitId === 1 && params.address === 1 && params.value === 1) {
						mockCache["di-1-23"] = { processValue: 1 }; // O-00
					}
					return { success: true };
				},
				getDeviceIp: async () => ({ ip: "127.0.0.1", port: 502 }),
				latestIndicatorState: mockCache,
			});

			const result = await runner.start(seq, { hardwareVersion: "v2" });
			expect(result.status).toBe("PASS");
			expect(result.sequenceId).toBe("CUSTOM-EXEC-01");
			expect(result.passedSteps).toBe(2);
			expect(
				writes.some(
					(w) => w.fc === "writeCoil" && w.unitId === 1 && w.address === 1 && w.value === 1,
				),
			).toBe(true);
			// Safe teardown cleared I-01 back to 0
			expect(
				writes.some(
					(w) => w.fc === "writeCoil" && w.unitId === 1 && w.address === 1 && w.value === 0,
				),
			).toBe(true);
		});

		test("Loads, validates, and executes sample custom sequence dj-close.js on V2 and V3", async () => {
			const { ModbusSimulatorCluster } = require("./mpcs-8board-simulator");
			const registry = new SequenceRegistry(
				path.join(__dirname, "..", "src", "sequences"),
			);
			registry.loadAll();

			const sampleFile = path.join(__dirname, "fixtures", "dj-close.js");
			const summary = registry.loadCustomFile(sampleFile);
			expect(summary).toMatchObject({
				id: "CUSTOM-DJ-CLOSE",
				type: "positive",
				category: "Custom Sequences",
				stepCount: 1,
				isCustom: true,
				fileName: "dj-close.js",
				customFilePath: path.resolve(sampleFile),
			});

			const seq = registry.get("CUSTOM-DJ-CLOSE");
			expect(seq).toBeDefined();

			for (const hwVer of ["v2", "v3"]) {
				const cluster = new ModbusSimulatorCluster(15700, 10);
				cluster.expectedRedundantVersion = hwVer;
				const mockCache = {};
				const writeTrace = [];

				const syncOutputsToCache = () => {
					for (const [boardId, board] of cluster.boards.entries()) {
						for (let addr = 16; addr < 24; addr++) {
							mockCache[`di-${boardId}-${addr}`] = {
								processValue: board.discreteInputs[addr] ? 1 : 0,
							};
						}
					}
				};
				const origSetOut = cluster._setMpcsOutput.bind(cluster);
				cluster._setMpcsOutput = (outNum, val) => {
					origSetOut(outNum, val);
					syncOutputsToCache();
				};

				const runner = new SequenceRunner({
					directWrite: async ({ fc, address, value, unitId }) => {
						writeTrace.push({ fc, unitId, address, value });
						const board = cluster.getBoard(unitId);
						if (fc === "writeCoil") {
							await board.vector.setCoil(address, value, unitId);
						} else if (fc === "writeRegister") {
							await board.vector.setRegister(address, value, unitId);
						}
						syncOutputsToCache();
						return { success: true };
					},
					getDeviceIp: async () => "127.0.0.1",
					latestIndicatorState: mockCache,
				});

				try {
					const result = await runner.start(seq, {
						hardwareVersion: hwVer,
						locoType: "WAG-5",
					});
					expect(result.status).toBe("PASS");
					expect(result.sequenceId).toBe("CUSTOM-DJ-CLOSE");
					expect(result.totalSteps).toBe(1);
					expect(result.passedSteps).toBe(1);
					expect(result.failureReason).toBeNull();

					// Verify BLRDJ (I-01) is asserted before closing feedbacks and held HIGH
					// until after I-63=0 and DJ_FB=1 are established (matching TC-03 steps 3 & 4)
					const blrdjTarget = resolveSignal("I-01", hwVer);
					const c118NcTarget = resolveSignal("I-63", hwVer);
					const djFbTarget = resolveSignal("DJ_FB", hwVer);
					const blrdjOnIdx = writeTrace.findIndex(
						(w) =>
							w.fc === "writeCoil" &&
							w.unitId === blrdjTarget.devId &&
							w.address === blrdjTarget.address &&
							w.value === 1,
					);
					const c118OpenIdx = writeTrace.findIndex(
						(w, idx) =>
							idx > blrdjOnIdx &&
							w.fc === "writeCoil" &&
							w.unitId === c118NcTarget.devId &&
							w.address === c118NcTarget.address &&
							w.value === 0,
					);
					const djFbOnIdx = writeTrace.findIndex(
						(w, idx) =>
							idx > blrdjOnIdx &&
							w.fc === "writeCoil" &&
							w.unitId === djFbTarget.devId &&
							w.address === djFbTarget.address &&
							w.value === 1,
					);
					const blrdjOffIdx = writeTrace.findIndex(
						(w, idx) =>
							idx > blrdjOnIdx &&
							w.fc === "writeCoil" &&
							w.unitId === blrdjTarget.devId &&
							w.address === blrdjTarget.address &&
							w.value === 0,
					);
					expect(blrdjOnIdx).toBeGreaterThan(-1);
					expect(c118OpenIdx).toBeGreaterThan(blrdjOnIdx);
					expect(djFbOnIdx).toBeGreaterThan(blrdjOnIdx);
					expect(blrdjOffIdx).toBeGreaterThan(c118OpenIdx);
					expect(blrdjOffIdx).toBeGreaterThan(djFbOnIdx);

					// Safe teardown returned analog, amp enable, and stimulus outputs to 0
					expect(cluster.getHoldingRegister(1, 0)).toBe(0);
					expect(cluster.getCoil(1, 32)).toBe(false);
					expect(cluster.getCoil(1, 0)).toBe(false);
				} finally {
					cluster._clearMpcsTimers();
				}
			}
		}, 25000);
	});
});
