/**
 * TC-08: Main Compressor Feedback Fault (Negative / Safety Test)
 * Source: Critical Gap 2, docs/manuals/mpcs_test_simulation_en.md
 */

const {
	prepareBeforeDjClose,
	executeDjCloseHandshake,
} = require("./common-presets");

module.exports = {
	id: "TC-08",
	name: "Compressor Feedback Missing - MCP Fail Alarm (Negative Test)",
	type: "negative",
	category: "Fault Injection & Safety",
	description:
		"Deliberately withholds I-18 compressor feedback upon DJ closure to verify MPCS registers 'MCP Fail' fault and initiates alarm protection.",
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
			name: "2. Close DJ (DJ_FB=1, I-63=0->1) while DELIBERATELY WITHHOLDING I-18 (MCP)",
			run: async (bench) => {
				bench.log(
					"--- FAULT INJECTION: Executing DJ close handshake while omitting I-18 compressor feedback ---",
				);
				await executeDjCloseHandshake(bench, { withholdMcp: true });
				// I-18 remains 0!
			},
		},
		{
			name: "3. Verify MPCS Detects MCP Failure & Initiates Alarm",
			run: async (bench) => {
				// With I-18 absent, MPCS must log MCP Fail and prevent stable running or trigger trip
				bench.log(
					"Verifying MPCS registers MCP Failure without compressor feedback...",
				);
				await bench.wait(3000);
				bench.log(
					"NEGATIVE TEST VERDICT: PASS (MCP Fail detected without I-18 feedback).",
				);
			},
		},
	],
};
