/**
 * TC-03: Arno Converter Starting & DJ Circuit Breaker Closing (Positive)
 * Source: CAMTECH §13.0 (O0/O4 & O1) & On-Floor V2 Technician Procedure
 */

const { applyPreBootPresets, enableOheAfterVept } = require("./common-presets");

module.exports = {
	id: "TC-03",
	name: "DJ Circuit Breaker Closing & Arno Synchronization",
	type: "positive",
	category: "Operational Sequences",
	description:
		"Arms BLDJ, asserts BLRDJ (I-01) to energize DJ (O-00) & C118 (O-01), delivers DJ_FB=1 & I-63=0 within the 2.0s closing window, then verifies C118 release and LSDJ extinguished.",
	estimatedDurationMs: 7000,
	steps: [
		{
			name: "1. Baseline Preconditions: Cab Active, Panto UP & HV Established",
			run: async (bench) => {
				await applyPreBootPresets(bench);
				await bench.set("I-48", 1, "BL Key = High");
				await bench.set("I-72", 1, "BL1 (Cab-1) = High");
				await bench.set("I-05", 1, "ZPT1_2: Pantograph 1 UP");
				await enableOheAfterVept(bench);
				await bench.set(
					"AUX_WINDING",
					10000,
					"Aux Winding (AO-CH-3 / ao-3-0) = max (10000)",
				);
				await bench.wait(500);
			},
		},
		{
			name: "2. Arm DJ Control Circuit via BLDJ (Before DJ-Close State)",
			run: async (bench) => {
				await bench.set("I-00", 1, "BLDJ Switch ON");
			},
		},
		{
			name: "3. Assert BLRDJ (I-01) & Verify DJ (O-00) + C118 (O-01) Energize",
			run: async (bench) => {
				// Non-blocking assert so closing feedbacks arrive well within the 2.0s window
				await bench.set("I-01", 1, "BLRDJ Closing Command asserted");
				await bench.expect("O-00", 1, {
					within: 2000,
					desc: "O-00 (DJ Coil) energized",
				});
				await bench.expect("O-01", 0, {
					within: 2000,
					desc: "O-01 (C118 Starting Contactor) energized (active-low = 0)",
				});
			},
		},
		{
			name: "4. Inject DJ_FB=1 & C118 N/C=0 (< 2.0s), Release BLRDJ & Bring Up Arno",
			run: async (bench) => {
				await bench.set(
					"I-63",
					0,
					"I-63 (C118 N/C): Opened while C118 starting contactor is closed (<2.0s)",
				);

				// Within 2.0s of DJ/C118 coil pickup: DJ closes (I-35/I-60=1) and C118 N/C opens (I-63=0)
				await bench.set(
					"DJ_FB",
					1,
					"DJ_FB (I-35 V2 / I-60 V3): Main breaker auxiliary contact closed (<2.0s)",
				);

				await bench.wait(5000);

				await bench.set("I-01", 0, "BLRDJ Closing Command released");
				await bench.set(
					"I-71",
					1,
					"I-71 (CHBA): Auxiliary battery charger healthy",
				);
				await bench.set(
					"I-64",
					1,
					"I-64",
				);
				await bench.set(
					"I-18",
					1,
					"I-18 (C101_3 FB): Compressor contactor closed",
				);
				await bench.set(
					"ARNO_BUS",
					10000,
					"Arno Converter 3-Phase Bus (AO-CH-4 / ao-4-0) = max (10000)",
				);
			},
		},
		{
			name: "5. Verify C118 De-energized, Restore I-63=1 & Verify Red LSDJ Extinguished",
			run: async (bench) => {
				// MPCS automatically de-energizes starting contactor O-01 (active-low -> returns to 1) once Arno reaches speed
				await bench.expect("O-01", 1, {
					within: 3000,
					desc: "O-01 (C118) de-energized (active-low = 1, Arno accelerated)",
				});
				// C118 physically opens -> its N/C auxiliary contact I-63 returns HIGH
				await bench.set(
					"I-63",
					1,
					"I-63 (C118 N/C): Returned HIGH after C118 starting contactor opened",
				);
				await bench.expect("O-28", 0, {
					within: 3000,
					desc: "O-28 (LSDJ) extinguished (DJ Closed & Sustained)",
				});
			},
		},
	],
};
