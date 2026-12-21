/**
 * TC-07: DJ Feedback Watchdog Trip (Negative / Safety Test)
 * Source: Step 5 Watchdog, docs/manuals/mpcs_test_simulation_en.md
 */

const { prepareBeforeDjClose } = require("./common-presets");

module.exports = {
	id: "TC-07",
	name: "DJ Closing Watchdog Trip on Missing Feedback (Negative Test)",
	type: "negative",
	category: "Fault Injection & Safety",
	description:
		"Deliberately withholds DJ_FB (I-35 V2 / I-60 V3) during closing to verify that MPCS auto-trips within the mandatory closing watchdog limit.",
	estimatedDurationMs: 8000,
	steps: [
		{
			name: "1. Baseline Preconditions: Before DJ-Close State",
			run: async (bench) => {
				await prepareBeforeDjClose(bench);
				await bench.wait(500);
			},
		},
		{
			name: "2. Assert BLRDJ (I-01) & Verify DJ Breaker Closing Coil Energized (O-00)",
			run: async (bench) => {
				await bench.set("I-01", 1, "BLRDJ Close Command asserted");
				await bench.expect("O-00", 1, {
					within: 2000,
					desc: "O-00 (DJ Coil) energized",
				});
				await bench.wait(300);
				await bench.set("I-01", 0, "BLRDJ Close Command released");
			},
		},
		{
			name: "3. Fault Injection: DELIBERATELY WITHHOLD DJ_FB (I-35 V2 / I-60 V3)",
			run: async (bench) => {
				bench.log(
					"--- FAULT INJECTION: Withholding DJ_FB feedback to test MPCS closing watchdog ---",
				);
				// Do NOT set DJ_FB. We wait to verify MPCS trips.
				await bench.wait(500);
			},
		},
		{
			name: "4. Verify MPCS Detects Missing Feedback & Trips DJ Breaker",
			run: async (bench) => {
				// Safety requirement: Without DJ_FB within watchdog window,
				// MPCS MUST de-energize O-00 and keep LSDJ (O-28) lit.
				bench.log("Awaiting MPCS automatic safety trip...");
				await bench.expect("O-00", 0, {
					within: 4500,
					desc: "PASS: MPCS correctly tripped DJ (O-00 de-energized) on missing feedback",
				});
				await bench.expect("O-28", 1, {
					within: 1000,
					desc: "PASS: Red LSDJ lamp remains illuminated (DJ Open)",
				});
				bench.log(
					"NEGATIVE TEST VERDICT: PASS (MPCS properly enforced DJ closing watchdog).",
				);
			},
		},
	],
};
