// Main Circuit Breaker (DJ) Closing Test Sequence (Corrected for CAMTECH MBFDS & ARNO Logic)
//
// How to read or edit this file:
//   bench.set("SIGNAL", 1, "Note")          -> Turn a switch/input ON (1) or OFF (0)
//   bench.pulse("SIGNAL", 1, 500, "Note")   -> Press a button for 500 ms, then release
//   bench.expect("SIGNAL", 1, { within })   -> Check that an MPCS output turns ON (1) or OFF (0)
//   bench.expectAny(["A", "B"], 1, ...)     -> Check that either output A or B turns ON
//   bench.wait(500)                         -> Wait 500 ms

module.exports = {
	id: "CUSTOM-DJ-CLOSE",
	name: "dj-close(15)",
	type: "positive",
	category: "Custom Sequences",
	description:
		"Step-by-step Main Circuit Breaker (DJ) closing sequence for ARNO loco: cold standstill setup, Cab-1 power-up, Pantograph 1 raising, BLDJ arming, BLRDJ closing command, C118 & DJ feedback checks, compressor start, and LSDJ lamp confirmation.",
	estimatedDurationMs: 11000,
	steps: [
		{
 			name: "Main Circuit Breaker (DJ) Closing Sequence",
			run: async (bench) => {
				// 1. Set Up Locomotive at Cold Standstill
				// Locomotive type and equipment (WAG-5, ARNO converter, Roof-Mounted DBR)
				await bench.set("I-80", 1, "Loco Type WAG-5 (LOCO-SEL1 ON)");
				await bench.set("I-81", 0, "Loco Type WAG-5 (LOCO-SEL2 OFF)");
				await bench.set("I-82", 0, "Aux Converter ARNO (LOCO-SEL3 OFF)");
				await bench.set("I-83", 0, "Roof-Mounted DBR (LOCO-SEL4 OFF)");

				// Air pressure switches healthy
				await bench.set("I-17", 1, "Main reservoir air pressure / BLCP healthy");
				await bench.set("I-65", 1, "DJ air reservoir pressure healthy (QPDJ_FB)");
				await bench.set("I-45", 1, "Brake pipe pressure charged (RGEB)");
				await bench.set("I-46", 1, "");
				await bench.set("I-47", 1, "");
				

				// Tap changer at Notch 0 (Neutral)
				await bench.set("I-16", 1, "Tap changer not between notches (ASMGR BN = 1)");
				await bench.set("I-19", 1, "Tap changer at Notch 0 (GR-0)");
				await bench.set("I-20", 1, "Tap changer within valid range (0-31)");
				await bench.set("I-24", 1, "Tap changer seated on notch (ASMGR ON)");

				// Safety and protection relays healthy
				await bench.set("I-49", 1, "Auxiliary earth fault relay healthy (QOA/QSIT)");
				await bench.set("I-50", 1, "Power circuit 1 earth fault healthy (QOP1)");
				await bench.set("I-51", 1, "Power circuit 2 earth fault healthy (QOP2)");
				await bench.set("I-52", 1, "Rectifier 1 protection healthy (QRSI1)");
				await bench.set("I-53", 1, "Rectifier 2 protection healthy (QRSI2)");
				await bench.set("I-54", 1, "Transformer overcurrent healthy (QLM)");
				await bench.set("I-64", 1, "QLA_FB / SI internal fault healthy (required for ARNO DJ hold)");
				await bench.set("I-63", 1, "C118 N/C contact closed before starting (required for ARNO C118)");
				await bench.set("I-85", 0, "Emergency DJ trip button not pressed (ES_DJ)");
				
				// Contactors and earthing interlocks open before DJ close
				await bench.set("I-66", 0, "Oil cooler contactor open (C107_FB)");
				await bench.set("I-56", 0, "TM Blower 2 contactor open (C106_FB)");
				await bench.set("I-23", 0, "TM Blower 1 contactor open (C105_FB)");
				await bench.set("I-55", 0, "Earthing switch OFF / BV open");
				await bench.set("I-35", 0, "Main circuit breaker open (DJ_FB)");
				await bench.set("I-18", 0, "Main compressor contactor open (C101_3FB)");
				await bench.set("I-68", 0, "Dynamic braking contactor open (C145 N/O)");
				await bench.set("I-61", 0, "Line contactors open at Notch 0 (L1_6_FB)");

				// Isolating switches and cooling airflow / oil-flow relays normal
				await bench.set("I-60", 1, "Traction motor cutout switch normal (HMCS)");
				await bench.set("I-62", 1, "Wheel slip / HMCS & QD normal");
				await bench.set("I-7", 1, "TM Blower 1 switch normal (HVMT1_1)");
				await bench.set("I-9", 1, "TM Blower 2 switch normal (HVMT2_1)");
				await bench.set("I-11", 1, "Oil cooler blower switch Position 3 (HVRH_1)");
				await bench.set("I-12", 1, "Oil cooler blower switch Position 3 (HVRH_2, bypass QVRH)");
				await bench.set("I-13", 1, "Rectifier 1 cooling airflow normal (QVSI1/HVSI1)");
				await bench.set("I-14", 1, "Rectifier 2 cooling airflow normal (QVSI2/HVSI2)");
				await bench.set("I-21", 1, "Transformer oil pump flow normal (QPH/HPH)");
				await bench.set("I-22", 1, "Smoothing reactor blower 1 airflow normal (QVSL1)");
				await bench.set("I-25", 1, "Smoothing reactor blower 2 airflow normal (QVSL2)");

				// Driver controls and reverser in neutral resting position
				await bench.set("I-57", 1, "Tap changer selector switch normal (ZSMGR)");
				await bench.set("I-58", 1, "Master controller selector switch normal (ZSMS)");
				await bench.set("I-28", 1, "Reverser drum seated in Forward (J1,J2 FOR)");
				await bench.set("I-36", 0, "Reverser Reverse interlock OFF");
				await bench.set("I-31", 1, "Traction mode drum seated (CTF RUN)");
				await bench.set("I-33", 0, "Braking mode drum interlock OFF");
				await bench.set("I-30", 0, "Master controller at Zero");
				await bench.set("I-27", 0, "Forward handle at Neutral");
				await bench.set("I-32", 0, "Reverse handle at Neutral");

				// 2. Turn On Cab-1 and Check Red LSDJ Lamp
				await bench.set("I-48", 1, "Unlock Master Cab Control Key (BL Key)");
				await bench.set("I-72", 1, "Turn ON Cab-1 Switch (BL1)");
				
				// 3. Raise Pantograph 1 and Apply 25 kV Line Voltage
				await bench.set("I-5", 1, "Raise Pantograph 1 (ZPT1_2)");
				await bench.expectAny(["O-2", "O-3"], 1, {
					within: 2000,
					desc: "Pantograph valve VEPT1 (O-2) or VEPT2 (O-3) turns ON",
				});
				await bench.set("EN_AMP_1", 1, "Enable 110V AC Output Amplifier");
				await bench.set("OHE_CATENARY", 10000, "Apply 25 kV OHE line voltage");
				await bench.set("AUX_WINDING", 10000, "Apply auxiliary transformer winding voltage");
				await bench.wait(500);

				// 4. Switch On Main Circuit Breaker Control (BLDJ)
				await bench.pause("Resume to trigger DJ Close");
				
				await bench.set("I-0", 1, "Turn ON DJ Control Switch (BLDJ)");

				// 5. Assert DJ Close Button (BLRDJ) and Check C118 + DJ Coil
				await bench.set("I-1", 1, "Assert DJ Close button (BLRDJ)");
				await bench.expectAny(["O-0", "O-4"], 1, {
					within: 2000,
					desc: "DJ Closing Coil (O-0 / O-4) turns ON",
				});
				
				await bench.expect("O-1", 1, {
					within: 2000,
					desc: "ARNO starting contactor C118 (O-1) turns ON",
				});

				// 6. Confirm DJ Closed Feedback, Open C118 N/C, Release BLRDJ, and Start ARNO
				await bench.set("I-35", 1, "Main circuit breaker closed feedback (DJ_FB < 2.0s)");
				await bench.set("I-63", 0, "C118 N/C contact opens once C118 closes (ARNO)");
				await bench.expect("O-1", 0, {
					within: 6000,
					desc: "ARNO starting contactor C118 (O-1) turns OFF",
				});
				await bench.wait(1000);
				await bench.set("I-1", 0, "Release DJ Close button (BLRDJ)");
				await bench.set("I-63", 1, "C118 N/C contact returns closed after C118 opens");
				await bench.set("I-71", 1, "Battery charger healthy (CHBA)");
				await bench.set("I-64", 1, "Auxiliary / QLA_FB healthy");
				await bench.set("ARNO_BUS", 10000, "Ramp up Arno 3-phase voltage");
				await bench.pause("DJ Close Inspection");
			
			},
			
		},
		{
			name: "Compressor Start",
			run: async (bench) => {
				await bench.wait(1000);
				await bench.set("I-35", 1, "Main circuit breaker closed feedback");
				await bench.set("I-63", 1, "");
				
				await bench.set("I-17", 1, "BLCP/BLCPD ON");
				await bench.expect("O-8", 1, {
					within: 10000,
					desc: "C101, C103 (O-8) ON",
				});
				await bench.set("I-18", 1, "C101_3FB feedback");
				await bench.expect("O-46", 1, {
					within: 6000,
					desc: "o-46",
				});
				
				await bench.set("ARNO_BUS", 10000, "Ramp up ARNO 3-phase voltage");
			},
		},
		{
			name: "Reverser FOR & CTF RUN",
			run: async (bench) => {
				await bench.wait(1000);
				await bench.set("I-27", 1, "MPJ (FOR) ON");
				await bench.set("I-32", 0, "MPJ (REV) OFF");
				await bench.expect("O-10", 1, {
					within: 2000,
					desc: "J1,J2 (FOR) (O-10) ON",
				});
				await bench.set("I-28", 1, "J1,J2 (FOR) feedback");
				
				await bench.expect("O-12", 0, {
					within: 2000,
					desc: "CTF (RUN) (O-12) ON",
				});
				
				await bench.set("I-31", 1, "Traction mode drum seated (CTF RUN)");
			},
		},	
		{
			name: "Blowers ON",
			run: async (bench) => {

				await bench.wait(1000);
				
				await bench.set("I-7", 1, "");
				await bench.set("I-9", 1, "");
				await bench.set("I-11", 1, "");
				await bench.set("I-12", 1, "");

				await bench.set("I-15", 1, "BLVMT ON");
				await bench.set("I-11", 1, "HVRH_1 ON (Position 3)");
				await bench.set("I-12", 1, "HVRH_2 ON (Position 3)");
				await bench.set("I-9", 1, "HVMT2_1 ON");
				await bench.set("I-7", 1, "HVMT1_1 ON");
				await bench.set("I-66", 1, "C107_FB feedback");
				
				await bench.expect("O-5", 1, {
					within: 2000,
					desc: "O-5",
				});
				
				await bench.expect("O-6", 1, {
					within: 2000,
					desc: "O-6", 
				});
				
				await bench.expect("O-7", 1, {
					within: 2000,
					desc: "O-7",
				});

			},
		},
		{
			name: "end",
			run: async (bench) => {

				// 1. Ramp analog outputs to 0 first (safe de-energization order)
				await bench.set("OHE_CATENARY", 0, "Ramp 25 kV OHE line voltage to 0");
				await bench.set("AUX_WINDING", 0, "Ramp auxiliary transformer winding voltage to 0");
				await bench.set("ARNO_BUS", 0, "Ramp ARNO 3-phase bus voltage to 0");

				// 2. Disable 110V AC output amplifier second
				await bench.set("EN_AMP_1", 0, "Disable 110V AC Output Amplifier");

				// 3. Drive all non-default digital inputs touched in this sequence to 0
				// (V2 redundant Card 7 twins of I-13, I-15, I-17, I-21, I-22, I-25, I-49..I-54, I-64, I-65 are also cleared automatically)
				await bench.set("I-0", 0, "Turn OFF DJ Control Switch (BLDJ)");
				await bench.set("I-1", 0, "Release DJ Close button (BLRDJ)");
				await bench.set("I-5", 0, "Lower Pantograph 1 (ZPT1_2)");
				await bench.set("I-7", 0, "TM Blower 1 switch OFF (HVMT1_1)");
				await bench.set("I-9", 0, "TM Blower 2 switch OFF (HVMT2_1)");
				await bench.set("I-11", 0, "Oil cooler blower switch OFF (HVRH_1)");
				await bench.set("I-12", 0, "Oil cooler blower switch OFF (HVRH_2)");
				await bench.set("I-13", 0, "Rectifier 1 cooling airflow OFF (QVSI1/HVSI1)");
				await bench.set("I-14", 0, "Rectifier 2 cooling airflow OFF (QVSI2/HVSI2)");
				await bench.set("I-15", 0, "TM Blower control OFF (BLVMT)");
				await bench.set("I-16", 0, "Tap changer ASMGR BN OFF");
				await bench.set("I-17", 0, "Main compressor switch / air pressure OFF (BLCP/BLCPD)");
				await bench.set("I-18", 0, "Main compressor contactor open (C101_3FB)");
				await bench.set("I-20", 0, "Tap changer valid range (0-31) OFF");
				await bench.set("I-21", 0, "Transformer oil pump flow OFF (QPH/HPH)");
				await bench.set("I-22", 0, "Smoothing reactor blower 1 airflow OFF (QVSL1)");
				await bench.set("I-23", 0, "TM Blower 1 contactor open (C105_FB)");
				await bench.set("I-24", 0, "Tap changer ASMGR ON OFF");
				await bench.set("I-25", 0, "Smoothing reactor blower 2 airflow OFF (QVSL2)");
				await bench.set("I-27", 0, "Forward handle at Neutral (MPJ FOR)");
				await bench.set("I-30", 0, "Master controller at Zero");
				await bench.set("I-32", 0, "Reverse handle at Neutral (MPJ REV)");
				await bench.set("I-33", 0, "Braking mode drum interlock OFF");
				await bench.set("I-35", 0, "Main circuit breaker open (DJ_FB)");
				await bench.set("I-36", 0, "Reverser Reverse interlock OFF");
				await bench.set("I-45", 0, "Brake pipe pressure OFF (RGEB)");
				await bench.set("I-46", 0, "Reset I-46 to default OFF");
				await bench.set("I-47", 0, "Reset I-47 to default OFF");
				await bench.set("I-49", 0, "Auxiliary earth fault relay OFF (QOA/QSIT)");
				await bench.set("I-50", 0, "Power circuit 1 earth fault OFF (QOP1)");
				await bench.set("I-51", 0, "Power circuit 2 earth fault OFF (QOP2)");
				await bench.set("I-52", 0, "Rectifier 1 protection OFF (QRSI1)");
				await bench.set("I-53", 0, "Rectifier 2 protection OFF (QRSI2)");
				await bench.set("I-54", 0, "Transformer overcurrent OFF (QLM)");
				await bench.set("I-55", 0, "Earthing switch OFF / BV open");
				await bench.set("I-56", 0, "TM Blower 2 contactor open (C106_FB)");
				await bench.set("I-58", 0, "Master controller selector switch OFF (ZSMS)");
				await bench.set("I-60", 0, "Traction motor cutout switch OFF (HMCS)");
				await bench.set("I-61", 0, "Line contactors open (L1_6_FB)");
				await bench.set("I-62", 0, "Wheel slip / HMCS & QD OFF");
				await bench.set("I-64", 0, "QLA_FB / SI internal fault OFF");
				await bench.set("I-65", 0, "DJ air reservoir pressure OFF (QPDJ_FB)");
				await bench.set("I-66", 0, "Oil cooler contactor open (C107_FB)");
				await bench.set("I-68", 0, "Dynamic braking contactor open (C145 N/O)");
				await bench.set("I-71", 0, "Battery charger OFF (CHBA)");
				await bench.set("I-72", 0, "Turn OFF Cab-1 Switch (BL1)");
				await bench.set("I-81", 0, "LOCO-SEL2 OFF");
				await bench.set("I-82", 0, "LOCO-SEL3 OFF");
				await bench.set("I-83", 0, "LOCO-SEL4 OFF");
				await bench.set("I-85", 0, "Emergency DJ trip button OFF (ES_DJ)");

				// 4. Assert Manual Dashboard "Reset to Default" HIGH (1) signals
				await bench.set("I-19", 1, "Default HIGH: Tap changer at Notch 0 (GR-0)");
				await bench.set("I-31", 1, "Default HIGH: Traction mode drum seated (CTF RUN)");
				await bench.set("I-28", 1, "Default HIGH: Reverser drum seated in Forward (J1,J2 FOR)");
				await bench.set("I-48", 1, "Default HIGH: Master Cab Control Key (BL Key)");
				await bench.set("I-57", 1, "Default HIGH: Tap changer selector switch (ZSMGR)");
				await bench.set("I-63", 1, "Default HIGH: C118 N/C contact closed (QCON)");
				await bench.set("I-80", 1, "Default HIGH: Loco Type WAG-5 (LOCO-SEL1)");
				await bench.set("I-107", 1, "Default HIGH: Card 7 redundant C118 N/C (QCON)");
				await bench.set("I-108", 1, "Default HIGH: Card 7 redundant BL Key");

				
				await bench.pause("Resume to end");
			},
		}
	],
};
