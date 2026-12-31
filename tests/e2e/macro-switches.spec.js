const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
const electronPath = require("electron");
const path = require("path");
const {
	ModbusSimulatorCluster,
	NUM_BOARDS,
} = require("../mpcs-8board-simulator");
const MS = require("../../src/renderer/macro-switches");
const { confirmAppDialog } = require("./helpers/dialog-helper");

/**
 * Wait up to `timeout` ms for `predicate()` to return true.
 */
async function waitFor(predicate, timeout = 10000, intervalMs = 250) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await predicate()) return true;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	return false;
}

/** Map an "I-N" pin tag to { board, addr } for simulator coil inspection. */
function pinLocation(pinTag) {
	const t = MS.resolvePinTarget(pinTag);
	return { board: t.devId, addr: t.address, guiId: t.guiId };
}

/** All active-HIGH pins of the master, expressed as guiIds. */
const MASTER = MS.getMacroDefinition("all-initial-healthy");
const MASTER_HIGH_PINS = Object.keys(MASTER.onPins).filter(
	(t) => MASTER.onPins[t] === 1,
);
const MASTER_LOW_PINS = Object.keys(MASTER.onPins).filter(
	(t) => MASTER.onPins[t] === 0,
);

test.describe("WAG-5 Latched Macro Switches E2E", () => {
	let electronApp;
	let window;
	let simulatorCluster;

	/** Read a switch element's numeric value in the renderer. */
	const readSwitch = (guiId) =>
		window.evaluate((id) => {
			const el = document.getElementById(id);
			return el ? Number(el.value) : null;
		}, guiId);

	/** Read a macro button's data-state attribute. */
	const macroState = (macroId) =>
		window.locator(`#macro-${macroId}`).getAttribute("data-state");

	/** Simulator coil state for an I-N pin. */
	const simCoil = (pinTag) => {
		const { board, addr } = pinLocation(pinTag);
		return simulatorCluster.getCoil(board, addr);
	};

	/** Wait until the UI switch value equals `expected`. */
	const waitForSwitch = async (guiId, expected) =>
		waitFor(async () => (await readSwitch(guiId)) === expected, 10000);

	test.beforeAll(async () => {
		simulatorCluster = new ModbusSimulatorCluster();
		await simulatorCluster.startAll();
		await new Promise((r) => setTimeout(r, 1500));

		const env = { ...process.env, MPCS_TEST_AUTO_SESSION: "1" };
		delete env.ELECTRON_RUN_AS_NODE;
		electronApp = await electron.launch({
			executablePath: electronPath,
			args: [path.join(__dirname, "..", "..", "src", "main.js")],
			env,
		});
		window = await electronApp.firstWindow();
		window.on("pageerror", (err) =>
			console.log(`[RENDERER PAGEERROR] ${err.message}`),
		);
		window.on("console", (msg) => {
			if (msg.type() === "error" || msg.type() === "warning") {
				console.log(`[RENDERER ${msg.type()}] ${msg.text()}`);
			}
		});
		await window.waitForLoadState("domcontentloaded");
		await window.evaluate(() => {
			localStorage.removeItem("manual_dashboard_interlock_enabled");
			localStorage.removeItem("manual_dashboard_label_version");
			localStorage.removeItem("sequence_loco_type");
			localStorage.removeItem("sequence_loco_sel3");
			localStorage.removeItem("sequence_loco_sel4");
		});
		await window.reload();
		await window.waitForLoadState("domcontentloaded");

		await window.waitForSelector("#network-interface-select");
		await window.evaluate(async () => {
			const selectEl = document.getElementById("network-interface-select");
			if (selectEl) {
				const opt = Array.from(selectEl.options).find(
					(o) => o.value === "127.0.0.1",
				);
				if (!opt) {
					const o = document.createElement("option");
					o.value = "127.0.0.1";
					o.textContent = "Loopback - 127.0.0.1";
					selectEl.appendChild(o);
				}
				selectEl.value = "127.0.0.1";
				selectEl.dispatchEvent(new Event("change"));
			}
		});

		await window.evaluate(async (maxBoards) => {
			const existing = await window.api.getDevices();
			for (const d of existing) {
				if (d.id > maxBoards) await window.api.deleteDevice(d.id);
			}
			await window.api.resetAllDesiredStates();
		}, NUM_BOARDS);

		const boardPorts = simulatorCluster.getAllBoardPorts();
		for (let i = 0; i < NUM_BOARDS; i++) {
			const boardId = i + 1;
			await window.evaluate(
				async (device) => {
					await window.api.addDevice(device);
				},
				{
					display_name: `MPCS_Board_${boardId}`,
					ip: "127.0.0.1",
					port: boardPorts[i],
					key1: null,
					key2: null,
					id: boardId,
				},
			);
		}

		const connected = await waitFor(async () => {
			const devices = await window.evaluate(() => window.api.getDevices());
			const ours = devices.filter((d) => d.id >= 1 && d.id <= NUM_BOARDS);
			return (
				ours.length === NUM_BOARDS &&
				ours.every(
					(d) => d.ip === "127.0.0.1" && d.port === boardPorts[d.id - 1],
				)
			);
		}, 20000);
		expect(connected, "All 8 boards registered on loopback").toBe(true);

		const probe = await window.evaluate(() => ({
			msType: typeof window.MacroSwitches,
			msDefCount: window.MacroSwitches
				? window.MacroSwitches.MACRO_DEFINITIONS.length
				: -1,
			buttons: document.querySelectorAll(".v2-macro-btn").length,
			gridInitialChildren: document.getElementById("macro-grid-initial-healthy")
				?.children.length,
			gridMultiChildren: document.getElementById("macro-grid-multi-di")
				?.children.length,
		}));
		console.log(`[MACRO PROBE] ${JSON.stringify(probe)}`);

		// MPCS_TEST_AUTO_SESSION seeds hardware_version=v3, so V3 labels are already active
		// (the retired #btn-label-v3 toggle no longer exists). Interlock ON for commissioning.
		await expect(window.locator("#active-session-bar")).toContainText("MPCS V3");
		const interlock = window.locator("#btn-manual-interlock");
		if ((await interlock.textContent()).includes("OFF")) {
			await interlock.click();
		}
		await expect(interlock).toContainText("ON");
	});

	test.afterAll(async () => {
		if (electronApp) await electronApp.close();
		if (simulatorCluster) await simulatorCluster.stopAll();
	});

	test("master All Initial Healthy latches all 44 pins and unlatches the 42 OFF-pins only", async () => {
		// Ensure a clean baseline: unlatch master if currently ON
		const baseline = await macroState("all-initial-healthy");
		if (baseline === "on") {
			await window.locator("#macro-all-initial-healthy").click();
			await expect(
				window.locator("#macro-all-initial-healthy"),
			).toHaveAttribute("data-state", "off");
		}

		// LATCH
		await window.locator("#macro-all-initial-healthy").click();
		await expect(window.locator("#macro-all-initial-healthy")).toHaveAttribute(
			"data-state",
			"on",
		);

		// 39 active-HIGH UI switches are 1
		for (const pin of MASTER_HIGH_PINS) {
			const { guiId } = pinLocation(pin);
			expect(await readSwitch(guiId), `${pin} UI`).toBe(1);
		}
		// 5 LOW pins are 0 on UI
		for (const pin of MASTER_LOW_PINS) {
			const { guiId } = pinLocation(pin);
			expect(await readSwitch(guiId), `${pin} UI`).toBe(0);
		}

		// Simulator coils for Boards 1-7 match the exact V2 coil map
		for (const pin of MASTER_HIGH_PINS) {
			expect(simCoil(pin), `${pin} sim`).toBe(true);
		}
		for (const pin of MASTER_LOW_PINS) {
			expect(simCoil(pin), `${pin} sim`).toBe(false);
		}

		// All 6 child macros + master are "on"
		for (const childId of MASTER.childIds) {
			await expect(window.locator(`#macro-${childId}`)).toHaveAttribute(
				"data-state",
				"on",
			);
		}

		// UNLATCH
		await window.locator("#macro-all-initial-healthy").click();
		await expect(window.locator("#macro-all-initial-healthy")).toHaveAttribute(
			"data-state",
			"off",
		);
		for (const pin of MASTER_HIGH_PINS) {
			const { guiId } = pinLocation(pin);
			expect(await readSwitch(guiId), `${pin} UI after unlatch`).toBe(0);
			expect(simCoil(pin), `${pin} sim after unlatch`).toBe(false);
		}
		// Safety pins are never driven OFF by the master
		expect(simCoil("I-85")).toBe(false);
		expect(simCoil("I-55")).toBe(false);
		await expect(window.locator("#macro-emergency-low")).toHaveAttribute(
			"data-state",
			"on",
		);
	});

	test("child manual toggle drops the group to 'partial' and re-latch restores it", async () => {
		await window.locator("#macro-gr-health").click();
		await expect(window.locator("#macro-gr-health")).toHaveAttribute(
			"data-state",
			"on",
		);
		expect(await readSwitch("do-2-3")).toBe(1);

		// Manually drop I-19 (do-2-3)
		await window.locator("#do-2-3").click();
		await expect(window.locator("#macro-gr-health")).toHaveAttribute(
			"data-state",
			"partial",
		);

		// Re-latch
		await window.locator("#macro-gr-health").click();
		expect(await waitForSwitch("do-2-3", 1)).toBe(true);
		await expect(window.locator("#macro-gr-health")).toHaveAttribute(
			"data-state",
			"on",
		);
		expect(simCoil("I-19")).toBe(true);

		// Cleanup
		await window.locator("#macro-gr-health").click();
		await expect(window.locator("#macro-gr-health")).toHaveAttribute(
			"data-state",
			"off",
		);
	});

	test("Emergency & No-Volt (LOW) safety guard keeps I-85 and I-55 at 0", async () => {
		// Clicking when already LOW is a no-op for the safety group
		await window.locator("#macro-emergency-low").click();
		expect(await readSwitch("do-6-5")).toBe(0);
		expect(await readSwitch("do-4-7")).toBe(0);
		expect(simCoil("I-85")).toBe(false);
		expect(simCoil("I-55")).toBe(false);

		// Inject a fault: manually raise I-85
		await window.locator("#do-6-5").click();
		await expect(window.locator("#macro-emergency-low")).toHaveAttribute(
			"data-state",
			"partial",
		);

		// Clicking the safety macro forces I-85 back to LOW on UI and simulator
		await window.locator("#macro-emergency-low").click();
		expect(await waitForSwitch("do-6-5", 0)).toBe(true);
		expect(simCoil("I-85")).toBe(false);
		await expect(window.locator("#macro-emergency-low")).toHaveAttribute(
			"data-state",
			"on",
		);
	});

	test("Section B multi-DI latches (bl-key, blvmt, blcp) drive both UI and simulator coils", async () => {
		const cases = [
			{ id: "bl-key", pins: ["I-48", "I-72", "I-108"] },
			{ id: "blvmt", pins: ["I-15", "I-109"] },
			{ id: "blcp", pins: ["I-17", "I-110"] },
		];
		for (const c of cases) {
			await window.locator(`#macro-${c.id}`).click();
			await expect(window.locator(`#macro-${c.id}`)).toHaveAttribute(
				"data-state",
				"on",
			);
			for (const pin of c.pins) {
				const { guiId } = pinLocation(pin);
				expect(await readSwitch(guiId), `${c.id} ${pin} UI`).toBe(1);
				expect(simCoil(pin), `${c.id} ${pin} sim`).toBe(true);
			}

			await window.locator(`#macro-${c.id}`).click();
			await expect(window.locator(`#macro-${c.id}`)).toHaveAttribute(
				"data-state",
				"off",
			);
			for (const pin of c.pins) {
				const { guiId } = pinLocation(pin);
				expect(await readSwitch(guiId), `${c.id} ${pin} UI off`).toBe(0);
				expect(simCoil(pin), `${c.id} ${pin} sim off`).toBe(false);
			}
		}
	});

	test("MP handle mutual exclusion: mp-up -> mp-down -> unlatch mp-down", async () => {
		await window.locator("#macro-mp-up").click();
		await expect(window.locator("#macro-mp-up")).toHaveAttribute(
			"data-state",
			"on",
		);
		expect(simCoil("I-30")).toBe(true);
		expect(simCoil("I-26")).toBe(true);
		expect(simCoil("I-29")).toBe(false);

		await window.locator("#macro-mp-down").click();
		await expect(window.locator("#macro-mp-down")).toHaveAttribute(
			"data-state",
			"on",
		);
		await expect(window.locator("#macro-mp-up")).toHaveAttribute(
			"data-state",
			"off",
		);
		expect(simCoil("I-30")).toBe(true);
		expect(simCoil("I-29")).toBe(true);
		expect(simCoil("I-26")).toBe(false);

		await window.locator("#macro-mp-down").click();
		await expect(window.locator("#macro-mp-down")).toHaveAttribute(
			"data-state",
			"off",
		);
		expect(simCoil("I-30")).toBe(false);
		expect(simCoil("I-26")).toBe(false);
		expect(simCoil("I-29")).toBe(false);
	});

	test("MPS shunt cumulative ladder across mps-1..mps-4 then unlatch", async () => {
		const ladder = ["mps-1", "mps-2", "mps-3", "mps-4"];
		const expectedHigh = {
			"mps-1": ["I-38"],
			"mps-2": ["I-38", "I-39"],
			"mps-3": ["I-38", "I-39", "I-40"],
			"mps-4": ["I-38", "I-39", "I-40", "I-41"],
		};
		for (const id of ladder) {
			await window.locator(`#macro-${id}`).click();
			await expect(window.locator(`#macro-${id}`)).toHaveAttribute(
				"data-state",
				"on",
			);
			for (const pin of ["I-38", "I-39", "I-40", "I-41"]) {
				const high = expectedHigh[id].includes(pin);
				expect(simCoil(pin), `${id} ${pin}`).toBe(high);
			}
		}

		await window.locator("#macro-mps-4").click();
		await expect(window.locator("#macro-mps-4")).toHaveAttribute(
			"data-state",
			"off",
		);
		for (const pin of ["I-38", "I-39", "I-40", "I-41"]) {
			expect(simCoil(pin), `mps-4 off ${pin}`).toBe(false);
		}
	});

	test("macro state survives Reset to Default and the panel collapse toggle persists", async () => {
		await window.locator("#macro-loco-wag5").click();
		await expect(window.locator("#macro-loco-wag5")).toHaveAttribute(
			"data-state",
			"on",
		);

		await window.locator("#btn-reset-desired").click();
		await confirmAppDialog(window);
		// Reset restores V2/V3 defaults; loco-wag5 I-80 is part of that default set
		await expect(window.locator("#macro-loco-wag5")).toHaveAttribute(
			"data-state",
			"on",
		);
		await expect(window.locator("#macro-emergency-low")).toHaveAttribute(
			"data-state",
			"on",
		);

		// Collapse the panel and verify persistence across a reload
		await window.locator("#btn-toggle-macro-panel").click();
		await expect(window.locator("#btn-toggle-macro-panel")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		await window.reload();
		await window.waitForLoadState("domcontentloaded");
		await expect(window.locator("#btn-toggle-macro-panel")).toHaveAttribute(
			"aria-expanded",
			"false",
		);

		// Re-expand for later tests
		await window.locator("#btn-toggle-macro-panel").click();
		await expect(window.locator("#btn-toggle-macro-panel")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
	});
});
