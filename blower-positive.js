// Staggered Auxiliary Blowers Positive Test Sequence
//
// How to read or edit this file:
//   bench.set("SIGNAL", 1, "Note")          -> Turn a switch/input ON (1) or OFF (0)
//   bench.pulse("SIGNAL", 1, 500, "Note")   -> Press a button for 500 ms, then release
//   bench.expect("SIGNAL", 1, { within })   -> Check that an MPCS output turns ON (1) or OFF (0)
//   bench.expectAny(["A", "B"], 1, ...)     -> Check that either output A or B turns ON
//   bench.wait(500)                         -> Wait 500 ms

module.exports = {
	id: "CUSTOM-BLOWER-POSITIVE",
	name: "Staggered Auxiliary Blowers Positive Sequence",
	type: "positive",
	category: "Custom Sequences",
	description:
		"Step-by-step DJ closing baseline followed by staggered auxiliary blower airflow feedback (QVRH at +2s, QVMT1 at +5s, QVMT2 at +8s) and Q118 timer / DJ sustained verification.",
	estimatedDurationMs: 20000,
	steps: [
		{
			name: "Staggered Auxiliary Blowers Positive Sequence",
			run: async (bench) => {
				// 1. Set Up Locomotive at Cold Standstill
				// Locomotive type and equipment (WAG-5, ARNO converter, Roof-Mounted DBR)
				await bench.set("I-80", 1, "Loco Type WAG-5 (LOCO-SEL1 ON)");
				await bench.set("I-81", 0, "Loco Type WAG-5 (LOCO-SEL2 OFF)");
				await bench.set("I-82", 0, "Aux Converter ARNO (LOCO-SEL3 OFF)");
				await bench.set("I-83", 0, "Roof-Mounted DBR (LOCO-SEL4 OFF)");


				// Air pressure switches healthy
				await bench.set("BLCPD", 1, "Main reservoir air pressure healthy");
				await bench.set("I-65", 1, "DJ air reservoir pressure healthy (QPDJ)");
				await bench.set("I-45", 1, "Brake pipe pressure charged (RGEB)");

				// Tap changer at Notch 0 (Neutral)
				await bench.set("I-16", 1, "Tap changer not between notches");
				await bench.set("I-19", 1, "Tap changer at Notch 0 (GR-0)");
				await bench.set("I-20", 1, "Tap changer within valid range (0-31)");
				await bench.set("I-24", 1, "Tap changer seated on notch");

				// Safety and protection relays healthy
				await bench.set("I-49", 1, "Auxiliary earth fault relay healthy (QOA)");
				await bench.set(
					"I-50",
					1,
					"Power circuit 1 earth fault healthy (QOP1)",
				);
				await bench.set(
					"I-51",
					1,
					"Power circuit 2 earth fault healthy (QOP2)",
				);
				await bench.set("I-52", 1, "Rectifier 1 protection healthy (QRSI1)");
				await bench.set("I-53", 1, "Rectifier 2 protection healthy (QRSI2)");
				await bench.set("I-54", 1, "Transformer overcurrent healthy (QLM)");
				await bench.set("I-64", 1, "Auxiliary overcurrent healthy (QLA)");
				await bench.set("I-63", 1, "C118 starting contactor open (N/C closed)");
				await bench.set("I-85", 0, "Emergency DJ trip button not pressed");

				// Contactors and earthing interlocks open before DJ close
				await bench.set("I-23", 0, "TM Blower 1 contactor open (C105)");
				await bench.set("C106_FB", 0, "TM Blower 2 contactor open (C106)");
				await bench.set("I-66", 0, "Oil cooler contactor open (C107)");
				await bench.set(
					"BV",
					0,
					"Earthing switch OFF (locomotive not earthed)",
				);
				await bench.set("DJ_FB", 0, "Main circuit breaker open (DJ_FB)");
				await bench.set("I-18", 0, "Main compressor contactor open (C101)");
				await bench.set("I-68", 0, "Dynamic braking contactor open (C145)");
				await bench.set("L1_L6_FB", 0, "Line contactors open at Notch 0");

				// Isolating switches and cooling airflow / oil-flow relays normal
				await bench.set("HMCS", 1, "Traction motor cutout switch normal");
				await bench.set("HMCS_QD", 1, "Wheel slip relay normal");
				await bench.set("I-07", 1, "TM Blower 1 switch normal (Pos 1)");
				await bench.set("I-09", 1, "TM Blower 2 switch normal (Pos 1)");
				await bench.set("I-11", 1, "Oil cooler blower switch normal (Pos 1)");
				await bench.set("QVSI1", 1, "Rectifier 1 cooling airflow normal");
				await bench.set("QVSI2", 1, "Rectifier 2 cooling airflow normal");
				await bench.set("QPH", 1, "Transformer oil pump flow normal");
				await bench.set(
					"QVSL1",
					1,
					"Smoothing reactor blower 1 airflow normal",
				);
				await bench.set(
					"QVSL2",
					1,
					"Smoothing reactor blower 2 airflow normal",
				);

				// Driver controls and reverser in neutral resting position
				await bench.set("ZSMGR", 1, "Tap changer selector switch normal");
				await bench.set("ZSMS", 1, "Master controller selector switch normal");
				await bench.set("I-28", 1, "Reverser drum seated in Forward");
				await bench.set("I-36", 0, "Reverser Reverse interlock OFF");
				await bench.set("I-31", 1, "Traction mode drum seated (CTF RUN)");
				await bench.set("I-33", 0, "Braking mode drum interlock OFF");
				await bench.set("I-30", 0, "Master controller at Zero");
				await bench.set("I-27", 0, "Forward handle at Neutral");
				await bench.set("I-32", 0, "Reverse handle at Neutral");

				await bench.pause("Inspect");
				// 2. Turn On Cab-1 and Check Red LSDJ Lamp
				await bench.set("I-48", 1, "Unlock Master Cab Control Key (BL Key)");
				await bench.set("I-72", 1, "Turn ON Cab-1 Switch (BL1)");
				await bench.expect("O-28", 1, {
					within: 3000,
					desc: "Red LSDJ lamp turns ON (MPCS ready, DJ open)",
				});

				await bench.pause("Inspect");
				// 3. Raise Pantograph 1 and Apply 25 kV Line Voltage
				await bench.set("I-05", 1, "Raise Pantograph 1 (ZPT1_2)");
				await bench.expectAny(["O-02", "O-03"], 1, {
					within: 2000,
					desc: "Pantograph valve VEPT1 (O-02) or VEPT2 (O-03) turns ON",
				});
				await bench.set("EN_AMP_1", 1, "Enable 110V AC Output Amplifier");
				await bench.set("OHE_CATENARY", 10000, "Apply 25 kV OHE line voltage");
				await bench.set(
					"AUX_WINDING",
					10000,
					"Apply auxiliary transformer winding voltage",
				);
				await bench.wait(500);

				// 4. Switch On Main Circuit Breaker Control (BLDJ)
				await bench.set("I-00", 1, "Turn ON DJ Control Switch (BLDJ)");

				// 5. Assert DJ Close Button (BLRDJ) and Check DJ Coil + C118
				await bench.set("I-01", 1, "Assert DJ Close button (BLRDJ)");
				await bench.expect("O-00", 1, {
					within: 2000,
					desc: "DJ Closing Coil (O-00) turns ON",
				});

				await bench.pause("Inspect");
				// 6. Confirm DJ Closed Feedback, Release BLRDJ, and Start Arno Converter
				await bench.set(
					"DJ_FB",
					1,
					"Main circuit breaker closed feedback (<2.0s)",
				);
				await bench.wait(5000);
				await bench.set("I-01", 0, "Release DJ Close button (BLRDJ)");
				await bench.set("I-71", 1, "Battery charger healthy (CHBA)");
				await bench.set("I-64", 1, "Auxiliary overcurrent healthy (QLA)");
				await bench.expect("O-08", 1, {
					within: 2000,
					desc: " ",
				});
				await bench.set("I-18", 1, "Main compressor contactor closed (C101)");
				await bench.set("ARNO_BUS", 10000, "Ramp up Arno 3-phase voltage");

				// 7. Check C118 Release and Confirm Red LSDJ Lamp Turns Off
				await bench.set(
					"I-63",
					1,
					"C118 N/C contact returns closed after contactor opens",
				);
				await bench.expect("O-28", 0, {
					within: 3000,
					desc: "Red LSDJ lamp turns OFF (DJ closed and latched)",
				});

				// 8. Stage 1 Blower Feedback (+2s): Transformer Oil Cooler (QVRH)
				await bench.wait(2000);
				await bench.set(
					"I-04",
					1,
					"I-04 (QVRH): Oil cooler radiator airflow established",
				);

				// 9. Stage 2 Blower Feedback (+5s): Traction Motor Blower 1 (QVMT1)
				await bench.wait(3000); // 2s + 3s = 5s
				await bench.set(
					"I-02",
					1,
					"I-02 (QVMT1): TM-1..3 cooling blower airflow established",
				);

				// 10. Stage 3 Blower Feedback (+8s): Traction Motor Blower 2 (QVMT2)
				await bench.wait(3000); // 5s + 3s = 8s
				await bench.set(
					"I-03",
					1,
					"I-03 (QVMT2): TM-4..6 cooling blower airflow established",
				);

				// 11. Verify Q118 Timer Satisfied & DJ Circuit Breaker Sustained
				// DJ must remain sustained with LSDJ lamp off
				await bench.expect("O-00", 1, {
					within: 1000,
					desc: "O-00 (DJ Coil) sustained closed",
				});
				await bench.expect("O-28", 0, {
					within: 1000,
					desc: "O-28 (LSDJ) remains OFF",
				});
			},
		},
	],
};
