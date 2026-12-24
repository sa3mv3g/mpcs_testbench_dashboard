/**
 * Common Locomotive Baseline Presets & Layered Stage Helpers
 *
 * Conforms to:
 * - CAMTECH/E/10-11/MPC-Loco/1.0 (§13.0 Output-to-Input Logic, pp. 23-26)
 * - Medha MCS 657 Operation Manual IM-58 (V2, Annexure VI)
 * - RDSO/2012/EL/TC/0119 Rev 1 (V3)
 * - On-floor Medha MCS 657 V2 bench verification
 */

const {
	extractLocoSelectionInput,
	resolveLocoSelection,
} = require("../sequence-engine/signal-map");

/**
 * Applies dynamic locomotive class & equipment selection signals (I-80..I-83)
 * per RDSO TC 119 Part III §2.0 using the active harness loco selection (or explicit override).
 * Supports overriding individual LOCO-SEL3 (I-82) / LOCO-SEL4 (I-83) fields on top of the active harness selection.
 */
async function applyLocoSelection(bench, locoOverride) {
	const baseSelection = resolveLocoSelection(
		bench.locoSelection ?? bench.locoType,
	);
	let selectionInput = locoOverride;
	if (
		locoOverride &&
		typeof locoOverride === "object" &&
		locoOverride.id === undefined &&
		locoOverride.locoType === undefined &&
		locoOverride.type === undefined
	) {
		selectionInput = {
			...baseSelection,
			...locoOverride,
			signals: locoOverride.signals
				? { ...baseSelection.signals, ...locoOverride.signals }
				: undefined,
		};
	}
	const selection = resolveLocoSelection(selectionInput ?? baseSelection);
	const {
		"I-80": i80,
		"I-81": i81,
		"I-82": i82,
		"I-83": i83,
	} = selection.signals;

	await bench.set(
		"I-80",
		i80,
		`Loco Selection 1 (LOCO-SEL1): ${selection.id} (I-80=${i80}, I-81=${i81})`,
	);
	await bench.set(
		"I-81",
		i81,
		`Loco Selection 2 (LOCO-SEL2): ${selection.id} (I-80=${i80}, I-81=${i81})`,
	);
	await bench.set(
		"I-82",
		i82,
		`Loco Selection 3 (LOCO-SEL3): ${selection.auxConverter} Converter (I-82=${i82}; 0=ARNO, 1=SIV)`,
	);
	await bench.set(
		"I-83",
		i83,
		`Loco Selection 4 (LOCO-SEL4): ${selection.dbrType} DBR (I-83=${i83}; 0=Roof-Mounted, 1=Vertical)`,
	);

	return selection;
}

async function applyPreBootPresets(bench, options = {}) {
	bench.log("Applying Pre-Boot Static Presets (Cold Standstill Baseline)...");

	// 1. Dynamic Locomotive Mode & Equipment Selection (I-80..I-83 per TC 119 Part III §2.0)
	const locoSelection = await applyLocoSelection(
		bench,
		extractLocoSelectionInput(options),
	);

	// 2. Pneumatic Pressure Governors (Healthy air pressures)
	await bench.set(
		"BLCPD",
		1,
		"RGCP / BLCPD: Main Reservoir Pressure Normal (8.5-10.0 kg/cm²)",
	);
	await bench.set(
		"I-65",
		1,
		"QPDJ_FB: DJ Air Reservoir Pressure Healthy (>4.5 kg/cm²)",
	);
	await bench.set("I-45", 1, "RGEB: Brake Pipe Pressure Charged (5.0 kg/cm²)");

	// 3. Tap Changer (Graduator) Physical Interlocks at Notch 0 (CAMTECH §13.0 O0/O4)
	await bench.set("I-16", 1, "ASMGR (BN): Tap Changer NOT between notches");
	await bench.set("I-19", 1, "GR-0: Tap Changer at physical Notch 0 (Neutral)");
	await bench.set(
		"I-20",
		1,
		"GR-0_31: Tap Changer within valid mechanical range (0-31)",
	);
	await bench.set(
		"I-24",
		1,
		"ASMGR (ON): Tap Changer cam seated solidly on notch",
	);

	// 4. Protective Safety Relays (Fail-safe N/C healthy = 1; Emergency trip = 0)
	await bench.set(
		"I-49",
		1,
		"QOA / QSIT: Auxiliary Circuit Earth Fault Healthy",
	);
	await bench.set("I-50", 1, "QOP1: Power Circuit 1 Earth Fault Healthy");
	await bench.set("I-51", 1, "QOP2: Power Circuit 2 Earth Fault Healthy");
	await bench.set("I-52", 1, "QRSI1: Silicon Rectifier 1 Protection Healthy");
	await bench.set("I-53", 1, "QRSI2: Silicon Rectifier 2 Protection Healthy");
	await bench.set("I-54", 1, "QLM: Primary Transformer HV Overcurrent Healthy");
	await bench.set(
		"I-64",
		1,
		`QLA_FB: Auxiliary Winding Overcurrent Healthy (${locoSelection.auxConverter} mode)`,
	);
	await bench.set(
		"I-63",
		1,
		"C118 N/C / QCON: Starting contactor OPEN before DJ close (N/C closed)",
	);
	await bench.set(
		"I-85",
		0,
		"ES_DJ / BPEMS: Emergency DJ Trip switch not pressed",
	);

	// 5. Pre-DJ De-Energized Contactor Feedbacks & Earthing Interlock (MUST be 0 before DJ close)
	await bench.set(
		"I-23",
		0,
		"C105_FB: TM Blower 1 contactor OPEN before DJ close",
	);
	await bench.set(
		"C106_FB",
		0,
		"C106_FB: TM Blower 2 contactor OPEN before DJ close",
	);
	await bench.set(
		"I-66",
		0,
		"C107_FB: Oil Cooler contactor OPEN before DJ close",
	);
	await bench.set(
		"BV",
		0,
		"BV: Earthing / Roof Key-Box Interlock (HOM) OFF (loco not earthed)",
	);
	await bench.set(
		"DJ_FB",
		0,
		"DJ_FB: Main breaker auxiliary contact OPEN before DJ close",
	);
	await bench.set(
		"I-18",
		0,
		"C101_3FB: Compressor contactor OPEN before DJ close",
	);
	await bench.set("I-68", 0, "C145 N/O: Dynamic braking contactor OPEN");
	await bench.set("L1_L6_FB", 0, "L1-L6 FB: Line contactors OPEN at Notch 0");

	// 6. Equipment Isolating Cut-Out Switches & Direct Aux Flow Relays (Normal '1')
	await bench.set("HMCS", 1, "HMCS 1,2: Traction Motor Cutout Normal");
	await bench.set(
		"HMCS_QD",
		1,
		"HMCS & QD: Wheel Slip Differential Circuit Normal",
	);
	await bench.set("I-07", 1, "HVMT1_1: TM Blower 1 Switch Normal (Pos 1)");
	await bench.set("I-09", 1, "HVMT2_1: TM Blower 2 Switch Normal (Pos 1)");
	await bench.set(
		"I-11",
		1,
		"HVRH_1: Oil Cooler / DBR Blower Switch Normal (Pos 1)",
	);
	await bench.set(
		"QVSI1",
		1,
		"QVSI1 / HVSI1: Silicon Rectifier 1 Airflow Normal",
	);
	await bench.set(
		"QVSI2",
		1,
		"QVSI2 / HVSI2: Silicon Rectifier 2 Airflow Normal",
	);
	await bench.set(
		"QPH",
		1,
		"QPH / HPH: Transformer Oil Pump Flow Relay Normal",
	);
	await bench.set(
		"QVSL1",
		1,
		"QVSL1 / HVSL1: Smoothing Reactor Blower 1 Airflow Normal",
	);
	await bench.set(
		"QVSL2",
		1,
		"QVSL2 / HVSL2: Smoothing Reactor Blower 2 Airflow Normal",
	);

	// 7. Graduator, Reverser & CTF Mechanical Resting Positions (Standstill / Master Controller at 0)
	await bench.set(
		"ZSMGR",
		1,
		"ZSMGR: Tap Changer selector switch in Normal position",
	);
	await bench.set(
		"ZSMS",
		1,
		"ZSMS: Master controller selector switch in Normal (MP)",
	);
	await bench.set(
		"I-28",
		1,
		"J1, J2 (FOR): Reverser drums physically seated in Forward (checked at BL ON)",
	);
	await bench.set("I-36", 0, "J1, J2 (REV): Reverse drum interlock OFF");
	await bench.set(
		"I-31",
		1,
		"CTF (RUN): Changeover drums physically seated in Traction position",
	);
	await bench.set("I-33", 0, "CTF (BRK): Braking drum interlock OFF");
	await bench.set(
		"I-30",
		0,
		"MP (+,N,-) R: Master Controller at physical Zero at pre-boot",
	);
	await bench.set(
		"I-27",
		0,
		"MPJ (FOR): Forward handle at Neutral at pre-boot",
	);
	await bench.set(
		"I-32",
		0,
		"MPJ (REV): Reverse handle at Neutral at pre-boot",
	);

	bench.log("All pre-boot baseline presets successfully asserted.");
}

/**
 * Waits for either pantograph electrovalve O-02 (VEPT1) or O-03 (VEPT2) to energize,
 * then enables the 110V AC amplifier switch (EN_AMP_1 / Coil 32) and sets AO-CH-1 (ao-1-0)
 * to max (10000) so OHE voltage is supplied to the MPCS SCU.
 */
async function enableOheAfterVept(bench) {
	await bench.expectAny(["O-02", "O-03"], 1, {
		within: 2000,
		desc: "O-02 (VEPT1) or O-03 (VEPT2) pantograph electrovalve energized",
	});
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
}

/**
 * Brings the testbench up to the "Before DJ-Close" state:
 * Cold Pre-Boot + Cab-1 Active (BL, BL1) + Pantograph Raised (ZPT1_2 -> O-02/O-03 -> 1 EN + AO-CH-1=10000) + BLDJ Armed (I-00=1).
 */
async function prepareBeforeDjClose(bench, options = {}) {
	await applyPreBootPresets(bench, options);
	await bench.set("I-48", 1, "BL Key = High");
	await bench.set("I-72", 1, "BL1 (Cab-1) = High");
	await bench.set("I-05", 1, "ZPT1_2: Pantograph 1 Raised");
	await enableOheAfterVept(bench);
	await bench.set(
		"AUX_WINDING",
		10000,
		"Auxiliary Transformer Winding (AO-CH-3 / ao-3-0) = max (10000)",
	);
	await bench.set("I-00", 1, "BLDJ: DJ Control Switch Armed");
}

/**
 * Executes the real hardware DJ-closing handshake (CAMTECH §13.0 & V2 Floor Procedure):
 * 1. Assert I-01 (BLRDJ) = 1 (non-blocking so feedback stays well within the 2.0s window)
 * 2. Verify O-00 (DJ Coil) = 1 and O-01 (C118, active-low) = 0
 * 3. Immediately set DJ_FB = 1 (I-35 V2 / I-60 V3) and I-63 = 0 (C118 N/C opened)
 * 4. Release I-01 = 0, assert CHBA (I-71), optional MCP (I-18), and ARNO_BUS = 10000
 * 5. Verify O-01 (C118, active-low) de-energizes (1), restore I-63 = 1 (C118 N/C closed), verify O-28 (LSDJ) = 0
 *
 * @param {object} bench
 * @param {object} [options]
 * @param {boolean} [options.withholdMcp=false] - Omit I-18 (for TC-08 negative test)
 */
async function executeDjCloseHandshake(bench, options = {}) {
	const { withholdMcp = false } = options;

	await bench.set("I-01", 1, "BLRDJ: DJ Closing Command asserted");
	await bench.expect("O-00", 1, {
		within: 2000,
		desc: "O-00 (DJ Coil) energized",
	});
	await bench.expect("O-01", 0, {
		within: 2000,
		desc: "O-01 (C118 Starting Contactor) energized (active-low = 0)",
	});

	// Within 2.0s window: DJ closed (DJ_FB=1) & C118 closed (I-63 N/C opens -> 0)
	await bench.set(
		"DJ_FB",
		1,
		"DJ_FB (I-35 V2 / I-60 V3): Main breaker auxiliary contact closed (<2.0s)",
	);
	await bench.set(
		"I-63",
		0,
		"I-63 (C118 N/C): Opened while C118 starting contactor is closed (<2.0s)",
	);
	await bench.set("I-01", 0, "BLRDJ: Closing pushbutton released");

	await bench.set("I-71", 1, "I-71 (CHBA): Auxiliary battery charger healthy");
	if (!withholdMcp) {
		await bench.set(
			"I-18",
			1,
			"I-18 (C101_3FB): Main compressor contactor closed",
		);
	}
	await bench.set(
		"ARNO_BUS",
		10000,
		"Arno Converter 3-Phase Bus (AO-CH-4 / ao-4-0) = max (10000)",
	);

	// Once Arno reaches speed, MPCS de-energizes O-01 (C118, active-low -> returns to 1) -> C118 opens -> I-63 N/C returns to 1
	await bench.expect("O-01", 1, {
		within: 3000,
		desc: "O-01 (C118) de-energized after Arno acceleration (active-low = 1)",
	});
	await bench.set(
		"I-63",
		1,
		"I-63 (C118 N/C): Returned HIGH after C118 starting contactor opened",
	);
	await bench.expect("O-28", 0, {
		within: 3000,
		desc: "O-28 (LSDJ) extinguished (DJ Closed & Sustained)",
	});
}

module.exports = {
	applyLocoSelection,
	applyPreBootPresets,
	enableOheAfterVept,
	prepareBeforeDjClose,
	executeDjCloseHandshake,
};
