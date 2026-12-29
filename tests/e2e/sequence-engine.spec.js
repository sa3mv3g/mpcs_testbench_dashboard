const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
const electronPath = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
	ModbusSimulatorCluster,
	BASE_PORT,
	NUM_BOARDS,
} = require("../mpcs-8board-simulator");
const {
	DI_POS_TO_ADDR,
	ANALOG_SIGNAL_ALIASES,
} = require("../../src/sequence-engine/signal-map");

/**
 * Wait up to `timeoutMs` for `predicate()` to return true, polling every `intervalMs`.
 */
async function waitFor(predicate, timeoutOrOptions = 10000, intervalMs = 250) {
	const timeoutMs =
		typeof timeoutOrOptions === "object"
			? timeoutOrOptions.timeout || 10000
			: timeoutOrOptions;
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return true;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	return false;
}

test.describe("Sequence Engine E2E Tests", () => {
	let electronApp;
	let window;
	let simulatorCluster;

	test.beforeAll(async () => {
		// 1. Start the 8-board Modbus TCP simulator
		simulatorCluster = new ModbusSimulatorCluster();
		await simulatorCluster.startAll();
		await new Promise((r) => setTimeout(r, 1500)); // Give simulators a moment to bind

		// 2. Launch the Electron app
		const env = { ...process.env };
		delete env.ELECTRON_RUN_AS_NODE;
		electronApp = await electron.launch({
			executablePath: electronPath,
			args: [path.join(__dirname, "..", "..", "src", "main.js")],
			env,
		});
		window = await electronApp.firstWindow();
		await window.waitForLoadState("domcontentloaded"); // Ensure DOM is loaded
		// Ensure clean default localStorage state across Electron test runs
		await window.evaluate(() => {
			localStorage.removeItem("manual_dashboard_interlock_enabled");
			localStorage.removeItem("manual_dashboard_label_version");
			localStorage.removeItem("sequence_loco_type");
			localStorage.removeItem("sequence_loco_sel3");
			localStorage.removeItem("sequence_loco_sel4");
		});
		await window.reload();
		await window.waitForLoadState("domcontentloaded");
		window.on("dialog", (d) => d.accept()); // Auto-accept any dialogs
		window.on("console", (msg) => console.log(msg.text())); // Capture console logs from the browser context

		// Set a specific network interface for predictable discovery
		await window.waitForSelector("#network-interface-select"); // Wait for the select element to be available
		await window.evaluate(async () => {
			const loopbackAddress = "127.0.0.1";
			const selectEl = document.getElementById("network-interface-select");
			if (selectEl) {
				console.log("Network interface select element found.");
				// Try to find and select the loopback option if it exists
				const loopbackOption = Array.from(selectEl.options).find(
					(option) => option.value === loopbackAddress,
				);
				if (loopbackOption) {
					selectEl.value = loopbackAddress;
					selectEl.dispatchEvent(new Event("change")); // Trigger change event
					console.log(`Selected loopback interface: ${loopbackAddress}`);
				} else {
					console.warn(
						`Loopback interface ${loopbackAddress} not found in options. Trying to add it.`,
					);
					const option = document.createElement("option");
					option.value = loopbackAddress;
					option.textContent = `Loopback - ${loopbackAddress}`;
					selectEl.appendChild(option);
					selectEl.value = loopbackAddress;
					selectEl.dispatchEvent(new Event("change")); // Trigger change event
					console.log(
						`Added and selected loopback interface: ${loopbackAddress}`,
					);
				}
			} else {
				console.warn(
					"Network interface select element not found, proceeding without UI interaction.",
				);
			}
		});

		// 3. Clean up any leftover devices > NUM_BOARDS from prior test runs, reset setpoints, and register the 8 virtual boards
		await window.evaluate(async (maxBoards) => {
			const existing = await window.api.getDevices();
			for (const d of existing) {
				if (d.id > maxBoards) {
					await window.api.deleteDevice(d.id);
				}
			}
			await window.api.resetAllDesiredStates();
		}, NUM_BOARDS);

		const boardPorts = simulatorCluster.getAllBoardPorts();
		for (let i = 0; i < NUM_BOARDS; i++) {
			const boardId = i + 1;
			const port = boardPorts[i];
			await window.evaluate(
				async (device) => {
					await window.api.addDevice(device);
				},
				{
					display_name: `MPCS_Board_${boardId}`,
					ip: "127.0.0.1",
					port: port,
					key1: null,
					key2: null,
					id: boardId, // Explicitly set ID for easy mapping
				},
			);
		}
		// Verify all 8 virtual boards are registered with the expected loopback IP and ports
		const allConnected = await waitFor(
			async () => {
				const devices = await window.evaluate(() => window.api.getDevices());
				const ourDevices = devices.filter(
					(d) => d.id >= 1 && d.id <= NUM_BOARDS,
				);
				return (
					ourDevices.length === NUM_BOARDS &&
					ourDevices.every(
						(d) => d.ip === "127.0.0.1" && d.port === boardPorts[d.id - 1],
					)
				);
			},
			{
				timeout: 20000,
			},
		);

		expect(
			allConnected,
			"All simulators should be registered with expected loopback IP and port within 20s",
		).toBe(true);

		console.log("All Modbus boards started and Electron app connected.");
	});

	test.afterAll(async () => {
		if (electronApp) {
			console.log("Closing Electron app...");
			await electronApp.close();
		}
		if (simulatorCluster) {
			console.log("Stopping Modbus simulator cluster...");
			await simulatorCluster.stopAll();
		}
		console.log("Cleanup complete.");
	});

	test("should verify direct Modbus coil write and history", async () => {
		// await window.pause();
		const boardId = 1;
		const coilAddress = 5;
		const coilValue = true;
		const boardPort = simulatorCluster.getBoard(boardId).port;

		// Write coil directly via IPC
		await window.evaluate(
			async (args) => {
				await window.api.directWrite(args);
			},
			{
				ip: "127.0.0.1",
				port: boardPort,
				fc: "writeCoil",
				address: coilAddress,
				value: coilValue,
				unitId: boardId,
			},
		);

		// Verify the coil state in the simulator
		const actualCoilValue = simulatorCluster.getCoil(boardId, coilAddress);
		expect(actualCoilValue).toBe(coilValue);

		// Verify write history
		const history = simulatorCluster.getWriteHistory(boardId, coilAddress);
		expect(history.length).toBeGreaterThanOrEqual(1);
		const lastWrite = history[history.length - 1];
		expect(lastWrite.address).toBe(coilAddress);
		expect(lastWrite.value).toBe(coilValue ? 1 : 0);
		expect(lastWrite.fc).toBe(5); // Function code for writeCoil
	});

	test("should verify direct Modbus holding register write and history", async () => {
		const boardId = 2;
		const registerAddress = 10;
		const registerValue = 12345;
		const boardPort = simulatorCluster.getBoard(boardId).port;

		// Write register directly via IPC
		await window.evaluate(
			async (args) => {
				await window.api.directWrite(args);
			},
			{
				ip: "127.0.0.1",
				port: boardPort,
				fc: "writeRegister",
				address: registerAddress,
				value: registerValue,
				unitId: boardId,
			},
		);

		// Verify the holding register state in the simulator
		const actualRegisterValue = simulatorCluster.getHoldingRegister(
			boardId,
			registerAddress,
		);
		expect(actualRegisterValue).toBe(registerValue);

		// Verify write history
		const history = simulatorCluster.getWriteHistory(boardId, registerAddress);
		expect(history.length).toBeGreaterThanOrEqual(1);
		const lastWrite = history[history.length - 1];
		expect(lastWrite.address).toBe(registerAddress);
		expect(lastWrite.value).toBe(registerValue);
		expect(lastWrite.fc).toBe(6); // Function code for writeRegister
	});

	test("should execute Cab Activation sequence and verify Modbus interactions (MPCS V2)", async () => {
		// Navigate to Sequence Execution tab
		await window.locator("#tab-sequence").click();

		// Select TC-01 sequence and explicit MPCS V2 hardware spec
		await window.locator("#seq-select").selectOption("TC-01");
		await window.locator("#seq-hw-version").selectOption("v2");
		await expect(window.locator("#btn-label-v2")).toHaveClass(/active/);

		// Enforce V2 Card 7 redundancy in the 8-board simulator
		simulatorCluster.expectedRedundantVersion = "v2";

		// Verify strict version enforcement on backend IPC (missing hardwareVersion must fail)
		const missingVerRes = await window.evaluate(() =>
			window.api.startSequence("TC-01", { debugFreezeOnFailure: false }),
		);
		expect(missingVerRes.success).toBe(false);
		expect(missingVerRes.error).toContain("Hardware version");

		// Click Run Sequence button
		await window.locator("#btn-start-seq").click();

		// Wait for sequence log to appear and verdict badge to reach PASS
		await window.waitForSelector(
			'#seq-log-box div:has-text("=== STARTING SEQUENCE: TC-01 [MPCS V2] [LOCO: WAG-5] [AUX: ARNO] [DBR: Roof-Mounted] ===")',
			{ timeout: 10000 },
		);
		await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
			timeout: 15000,
		});

		// Verify live UI progress/step logs
		const stepLogContent = await window.locator("#seq-log-box").textContent();
		expect(stepLogContent).toContain(
			">>> START STEP 1/3: 1. Apply 21 Pre-Boot Baseline Presets",
		);
		expect(stepLogContent).toContain(
			">>> START STEP 2/3: 2. Engage BL Master Key and Cab 1 Switch",
		);
		expect(stepLogContent).toContain(
			">>> START STEP 3/3: 3. Verify MPCS Boots with Red LSDJ Lamp Lit",
		);

		// Verify 110VAC OHE (ao-1-0 & en_amp-1 Coil 32) remained OFF during Cab Activation (before ZPT)
		const oheInfo = ANALOG_SIGNAL_ALIASES.OHE_CATENARY;
		expect(
			simulatorCluster.getHoldingRegister(oheInfo.devId, oheInfo.addr),
		).toBe(0);
		expect(simulatorCluster.getCoil(1, 32)).toBe(false);

		// Step 2: Engage BL Master Key (I-48 -> Board 4, Coil 0) + V2 Redundant Twin (I-108 -> Board 7, Coil 12)
		const i48Writes = simulatorCluster.getWriteHistory(4, 0);
		expect(i48Writes.some((w) => Boolean(w.value) === true)).toBe(true);
		const i108RdtWrites = simulatorCluster.getWriteHistory(7, 12);
		expect(i108RdtWrites.some((w) => Boolean(w.value) === true)).toBe(true);

		// Pre-boot QLM (I-54 -> Board 4, Coil 6) + V2 Redundant Twin (I-105 -> Board 7, Coil 9)
		const i105QlmRdtWrites = simulatorCluster.getWriteHistory(7, 9);
		expect(i105QlmRdtWrites.some((w) => Boolean(w.value) === true)).toBe(true);

		// Step 2: Cab 1 Switch (I-72 -> Board 5, Coil 8)
		const i72Writes = simulatorCluster.getWriteHistory(5, 8);
		expect(i72Writes.some((w) => Boolean(w.value) === true)).toBe(true);

		// Verify all relevant coils/registers (including Card 7 twins) are de-energized after safe teardown
		expect(
			simulatorCluster.getHoldingRegister(oheInfo.devId, oheInfo.addr),
		).toBe(0);
		expect(simulatorCluster.getCoil(4, 0)).toBe(false); // I-48
		expect(simulatorCluster.getCoil(7, 12)).toBe(false); // I-108 (V2 BL RDT)
		expect(simulatorCluster.getCoil(7, 9)).toBe(false); // I-105 (V2 QLM RDT)
		expect(simulatorCluster.getCoil(5, 8)).toBe(false); // I-72
		expect(simulatorCluster.getDiscreteInput(4, DI_POS_TO_ADDR[5])).toBe(false);
	});

	test("should dynamically apply loco selection signals (I-80..I-83 / LOCO-SEL1..4) from UI dropdowns", async () => {
		await window.locator("#tab-sequence").click();
		await window.locator("#seq-select").selectOption("TC-01");
		await window.locator("#seq-hw-version").selectOption("v2");
		simulatorCluster.expectedRedundantVersion = "v2";

		// Backend IPC must reject invalid locoType, auxConverter, and dbrType
		const invalidLocoRes = await window.evaluate(() =>
			window.api.startSequence("TC-01", {
				hardwareVersion: "v2",
				locoType: "UNKNOWN-LOCO",
			}),
		);
		expect(invalidLocoRes.success).toBe(false);
		expect(invalidLocoRes.error).toContain("Unsupported loco type");

		const invalidAuxRes = await window.evaluate(() =>
			window.api.startSequence("TC-01", {
				hardwareVersion: "v2",
				locoType: "WAG-5",
				auxConverter: "INVALID-AUX",
			}),
		);
		expect(invalidAuxRes.success).toBe(false);
		expect(invalidAuxRes.error).toContain("Unsupported auxConverter");

		const invalidDbrRes = await window.evaluate(() =>
			window.api.startSequence("TC-01", {
				hardwareVersion: "v2",
				locoType: "WAG-5",
				dbrType: "INVALID-DBR",
			}),
		);
		expect(invalidDbrRes.success).toBe(false);
		expect(invalidDbrRes.error).toContain("Unsupported dbrType");

		for (const [
			locoType,
			auxConverter,
			dbrType,
			expectedI80,
			expectedI81,
			expectedI82,
			expectedI83,
		] of [
			["WAP-4", "SIV", "Vertical", false, true, true, true],
			["WAM-4", "SIV", "Roof-Mounted", true, true, true, false],
			["WAG-7", "ARNO", "Vertical", false, false, false, true],
		]) {
			await window.locator("#seq-loco-type").selectOption(locoType);
			await window.locator("#seq-loco-sel3").selectOption(auxConverter);
			await window.locator("#seq-loco-sel4").selectOption(dbrType);
			await expect(window.locator("#seq-loco-type")).toHaveValue(locoType);
			await expect(window.locator("#seq-loco-sel3")).toHaveValue(auxConverter);
			await expect(window.locator("#seq-loco-sel4")).toHaveValue(dbrType);

			// Verify localStorage persistence for LOCO-SEL1..4 settings
			const persisted = await window.evaluate(() => ({
				locoType: localStorage.getItem("sequence_loco_type"),
				locoSel3: localStorage.getItem("sequence_loco_sel3"),
				locoSel4: localStorage.getItem("sequence_loco_sel4"),
			}));
			expect(persisted).toEqual({
				locoType,
				locoSel3: auxConverter,
				locoSel4: dbrType,
			});

			// Snapshot Board 6 Coils 0..3 (I-80..I-83) write counts before this run
			const i80Before = simulatorCluster.getWriteHistory(6, 0).length;
			const i81Before = simulatorCluster.getWriteHistory(6, 1).length;
			const i82Before = simulatorCluster.getWriteHistory(6, 2).length;
			const i83Before = simulatorCluster.getWriteHistory(6, 3).length;

			await window.locator("#btn-clear-seq-log").click();
			await window.locator("#btn-start-seq").click();

			await window.waitForSelector(
				`#seq-log-box div:has-text("=== STARTING SEQUENCE: TC-01 [MPCS V2] [LOCO: ${locoType}] [AUX: ${auxConverter}] [DBR: ${dbrType}] ===")`,
				{ timeout: 10000 },
			);
			await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
				timeout: 15000,
			});

			const logText = await window.locator("#seq-log-box").textContent();
			expect(logText).toContain(
				`Loco Selection: ${locoType} / ${auxConverter} / ${dbrType} DBR`,
			);

			// Inspect only the Modbus writes issued during this run
			const i80RunWrites = simulatorCluster
				.getWriteHistory(6, 0)
				.slice(i80Before);
			const i81RunWrites = simulatorCluster
				.getWriteHistory(6, 1)
				.slice(i81Before);
			const i82RunWrites = simulatorCluster
				.getWriteHistory(6, 2)
				.slice(i82Before);
			const i83RunWrites = simulatorCluster
				.getWriteHistory(6, 3)
				.slice(i83Before);
			expect(i80RunWrites.length).toBeGreaterThanOrEqual(1);
			expect(i81RunWrites.length).toBeGreaterThanOrEqual(1);
			expect(i82RunWrites.length).toBeGreaterThanOrEqual(1);
			expect(i83RunWrites.length).toBeGreaterThanOrEqual(1);
			expect(Boolean(i80RunWrites[0].value)).toBe(expectedI80);
			expect(Boolean(i81RunWrites[0].value)).toBe(expectedI81);
			expect(Boolean(i82RunWrites[0].value)).toBe(expectedI82);
			expect(Boolean(i83RunWrites[0].value)).toBe(expectedI83);

			// Safe teardown must leave I-80..I-83 de-energized (false)
			expect(simulatorCluster.getCoil(6, 0)).toBe(false);
			expect(simulatorCluster.getCoil(6, 1)).toBe(false);
			expect(simulatorCluster.getCoil(6, 2)).toBe(false);
			expect(simulatorCluster.getCoil(6, 3)).toBe(false);
		}

		// Restore default WAG-5 / ARNO / Roof-Mounted selections for subsequent tests
		await window.locator("#seq-loco-type").selectOption("WAG-5");
		await window.locator("#seq-loco-sel3").selectOption("ARNO");
		await window.locator("#seq-loco-sel4").selectOption("Roof-Mounted");
	});

	test("should handle emergency stop and de-energize outputs", async () => {
		// Navigate to Sequence Execution tab
		await window.locator("#tab-sequence").click();

		// Select TC-01 sequence and explicit V2 spec
		await window.locator("#seq-select").selectOption("TC-01");
		await window.locator("#seq-hw-version").selectOption("v2");
		simulatorCluster.expectedRedundantVersion = "v2";

		// Delay simulator feedback so TC-01 stays in Step 4 waiting for O-28
		simulatorCluster.feedbackDelayMs = 5000;
		try {
			// Click Run Sequence button to start it
			await window.locator("#btn-start-seq").click();

			// Wait until I-48 (Board 4, Coil 0) is energized
			const energized = await waitFor(
				() => simulatorCluster.getCoil(4, 0) === true,
				5000,
				50,
			);
			expect(energized).toBe(true);

			// Click Emergency Stop button
			await window.locator("#btn-stop-seq").click();

			// Wait for UI verdict to reach ABORTED
			await expect(window.locator("#seq-verdict-badge")).toHaveText("ABORTED", {
				timeout: 10000,
			});
		} finally {
			simulatorCluster.feedbackDelayMs = 0;
		}

		// Verify relevant coils/registers are de-energized to 0/false after abort teardown
		expect(simulatorCluster.getHoldingRegister(1, 0)).toBe(0);
		expect(simulatorCluster.getCoil(4, 0)).toBe(false); // I-48
		expect(simulatorCluster.getCoil(5, 8)).toBe(false); // I-72
		expect(simulatorCluster.getDiscreteInput(4, DI_POS_TO_ADDR[5])).toBe(false); // O-28
	});

	test("should verify sequence run history, MPCS V3 switching, and certificate export", async () => {
		// Switch to MPCS V3 in Sequence tab and confirm Dashboard toggle syncs
		await window.locator("#tab-sequence").click();
		await window.locator("#seq-select").selectOption("TC-01");
		await window.locator("#seq-hw-version").selectOption("v3");
		await expect(window.locator("#btn-label-v3")).toHaveClass(/active/);

		simulatorCluster.expectedRedundantVersion = "v3";
		await window.locator("#btn-start-seq").click();

		if (await window.locator("#modal-test-metadata").isVisible()) {
			await window.locator("#input-mpcs-serial").fill("TEST-MPCS-001");
			await window.locator("#input-loco-number").fill("TEST-LOCO-001");
			await window.locator("#input-tested-by").fill("Test Engineer");
			await window.locator("#input-tester-id").fill("TE-001");
			await window.locator("#btn-modal-proceed").click();
		}

		await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
			timeout: 15000,
		});

		// Verify V3 Card 7 twins were written: I-48 -> I-96 (Board 7 Coil 0), I-54 -> I-102 (Board 7 Coil 6)
		expect(
			simulatorCluster
				.getWriteHistory(7, 0)
				.some((w) => Boolean(w.value) === true),
		).toBe(true);
		expect(
			simulatorCluster
				.getWriteHistory(7, 6)
				.some((w) => Boolean(w.value) === true),
		).toBe(true);
		expect(simulatorCluster.getCoil(7, 0)).toBe(false);
		expect(simulatorCluster.getCoil(7, 6)).toBe(false);

		// Verify run history appears
		await window.locator("#btn-refresh-history").click();
		const historyRows = window.locator("#seq-history-tbody tr");
		expect(await historyRows.count()).toBeGreaterThanOrEqual(1);
		await expect(window.locator("#seq-history-tbody")).toContainText("TC-01");
		await expect(window.locator("#seq-history-tbody")).toContainText("PASS");

		// Verify certificate export by stubbing dialog.showSaveDialog in the main process
		const exportPath = path.join(__dirname, `test-cert-${Date.now()}.xlsx`);
		await electronApp.evaluate(({ dialog }, targetPath) => {
			dialog.showSaveDialog = async () => ({
				canceled: false,
				filePath: targetPath,
			});
		}, exportPath);

		await window.locator("#btn-export-seq-excel").click();

		const fileCreated = await waitFor(
			() => fs.existsSync(exportPath),
			5000,
			100,
		);
		expect(fileCreated).toBe(true);
		expect(fs.existsSync(exportPath)).toBe(true);
		fs.unlinkSync(exportPath);

		// Verify that the export button is re-enabled
		await expect(window.locator("#btn-export-seq-excel")).not.toBeDisabled();
	});

	test("should mirror Manual Dashboard switches bidirectionally when Redundant Interlock is ON (default) and allow disabling", async () => {
		await window.locator("#tab-manual-v2").click();

		const interlockBtn = window.locator("#btn-manual-interlock");
		await expect(interlockBtn).toHaveClass(/active/);
		await expect(interlockBtn).toContainText("Redundant Interlock: ON");

		// 1. V2 bidirectional mirroring: I-54 (do-4-6) <-> I-105 (do-7-9)
		await window.locator("#btn-label-v2").click();
		await expect(window.locator("#btn-label-v2")).toHaveClass(/active/);

		// Ensure clean baseline
		expect(simulatorCluster.getCoil(4, 6)).toBe(false);
		expect(simulatorCluster.getCoil(7, 9)).toBe(false);

		// Click primary I-54 (do-4-6) ON -> mirrors to I-105 (do-7-9)
		await window.locator("#do-4-6").click();
		expect(
			await waitFor(
				async () =>
					simulatorCluster.getCoil(4, 6) === true &&
					simulatorCluster.getCoil(7, 9) === true &&
					(await window.evaluate(
						() => document.getElementById("do-7-9").value === 1,
					)),
				5000,
				50,
			),
		).toBe(true);

		// Click redundant twin I-105 (do-7-9) OFF -> mirrors back to I-54 (do-4-6)
		await window.locator("#do-7-9").click();
		expect(
			await waitFor(
				async () =>
					simulatorCluster.getCoil(4, 6) === false &&
					simulatorCluster.getCoil(7, 9) === false &&
					(await window.evaluate(
						() => document.getElementById("do-4-6").value === 0,
					)),
				5000,
				50,
			),
		).toBe(true);

		// 2. V3 mirroring: I-54 (do-4-6) <-> I-102 (do-7-6)
		await window.locator("#btn-label-v3").click();
		await expect(window.locator("#btn-label-v3")).toHaveClass(/active/);

		await window.locator("#do-4-6").scrollIntoViewIfNeeded();
		await window.locator("#do-4-6").click();
		const v3Mirrored = await waitFor(
			async () =>
				simulatorCluster.getCoil(4, 6) === true &&
				simulatorCluster.getCoil(7, 6) === true &&
				(await window.evaluate(
					() => document.getElementById("do-7-6").value === 1,
				)),
			5000,
			50,
		);
		const v3Debug = await window.evaluate(() => ({
			do46: document.getElementById("do-4-6").value,
			do76: document.getElementById("do-7-6").value,
			btnV3: document.getElementById("btn-label-v3").className,
			interlock: document.getElementById("btn-manual-interlock").className,
		}));
		expect(
			v3Mirrored,
			`V3 mirror failed: c4_6=${simulatorCluster.getCoil(4, 6)} c7_6=${simulatorCluster.getCoil(7, 6)} ui=${JSON.stringify(v3Debug)}`,
		).toBe(true);
		expect(simulatorCluster.getCoil(7, 9)).toBe(false);

		// 3. Disable Redundant Interlock -> toggling I-54 OFF leaves I-102 ON
		await interlockBtn.click();
		await expect(interlockBtn).not.toHaveClass(/active/);
		await expect(interlockBtn).toContainText("Redundant Interlock: OFF");

		await window.locator("#do-4-6").click();
		expect(
			await waitFor(() => simulatorCluster.getCoil(4, 6) === false, 5000, 50),
		).toBe(true);
		expect(
			simulatorCluster.getCoil(7, 6),
			`Expected Board 7 Coil 6 to remain true, history: ${JSON.stringify(simulatorCluster.getWriteHistory(7, 6))}`,
		).toBe(true);

		// Restore interlock ON & clear I-102
		await interlockBtn.click();
		await expect(interlockBtn).toHaveClass(/active/);
		await window.locator("#do-7-6").click();
		expect(
			await waitFor(
				() =>
					simulatorCluster.getCoil(7, 6) === false &&
					simulatorCluster.getCoil(4, 6) === false,
				5000,
				50,
			),
		).toBe(true);
	});

	for (const tc of [
		{
			id: "TC-02",
			label: "Pantograph Raising",
			version: "v2",
			expectedWrite: { boardId: 1, addr: 5, val: true }, // I-05 ZPT1_2
			timeoutMs: 15000,
		},
		{
			id: "TC-03",
			label: "DJ Closing Positive",
			version: "v2",
			expectedWrite: { boardId: 1, addr: 1, val: true }, // I-01 BP1DJ
			timeoutMs: 20000,
		},
		{
			id: "TC-04",
			label: "Staggered Blowers",
			version: "v2",
			expectedWrite: { boardId: 1, addr: 3, val: true }, // I-03 QVMT2
			timeoutMs: 25000,
		},
		{
			id: "TC-05",
			label: "Reverser & Notch-1",
			version: "v3",
			expectedWrite: { boardId: 2, addr: 9, val: true }, // I-25 L1_FB in V3
			timeoutMs: 20000,
		},
		{
			id: "TC-07",
			label: "DJ Watchdog Negative",
			version: "v2",
			expectedWrite: { boardId: 1, addr: 1, val: true }, // I-01 BP1DJ
			timeoutMs: 20000,
		},
		{
			id: "TC-08",
			label: "Compressor Fault Negative",
			version: "v2",
			expectedWrite: { boardId: 3, addr: 3, val: true }, // I-35 DJ_FB in V2
			timeoutMs: 20000,
		},
		{
			id: "TC-09",
			label: "Blower Q118 Trip Negative",
			version: "v2",
			expectedWrite: { boardId: 7, addr: 9, val: true }, // I-105 QLM RDT in V2
			timeoutMs: 25000,
		},
	]) {
		test(`should execute ${tc.id} (${tc.label}) end-to-end against 8-board simulator (${tc.version.toUpperCase()})`, async () => {
			test.setTimeout(tc.timeoutMs + 15000);
			await window.locator("#tab-sequence").click();
			await window.locator("#seq-select").selectOption(tc.id);
			await window.locator("#seq-hw-version").selectOption(tc.version);
			simulatorCluster.expectedRedundantVersion = tc.version;

			await window.locator("#btn-start-seq").click();

			if (await window.locator("#modal-test-metadata").isVisible()) {
				await window.locator("#input-mpcs-serial").fill("TEST-MPCS-001");
				await window.locator("#input-loco-number").fill("TEST-LOCO-001");
				await window.locator("#input-tested-by").fill("Test Engineer");
				await window.locator("#input-tester-id").fill("TE-001");
				await window.locator("#btn-modal-proceed").click();
			}

			if (tc.id === "TC-03") {
				await expect(window.locator("#seq-verdict-badge")).toHaveText(
					/^(PAUSED|PASS)$/,
					{ timeout: tc.timeoutMs },
				);
				if (
					(await window.locator("#seq-verdict-badge").textContent())?.trim() ===
					"PAUSED"
				) {
					const visibleResumeButtons = window.locator(
						".seq-toolbar-actions button:visible",
						{ hasText: /Resume/i },
					);
					await expect(visibleResumeButtons).toHaveCount(1);
					await visibleResumeButtons.click();
				}
			}

			await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
				timeout: tc.timeoutMs,
			});

			// Verify exact Modbus TCP coil write occurred on target simulator board
			const history = simulatorCluster.getWriteHistory(
				tc.expectedWrite.boardId,
				tc.expectedWrite.addr,
			);
			expect(
				history.some((w) => Boolean(w.value) === tc.expectedWrite.val),
			).toBe(true);

			// Verify safe teardown returned the coil to false
			expect(
				simulatorCluster.getCoil(
					tc.expectedWrite.boardId,
					tc.expectedWrite.addr,
				),
			).toBe(false);

			// For pantograph & DJ sequences, verify 1 EN (Coil 32) and 110VAC OHE (HR 0 = 10000) were enabled & torn down
			expect(
				simulatorCluster
					.getWriteHistory(1, 32)
					.some((w) => Boolean(w.value) === true),
			).toBe(true);
			expect(
				simulatorCluster.getWriteHistory(1, 0).some((w) => w.value === 10000),
			).toBe(true);
			expect(simulatorCluster.getCoil(1, 32)).toBe(false);
			expect(simulatorCluster.getHoldingRegister(1, 0)).toBe(0);
		});
	}

	test("Manual Dashboard Reset to Default sets the 9 required signals HIGH and all others to 0 on V2 and V3", async () => {
		const expectedHighGuiIds = new Set([
			"do-2-3", // I-19
			"do-2-12", // I-28
			"do-2-15", // I-31
			"do-4-0", // I-48
			"do-4-9", // I-57
			"do-4-15", // I-63
			"do-6-0", // I-80
			"do-7-11", // I-107
			"do-7-12", // I-108
		]);

		await window.locator("#tab-manual-v2").click();

		// Capture baseline geometry and DOM invariants of the 1 EN (en_amp-1) widget before reset
		const enBefore = await window.evaluate(() => {
			const matches = document.querySelectorAll('[id="en_amp-1"]');
			const sw = document.getElementById("en_amp-1");
			const widget = sw ? sw.closest(".v2-widget") : null;
			const rect = sw ? sw.getBoundingClientRect() : null;
			const widgetRect = widget ? widget.getBoundingClientRect() : null;
			return {
				duplicateCount: matches.length,
				tagName: sw ? sw.tagName : null,
				className: sw ? sw.className : null,
				rect: rect
					? {
							x: rect.x,
							y: rect.y,
							width: rect.width,
							height: rect.height,
						}
					: null,
				widgetHeight: widgetRect ? widgetRect.height : null,
				hasFeedbackDot: Boolean(document.getElementById("en_amp-fb-1")),
			};
		});
		expect(enBefore.duplicateCount).toBe(1);
		expect(enBefore.hasFeedbackDot).toBe(true);

		for (const versionBtn of ["#btn-label-v2", "#btn-label-v3"]) {
			await window.locator(versionBtn).click();

			// Energize a non-default coil (I-00 / do-1-0) AND 1 EN (en_amp-1, Coil 32) so we verify Reset clears both back to 0
			await window.evaluate(() => {
				const sw = document.getElementById("do-1-0");
				sw.setValue(1, false);
				sw.dispatchEvent(new Event("change"));
				const enSw = document.getElementById("en_amp-1");
				enSw.setValue(1, false);
				enSw.dispatchEvent(new Event("change"));
			});
			await waitFor(
				() =>
					simulatorCluster.getCoil(1, 0) === true &&
					simulatorCluster.getCoil(1, 32) === true,
				5000,
			);

			// Click Reset to Default (confirm() dialog is auto-accepted by beforeAll listener)
			await window.locator("#btn-reset-desired").click();

			// Verify 1 EN (en_amp-1) did not lose its switch class, did not jump/collapse, and reset to 0 (OFF)
			await waitFor(async () => {
				const enAfter = await window.evaluate(() => {
					const sw = document.getElementById("en_amp-1");
					const widget = sw ? sw.closest(".v2-widget") : null;
					const rect = sw ? sw.getBoundingClientRect() : null;
					const widgetRect = widget ? widget.getBoundingClientRect() : null;
					return {
						className: sw ? sw.className : null,
						value: sw ? Number(sw.value) : null,
						rect: rect
							? {
									x: rect.x,
									y: rect.y,
									width: rect.width,
									height: rect.height,
								}
							: null,
						widgetHeight: widgetRect ? widgetRect.height : null,
					};
				});
				return (
					enAfter.className === "v2-do-switch" &&
					enAfter.value === 0 &&
					enAfter.rect &&
					Math.abs(enAfter.rect.width - 64) <= 1 &&
					Math.abs(enAfter.rect.height - 64) <= 1 &&
					Math.abs(enAfter.rect.x - enBefore.rect.x) <= 2 &&
					Math.abs(enAfter.rect.y - enBefore.rect.y) <= 2 &&
					Math.abs(enAfter.widgetHeight - enBefore.widgetHeight) <= 2
				);
			}, 5000);

			// Verify UI switch states immediately match the 9 HIGH defaults and 119 LOW outputs + en_amp-1 LOW
			await waitFor(async () => {
				const mismatches = await window.evaluate((highIds) => {
					const highSet = new Set(highIds);
					const bad = [];
					for (const sw of document.querySelectorAll(".v2-do-switch")) {
						const expected = highSet.has(sw.id) ? 1 : 0;
						if (Number(sw.value) !== expected) {
							bad.push({ id: sw.id, actual: sw.value, expected });
						}
					}
					return bad;
				}, Array.from(expectedHighGuiIds));
				return mismatches.length === 0;
			}, 5000);

			// Verify all 128 coils across the 8 Modbus simulator boards + Coil 32 (en_amp-1) match exact defaults
			await waitFor(() => {
				if (simulatorCluster.getCoil(1, 32) !== false) return false;
				for (let boardId = 1; boardId <= NUM_BOARDS; boardId++) {
					for (let addr = 0; addr < 16; addr++) {
						const guiId = `do-${boardId}-${addr}`;
						const expected = expectedHighGuiIds.has(guiId);
						if (simulatorCluster.getCoil(boardId, addr) !== expected) {
							return false;
						}
					}
				}
				return true;
			}, 8000);

			// Spot-check the 9 HIGH coils and the cleared non-default coils explicitly
			expect(simulatorCluster.getCoil(1, 0)).toBe(false); // I-00 cleared
			expect(simulatorCluster.getCoil(1, 32)).toBe(false); // 1 EN cleared
			expect(simulatorCluster.getCoil(2, 3)).toBe(true); // I-19
			expect(simulatorCluster.getCoil(2, 12)).toBe(true); // I-28
			expect(simulatorCluster.getCoil(2, 15)).toBe(true); // I-31
			expect(simulatorCluster.getCoil(4, 0)).toBe(true); // I-48
			expect(simulatorCluster.getCoil(4, 9)).toBe(true); // I-57
			expect(simulatorCluster.getCoil(4, 15)).toBe(true); // I-63
			expect(simulatorCluster.getCoil(6, 0)).toBe(true); // I-80
			expect(simulatorCluster.getCoil(7, 11)).toBe(true); // I-107
			expect(simulatorCluster.getCoil(7, 12)).toBe(true); // I-108
		}

		// Return desired states to all-0 after test
		await window.evaluate(() => window.api.resetAllDesiredStates());
	});

	test("should import and execute a custom sequence (.js) file via UI and handle invalid custom files", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mpcs-e2e-custom-"));
		const validCustomPath = path.join(tmpDir, "custom_sequence.js");
		const invalidCustomPath = path.join(tmpDir, "invalid_sequence.js");

		fs.writeFileSync(
			validCustomPath,
			`module.exports = {
	id: "CUSTOM-E2E-01",
	name: "Custom E2E Smoke Sequence",
	type: "positive",
	description: "Energizes I-00 and I-01 to verify custom sequence file execution",
	steps: [
		{
			name: "Custom Step 1: Energize I-00",
			run: async (bench) => {
				await bench.set("I-00", 1, "Custom stimulus I-00 ON");
			},
		},
		{
			name: "Custom Step 2: Energize I-01 and dwell",
			run: async (bench) => {
				await bench.set("I-01", 1, "Custom stimulus I-01 ON");
				await bench.wait(100);
			},
		},
	],
};`,
			"utf8",
		);

		fs.writeFileSync(
			invalidCustomPath,
			`module.exports = { id: "BAD-CUSTOM", name: "Missing Steps" };`,
			"utf8",
		);

		try {
			await window.locator("#tab-sequence").click();
			await expect(window.locator("#btn-import-custom-seq")).toBeVisible();

			// 1. Stub dialog.showOpenDialog to cancel and confirm graceful no-op
			await electronApp.evaluate(({ dialog }) => {
				dialog.showOpenDialog = async () => ({
					canceled: true,
					filePaths: [],
				});
			});
			await window.locator("#btn-import-custom-seq").click();
			await expect(window.locator("#btn-import-custom-seq")).not.toBeDisabled();

			// 2. Stub dialog.showOpenDialog to select the valid custom sequence file
			await electronApp.evaluate(({ dialog }, targetPath) => {
				dialog.showOpenDialog = async () => ({
					canceled: false,
					filePaths: [targetPath],
				});
			}, validCustomPath);

			await window.locator("#btn-clear-seq-log").click();
			await window.locator("#btn-import-custom-seq").click();

			// Verify custom sequence is added under "Custom Sequences" optgroup and auto-selected
			await expect(window.locator("#seq-select")).toHaveValue("CUSTOM-E2E-01", {
				timeout: 5000,
			});
			await expect(
				window.locator('#seq-select optgroup[label="Custom Sequences"] option'),
			).toHaveCount(1);
			// Built-in sequences remain available alongside custom sequence
			expect(
				await window.locator('#seq-select option[value="TC-01"]').count(),
			).toBe(1);
			await expect(window.locator("#seq-steps-tbody")).toContainText(
				"Custom Step 1: Energize I-00",
			);
			await expect(window.locator("#seq-steps-tbody")).toContainText(
				"Custom Step 2: Energize I-01 and dwell",
			);
			await expect(window.locator("#seq-log-box")).toContainText(
				'[CUSTOM] Imported "CUSTOM-E2E-01: Custom E2E Smoke Sequence"',
			);

			// 3. Execute the custom sequence end-to-end against the 8-board simulator
			const i00Before = simulatorCluster.getWriteHistory(1, 0).length;
			const i01Before = simulatorCluster.getWriteHistory(1, 1).length;

			await window.locator("#seq-hw-version").selectOption("v2");
			simulatorCluster.expectedRedundantVersion = "v2";
			await window.locator("#btn-start-seq").click();

			if (await window.locator("#modal-test-metadata").isVisible()) {
				await window.locator("#input-mpcs-serial").fill("TEST-MPCS-001");
				await window.locator("#input-loco-number").fill("TEST-LOCO-001");
				await window.locator("#input-tested-by").fill("Test Engineer");
				await window.locator("#input-tester-id").fill("TE-001");
				await window.locator("#btn-modal-proceed").click();
			}

			await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
				timeout: 15000,
			});

			// Verify Modbus writes for I-00 (Board 1 Coil 0) and I-01 (Board 1 Coil 1) occurred and were safely torn down
			const i00RunWrites = simulatorCluster
				.getWriteHistory(1, 0)
				.slice(i00Before);
			const i01RunWrites = simulatorCluster
				.getWriteHistory(1, 1)
				.slice(i01Before);
			expect(i00RunWrites.some((w) => Boolean(w.value) === true)).toBe(true);
			expect(i01RunWrites.some((w) => Boolean(w.value) === true)).toBe(true);
			expect(simulatorCluster.getCoil(1, 0)).toBe(false);
			expect(simulatorCluster.getCoil(1, 1)).toBe(false);

			// Verify run history recorded the custom sequence execution
			await window.locator("#btn-refresh-history").click();
			await expect(window.locator("#seq-history-tbody")).toContainText(
				"CUSTOM-E2E-01",
			);

			// 4. Stub dialog.showOpenDialog to select an invalid custom sequence file and verify error reporting
			await electronApp.evaluate(({ dialog }, targetPath) => {
				dialog.showOpenDialog = async () => ({
					canceled: false,
					filePaths: [targetPath],
				});
			}, invalidCustomPath);

			await window.locator("#btn-import-custom-seq").click();
			await expect(window.locator("#seq-log-box")).toContainText(
				"[ERROR] Custom sequence import failed:",
			);
			await expect(window.locator("#seq-status-text")).toContainText(
				"Custom sequence import failed:",
			);
			// Previously loaded valid custom sequence remains selected
			await expect(window.locator("#seq-select")).toHaveValue("CUSTOM-E2E-01");
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("should pause custom sequence via bench.pause(), hold energized coil, resume to PASS, and support Emergency Stop while paused", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mpcs-e2e-pause-"));
		const pauseCustomPath = path.join(tmpDir, "pause_inspect_sequence.js");

		fs.writeFileSync(
			pauseCustomPath,
			`module.exports = {
	id: "CUSTOM-PAUSE-01",
	name: "Custom Pause Inspection Sequence",
	type: "positive",
	description: "Energizes I-00, pauses for inspection, then energizes I-01 after resume",
	steps: [
		{
			name: "Step 1: Energize I-00 and pause for inspection",
			run: async (bench) => {
				await bench.set("I-00", 1, "Energize coil 1 before pause");
				await bench.pause("Inspect coil");
			},
		},
		{
			name: "Step 2: Energize I-01 after resume",
			run: async (bench) => {
				await bench.set("I-01", 1, "Energize coil 2 after resume");
				await bench.wait(80);
			},
		},
	],
};`,
			"utf8",
		);

		try {
			await window.locator("#tab-sequence").click();
			const visibleResumeButtons = window.locator(
				".seq-toolbar-actions button:visible",
				{ hasText: /Resume/i },
			);
			await expect(window.locator("#btn-seq-resume")).toHaveCount(0);
			await expect(visibleResumeButtons).toHaveCount(0);
			await expect(window.locator("#btn-pause-resume-seq")).toBeVisible();
			await expect(window.locator("#btn-pause-resume-seq")).toBeDisabled();
			await expect(window.locator("#seq-pause-banner")).toBeHidden();

			// Import the custom pause sequence
			await electronApp.evaluate(({ dialog }, targetPath) => {
				dialog.showOpenDialog = async () => ({
					canceled: false,
					filePaths: [targetPath],
				});
			}, pauseCustomPath);

			await window.locator("#btn-clear-seq-log").click();
			await window.locator("#btn-import-custom-seq").click();
			await expect(window.locator("#seq-select")).toHaveValue(
				"CUSTOM-PAUSE-01",
				{ timeout: 5000 },
			);

			await window.locator("#seq-hw-version").selectOption("v2");
			simulatorCluster.expectedRedundantVersion = "v2";

			// --- Part A: Pause via bench.pause("Inspect coil") -> Resume via #btn-pause-resume-seq -> PASS + Safe Teardown ---
			const i01BeforeRun1 = simulatorCluster.getWriteHistory(1, 1).length;
			await window.locator("#btn-start-seq").click();

			if (await window.locator("#modal-test-metadata").isVisible()) {
				await window.locator("#input-mpcs-serial").fill("TEST-MPCS-001");
				await window.locator("#input-loco-number").fill("TEST-LOCO-001");
				await window.locator("#input-tested-by").fill("Test Engineer");
				await window.locator("#input-tester-id").fill("TE-001");
				await window.locator("#btn-modal-proceed").click();
			}

			// Verify PAUSED badge, visible pause banner with message, and single Resume button state
			await expect(window.locator("#seq-verdict-badge")).toHaveText("PAUSED", {
				timeout: 10000,
			});
			await expect(window.locator("#seq-pause-banner")).toBeVisible();
			await expect(window.locator("#seq-pause-banner")).toContainText(
				"Inspect coil",
			);
			await expect(visibleResumeButtons).toHaveCount(1);
			await expect(window.locator("#btn-pause-resume-seq")).toBeEnabled();
			await expect(window.locator("#btn-pause-resume-seq")).toContainText(
				"Resume",
			);
			await expect(window.locator("#btn-pause-resume-seq")).toHaveClass(
				/is-paused/,
			);
			await expect(window.locator("#btn-stop-seq")).toBeVisible();
			await expect(window.locator("#btn-stop-seq")).toBeEnabled();

			// Verify IPC status reflects pause state
			const pausedStatus = await window.evaluate(() =>
				window.api.getSequenceStatus(),
			);
			expect(pausedStatus).toMatchObject({
				isRunning: true,
				isPaused: true,
				pauseMessage: "Inspect coil",
			});

			// Verify first coil (I-00 / Board 1 Coil 0) is held energized while second coil (I-01 / Board 1 Coil 1) has NOT fired yet
			expect(simulatorCluster.getCoil(1, 0)).toBe(true);
			expect(simulatorCluster.getCoil(1, 1)).toBe(false);
			expect(
				simulatorCluster
					.getWriteHistory(1, 1)
					.slice(i01BeforeRun1)
					.some((w) => Boolean(w.value) === true),
			).toBe(false);

			// Click the single visible Resume button
			await visibleResumeButtons.click();

			// Sequence completes with PASS, pause banner hides, and Safe Teardown clears both coils
			await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
				timeout: 10000,
			});
			await expect(window.locator("#seq-pause-banner")).toBeHidden();
			await expect(visibleResumeButtons).toHaveCount(0);
			await expect(window.locator("#btn-pause-resume-seq")).toBeDisabled();
			await expect(window.locator("#btn-pause-resume-seq")).toContainText(
				"Pause",
			);

			const i01Run1Writes = simulatorCluster
				.getWriteHistory(1, 1)
				.slice(i01BeforeRun1);
			expect(i01Run1Writes.some((w) => Boolean(w.value) === true)).toBe(true);
			expect(simulatorCluster.getCoil(1, 0)).toBe(false);
			expect(simulatorCluster.getCoil(1, 1)).toBe(false);

			const run1Log = await window.locator("#seq-log-box").textContent();
			expect(run1Log).toContain("[Harness] PAUSED: Inspect coil");
			expect(run1Log).toContain("[Harness] RESUMED");

			// --- Part B: Emergency Stop (#btn-stop-seq) while paused aborts cleanly & de-energizes held coils ---
			const i01BeforeRun2 = simulatorCluster.getWriteHistory(1, 1).length;
			await window.locator("#btn-start-seq").click();

			await expect(window.locator("#seq-verdict-badge")).toHaveText("PAUSED", {
				timeout: 10000,
			});
			await expect(window.locator("#seq-pause-banner")).toBeVisible();
			await expect(visibleResumeButtons).toHaveCount(1);
			expect(simulatorCluster.getCoil(1, 0)).toBe(true);
			expect(simulatorCluster.getCoil(1, 1)).toBe(false);

			// Click Emergency Stop while paused
			await window.locator("#btn-stop-seq").click();

			await expect(window.locator("#seq-verdict-badge")).toHaveText("ABORTED", {
				timeout: 10000,
			});
			await expect(window.locator("#seq-pause-banner")).toBeHidden();
			await expect(visibleResumeButtons).toHaveCount(0);
			await expect(window.locator("#btn-pause-resume-seq")).toBeDisabled();

			// Held coil I-00 must be de-energized by Safe Teardown and I-01 must never have fired in Run 2
			expect(simulatorCluster.getCoil(1, 0)).toBe(false);
			expect(simulatorCluster.getCoil(1, 1)).toBe(false);
			expect(
				simulatorCluster
					.getWriteHistory(1, 1)
					.slice(i01BeforeRun2)
					.some((w) => Boolean(w.value) === true),
			).toBe(false);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
