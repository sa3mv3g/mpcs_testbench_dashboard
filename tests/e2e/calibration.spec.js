const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
const electronPath = require("electron");
const path = require("path");
const { CalibrationPage } = require("./pages/CalibrationPage");

test.describe("Calibration Dashboard E2E", () => {
	let electronApp;
	let window;
	let calPage;

	test.beforeAll(async () => {
		electronApp = await electron.launch({
			executablePath: electronPath,
			args: [path.join(__dirname, "..", "..", "src", "main.js")],
			env: { ...process.env, MPCS_TEST_AUTO_SESSION: "1" },
		});
		window = await electronApp.firstWindow();
		calPage = new CalibrationPage(window);

	});

	test.afterAll(async () => {
		await electronApp.close();
	});

	test("Curve fitting math logic execution via DOM", async () => {
		// Because a full setup requires creating a device, registering raw registers,
		// and mapping them to a signal, we bypass the DB prerequisites and test the DOM math engine directly
		await calPage.navigateToCalibration();

		// Fill Data Point 1
		await calPage.fillDataPoint(0, 1, 3);

		// Fill Data Point 2
		await calPage.fillDataPoint(1, 5, 11);

		// Execute Calculation (y = 2x + 1)
		await calPage.calculateLine(0.5);

		await expect(calPage.calcM).toHaveValue("2.0000");
		await expect(calPage.calcC).toHaveValue("1.0000");
	});

	// FIXME (Phase 2 exception): this fixture creates a device, raw registers, and a signal through the
	// hidden legacy Device Registry / Raw Registers panels, whose tabs are commented out in index.html.
	// The tab strip cannot reach them, so the fixture cannot be built through the UI. Re-enable once the
	// fixture is seeded via the test DB or the legacy panels get a test-only navigation hook (see ADR 0004 §6).
	test.fixme("Selecting a mapped analog-in signal reads its live calibration registers via IPC", async () => {
		// Real fixture: the simulator must be running on 127.0.0.1:502 (see signal-mapping-and-io.spec.js).
		// Create a device, raw holding registers for scale/offset/deadzone, and an analog-in signal.
		await window.locator("#tab-device-registry").click();
		await window.locator("#device-registry").waitFor({ state: "visible" });
		await window.locator("#dev-name").fill("CalFixtureDevice");
		await window.locator("#dev-ip").fill("127.0.0.1");
		await window.locator("#dev-port").fill("502");
		await window.locator("#dev-key1").fill("128");
		await window.locator("#dev-key2").fill("129");
		await window.locator("#btn-save-device").click();

		await window.locator("#tab-raw-registers").click();
		await window.locator("#raw-registers").waitFor({ state: "visible" });
		await window
			.locator("#raw-dev-list button", { hasText: "Select" })
			.first()
			.click();
		for (const [addr, desc] of [
			[2, "cal_scale"],
			[4, "cal_offset"],
			[6, "cal_deadzone"],
		]) {
			await window.locator("#raw-reg-type").selectOption("holding");
			await window.locator("#raw-reg-addr").fill(String(addr));
			await window.locator("#raw-reg-desc").fill(desc);
			await window.locator("#btn-save-raw-reg").click();
		}

		await window.locator("#tab-signal-mapping").click();
		await window.locator("#signal-mapping").waitFor({ state: "visible" });
		await window.locator("#cal-sig-label").fill("CAL-FIXTURE");
		await window.locator("#cal-sig-type").selectOption("analog-in");
		await window
			.locator("#cal-sig-device")
			.selectOption({ label: "CalFixtureDevice (127.0.0.1)" });
		await window.locator("#cal-sig-read").selectOption({ value: "2" });
		await window.locator("#cal-sig-scale").selectOption({ value: "2" });
		await window.locator("#cal-sig-offset").selectOption({ value: "4" });
		await window.locator("#cal-sig-deadzone").selectOption({ value: "6" });
		await window.locator("#btn-save-signal").click();

		// Select the mapped signal from the calibration target list (real IPC read, no mock).
		await calPage.navigateToCalibration();
		const row = window.locator("#cal-target-list tr", { hasText: "CAL-FIXTURE" }).first();
		await expect(row).toBeVisible();
		await row.locator("button", { hasText: "Select" }).click();

		await expect(calPage.activeTarget).toContainText("CAL-FIXTURE");
		// Values are read from the simulator; assert they are populated with numeric readings, not the "--" placeholder.
		await expect(window.locator("#cal-active-m")).not.toHaveText("--", { timeout: 5000 });
		await expect(window.locator("#cal-active-m")).not.toHaveText("reading...", { timeout: 5000 });
	});
});
