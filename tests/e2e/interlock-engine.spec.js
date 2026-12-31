const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
const electronPath = require("electron");
const path = require("node:path");
const {
	ModbusSimulatorCluster,
	NUM_BOARDS,
} = require("../mpcs-8board-simulator");
const { resolveSignal } = require("../../src/sequence-engine/signal-map");
const { confirmAppDialog } = require("./helpers/dialog-helper");

/** Poll `predicate` until true or timeout. */
async function waitFor(predicate, timeout = 10000, intervalMs = 200) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await predicate()) return true;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	return false;
}

/** Map an I-XX / O-XX tag to simulator board + address. */
function coilLocation(tag) {
	const r = resolveSignal(tag);
	return { board: r.devId, addr: r.address };
}

test.describe("Generic Interlocking Engine E2E", () => {
	let electronApp;
	let window;
	let sim;

	const simCoil = (tag) => {
		const { board, addr } = coilLocation(tag);
		return sim.getCoil(board, addr);
	};

	/** Drive an MPCS output bit (O-XX) on the simulator cluster. */
	const setOutput = (tag, val) => {
		sim._setMpcsOutput(Number(tag.slice(2)), val);
	};

	const readSwitch = (guiId) =>
		window.evaluate((id) => {
			const el = document.getElementById(id);
			return el ? Number(el.value) : null;
		}, guiId);

	const waitSwitch = (guiId, expected, timeout = 5000) =>
		waitFor(async () => (await readSwitch(guiId)) === expected, timeout);

	const o2iButton = () => window.locator("#btn-manual-o2i-interlock");
	const i2iButton = () => window.locator("#btn-manual-interlock");

	const setO2I = async (on) => {
		const isOn = (await o2iButton().getAttribute("class")).includes("active");
		if (isOn !== on) await o2iButton().click();
		if (on) await expect(o2iButton()).toHaveClass(/active/);
		else await expect(o2iButton()).not.toHaveClass(/active/);
	};

	test.beforeAll(async () => {
		sim = new ModbusSimulatorCluster();
		await sim.startAll();
		await new Promise((r) => setTimeout(r, 1500));

		const env = { ...process.env, MPCS_TEST_AUTO_SESSION: "1" };
		delete env.ELECTRON_RUN_AS_NODE;
		electronApp = await electron.launch({
			executablePath: electronPath,
			args: [path.join(__dirname, "..", "..", "src", "main.js")],
			env,
		});
		window = await electronApp.firstWindow();
		await window.waitForLoadState("domcontentloaded");
		await window.evaluate(() => {
			localStorage.removeItem("manual_dashboard_interlock_enabled");
			localStorage.removeItem("manual_dashboard_o2i_interlock_enabled");
		});
		await window.reload();
		await window.waitForLoadState("domcontentloaded");

		await window.waitForSelector("#network-interface-select");
		await window.evaluate(async (maxBoards) => {
			const selectEl = document.getElementById("network-interface-select");
			if (selectEl) {
				if (
					!Array.from(selectEl.options).some((o) => o.value === "127.0.0.1")
				) {
					const o = document.createElement("option");
					o.value = "127.0.0.1";
					o.textContent = "Loopback - 127.0.0.1";
					selectEl.appendChild(o);
				}
				selectEl.value = "127.0.0.1";
				selectEl.dispatchEvent(new Event("change"));
			}
			const existing = await window.api.getDevices();
			for (const d of existing) {
				if (d.id > maxBoards) await window.api.deleteDevice(d.id);
			}
			await window.api.resetAllDesiredStates();
			await window.api.resetInterlockRulesToDefaults();
		}, NUM_BOARDS);

		const ports = sim.getAllBoardPorts();
		for (let i = 0; i < NUM_BOARDS; i++) {
			await window.evaluate(async (device) => window.api.addDevice(device), {
				display_name: `MPCS_Board_${i + 1}`,
				ip: "127.0.0.1",
				port: ports[i],
				key1: null,
				key2: null,
				id: i + 1,
			});
		}

		const connected = await waitFor(async () => {
			const devices = await window.evaluate(() => window.api.getDevices());
			return (
				devices.filter((d) => d.id >= 1 && d.id <= NUM_BOARDS).length ===
				NUM_BOARDS
			);
		}, 20000);
		expect(connected, "all 8 simulated boards registered").toBe(true);

		await expect(window.locator("#active-session-bar")).toContainText(
			"MPCS V3",
		);
		if ((await i2iButton().textContent()).includes("OFF"))
			await i2iButton().click();
		await expect(i2iButton()).toContainText("ON");
	});

	test.afterAll(async () => {
		if (electronApp) await electronApp.close();
		if (sim) await sim.stopAll();
	});

	test.beforeEach(async () => {
		// Ensure Manual Dashboard v2 is active, O->I toggle OFF, and baseline outputs cleared.
		await window.locator("#tab-manual-v2").click();
		await setO2I(false);
		for (const tag of [
			"O-00",
			"O-02",
			"O-05",
			"O-06",
			"O-10",
			"O-11",
			"O-12",
			"O-13",
		]) {
			setOutput(tag, 0);
		}
		await new Promise((r) => setTimeout(r, 400));
	});

	test("default startup state: I->I ON, O->I OFF", async () => {
		await expect(i2iButton()).toHaveClass(/active/);
		await expect(o2iButton()).not.toHaveClass(/active/);
		await expect(o2iButton()).toContainText("Auto-Feedback (O→I): OFF");
	});

	test("O->I OFF: O-05 rising does NOT drive I-66", async () => {
		await setO2I(false);
		setOutput("O-05", 1);
		await new Promise((r) => setTimeout(r, 1000));
		expect(simCoil("I-66")).toBe(false);
		expect(await readSwitch("do-5-2")).toBe(0);
	});

	test("baseline safety: O-05 already HIGH when O->I enabled does not fire I-66", async () => {
		setOutput("O-05", 1);
		await new Promise((r) => setTimeout(r, 600));
		await setO2I(true);
		await new Promise((r) => setTimeout(r, 800));
		expect(simCoil("I-66")).toBe(false);
		expect(await readSwitch("do-5-2")).toBe(0);
	});

	test("live O->I: O-05 rising energizes I-66 (coil + UI), falling clears it", async () => {
		await setO2I(true);
		await new Promise((r) => setTimeout(r, 400));
		setOutput("O-05", 0);
		await new Promise((r) => setTimeout(r, 400));

		setOutput("O-05", 1);
		expect(await waitFor(() => simCoil("I-66") === true, 2000)).toBe(true);
		expect(await waitSwitch("do-5-2", 1, 2000)).toBe(true);

		setOutput("O-05", 0);
		expect(await waitFor(() => simCoil("I-66") === false, 2000)).toBe(true);
		expect(await waitSwitch("do-5-2", 0, 2000)).toBe(true);
	});

	test("rules editor: add custom O->I rule, persist, fire live, disable/delete, reset defaults", async () => {
		await window.locator("#btn-interlock-rules").click();
		await expect(window.locator("#modal-interlock-rules")).toBeVisible();

		await window.locator("#btn-add-interlock-rule").click();
		await expect(window.locator("#interlock-rule-form")).toBeVisible();
		await window.locator("#interlock-form-name").fill("E2E O-02 -> I-77");
		await window.locator("#interlock-form-type").selectOption("O_TO_I");
		await window.locator("#interlock-form-source").selectOption("O-02");
		await window.locator("#interlock-form-edge").selectOption("rising");
		// openRuleForm already creates one target row; select I-77 = 1 on it.
		const firstTargetRow = window
			.locator("#interlock-form-targets .interlock-target-row")
			.first();
		await firstTargetRow.locator(".interlock-target-tag").selectOption("I-77");
		await firstTargetRow.locator(".interlock-target-value").selectOption("1");
		await window.locator("#btn-save-interlock-rule").click();
		await expect(window.locator("#interlock-rule-form")).toBeHidden({
			timeout: 5000,
		});

		const rules = await window.evaluate(() => window.api.listInterlockRules());
		const custom = rules.find((r) => r.name === "E2E O-02 -> I-77");
		expect(custom).toBeDefined();
		expect(custom.source_tag).toBe("O-02");
		expect(custom.targets[0].tag).toBe("I-77");
		expect(custom.targets[0].value).toBe(1);

		await window.locator("#btn-close-interlock-modal").click();
		await expect(window.locator("#modal-interlock-rules")).toBeHidden();
		await setO2I(true);

		setOutput("O-02", 0);
		await new Promise((r) => setTimeout(r, 400));
		setOutput("O-02", 1);
		expect(await waitFor(() => simCoil("I-77") === true, 3000)).toBe(true);
		expect(await waitSwitch("do-5-13", 1, 3000)).toBe(true);

		// Reset I-77 back to 0 (rising-only rule stays latched until cleared)
		await window.evaluate(async () => {
			const dev5 = (await window.api.getDevices()).find((d) => d.id === 5);
			await window.api.directWrite({
				ip: "127.0.0.1",
				port: dev5.port,
				fc: "writeCoil",
				address: 13,
				value: false,
				unitId: 5,
			});
			await window.api.setDesiredState("do-5-13", 0);
		});
		expect(await waitFor(() => simCoil("I-77") === false, 2000)).toBe(true);

		// Disable the rule in the Rules Editor UI and confirm it no longer fires.
		await window.locator("#btn-interlock-rules").click();
		await expect(window.locator("#modal-interlock-rules")).toBeVisible();
		const customRow = window.locator(
			`#interlock-rules-tbody tr[data-rule-id="${custom.id}"]`,
		);
		await expect(customRow).toBeVisible();
		await customRow.locator(".interlock-rule-enabled").uncheck();
		await window.locator("#btn-close-interlock-modal").click();

		setOutput("O-02", 0);
		await new Promise((r) => setTimeout(r, 400));
		setOutput("O-02", 1);
		await new Promise((r) => setTimeout(r, 800));
		expect(simCoil("I-77")).toBe(false);

		// Delete the custom rule via UI, then Reset Defaults via UI and verify 52 factory rules.
		await window.locator("#btn-interlock-rules").click();
		await expect(customRow).toBeVisible();
		await customRow.locator("button", { hasText: "Delete" }).click();
		await confirmAppDialog(window);
		await expect(customRow).toHaveCount(0, { timeout: 5000 });

		await window.locator("#btn-reset-interlock-rules").click();
		await confirmAppDialog(window);
		await expect
			.poll(
				async () =>
					(await window.evaluate(() => window.api.listInterlockRules())).length,
				{ timeout: 5000 },
			)
			.toBe(52);
		const after = await window.evaluate(() => window.api.listInterlockRules());
		expect(after.find((r) => r.name === "E2E O-02 -> I-77")).toBeUndefined();
		await window.locator("#btn-close-interlock-modal").click();
	});

	test("sequence isolation: O->I suspended during 07-dj-watchdog-negative; sequence still PASSES", async () => {
		test.setTimeout(60000);
		await setO2I(true);
		sim.expectedRedundantVersion = "v3";

		const negativeValue = await window.evaluate(() => {
			const opt = Array.from(
				document.querySelectorAll("#seq-select option"),
			).find(
				(o) =>
					/watchdog/i.test(o.textContent) && /negative/i.test(o.textContent),
			);
			return opt ? opt.value : null;
		});
		expect(
			negativeValue,
			"07-dj-watchdog-negative present in #seq-select",
		).not.toBeNull();
		await window.locator("#tab-sequence").click();
		await window.locator("#seq-select").selectOption(negativeValue);

		await window.locator("#btn-start-seq").click();

		// Wait until Main reports sequence active, then switch to Manual Dashboard to verify #manual-lockout
		const started = await waitFor(async () => {
			const st = await window.evaluate(() => window.api.getSequenceStatus());
			return Boolean(st?.isRunning);
		}, 10000);
		expect(started, "Sequence entered running state").toBe(true);

		await window.locator("#tab-manual-v2").click();
		await expect(window.locator("#manual-lockout")).toBeVisible({
			timeout: 5000,
		});

		// Verify manual write IPC is hard-blocked while sequence is active
		const blockedRes = await window.evaluate(async () => {
			const dev5 = (await window.api.getDevices()).find((d) => d.id === 5);
			return window.api.directWrite({
				ip: "127.0.0.1",
				port: dev5.port,
				fc: "writeCoil",
				address: 2,
				value: true,
				unitId: 5,
			});
		});
		expect(blockedRes).toMatchObject({
			success: false,
			code: "SEQUENCE_ACTIVE",
		});

		// Switch back to Sequence tab and confirm TC-07 PASSES (O->I did NOT inject DJ_FB I-60)
		await window.locator("#tab-sequence").click();
		await expect(window.locator("#seq-verdict-badge")).toHaveText("PASS", {
			timeout: 30000,
		});
		await expect(window.locator("#seq-status-text")).not.toContainText(/FAIL/i);

		// Post-sequence teardown: #manual-lockout hides and Manual Dashboard controls resync cleanly
		await window.locator("#tab-manual-v2").click();
		await expect(window.locator("#manual-lockout")).toBeHidden({
			timeout: 10000,
		});
		expect(await waitSwitch("do-4-12", 0, 5000)).toBe(true); // I-60 DJ_NO1 = 0
		expect(await waitSwitch("do-5-7", 0, 5000)).toBe(true); // I-71 CHBA = 0
	});
});
