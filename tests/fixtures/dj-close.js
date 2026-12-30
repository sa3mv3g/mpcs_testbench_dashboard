// Sample custom sequence used by tests/sequence-engine.test.js.
// Asserts BLRDJ (I-01) is raised before the closing feedbacks (I-63 open, DJ_FB on)
// and is held HIGH until both are established, matching TC-03 steps 3 & 4.
module.exports = {
	id: "CUSTOM-DJ-CLOSE",
	name: "Custom DJ Close (sample)",
	type: "positive",
	steps: [
		{
			name: "Step 1: Assert BLRDJ, confirm closing feedbacks, release BLRDJ",
			run: async (bench) => {
				await bench.set("I-01", 1, "Assert BLRDJ (I-01)");
				await bench.set("I-63", 0, "Open C118 NC feedback (I-63=0)");
				await bench.set("DJ_FB", 1, "DJ closed feedback (DJ_FB=1)");
				await bench.set("I-01", 0, "Release BLRDJ (I-01=0)");
			},
		},
	],
};
