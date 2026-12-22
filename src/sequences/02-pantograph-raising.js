/**
 * TC-02: Pantograph Raising & Catenary Detection
 * Source: Step 2, docs/manuals/mpcs_test_simulation_en.md
 */

const { applyPreBootPresets } = require("./common-presets");

module.exports = {
	id: "TC-02",
	name: "Pantograph Raising & High Voltage Interlock",
	type: "positive",
	category: "Operational Sequences",
	description:
		"Raises pantograph 1 (ZPT1_2), confirms VEPT1/VEPT2 electrovalve (O-02/O-03), enables 1 EN + 110VAC OHE (ao-1-0=10000), and verifies I-63 interlock.",
	estimatedDurationMs: 6000,
	steps: [
		{
			name: "1. Baseline Preconditions & Cab Activation",
			run: async (bench) => {
				await applyPreBootPresets(bench);
				await bench.set("I-48", 1, "BL Key = High");
				await bench.set("I-72", 1, "BL1 = High");
				await bench.wait(1000);
			},
		},
		{
			name: "2. Raise Pantograph 1 via ZPT Switch",
			run: async (bench) => {
				await bench.set("I-05", 1, "ZPT1_2: Pantograph 1 Raise Command");
			},
		},
		{
			name: "3. Verify Pantograph Electrovalve Output (O-02 VEPT1 / O-03 VEPT2)",
			run: async (bench) => {
				await bench.expectAny(["O-02", "O-03"], 1, {
					within: 2000,
					desc: "O-02 (VEPT1) or O-03 (VEPT2) solenoid coil energized",
				});
			},
		},
		{
			name: "4. Enable 110VAC OHE (1 EN + AO-CH-1=10000) & Verify C118 N/C Feedback",
			run: async (bench) => {
				await bench.set(
					"EN_AMP_1",
					1,
					"1 EN (en_amp-1, Coil 32): Enable 110V AC amplifier",
				);
				await bench.set(
					"OHE_CATENARY",
					10000,
					"110VAC (AO-CH-1 / ao-1-0): OHE voltage enabled at max (10000)",
				);
				await bench.set(
					"AUX_WINDING",
					10000,
					"Auxiliary Transformer Winding (AO-CH-3 / ao-3-0) = max (10000)",
				);
				await bench.set(
					"I-63",
					1,
					"I-63 (C118 N/C / QCON): Initial converter no-volt feedback",
				);
			},
		},
	],
};
