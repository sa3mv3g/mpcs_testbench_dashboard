/**
 * E2E: Startup Session Setup UX (plans/startup-session-setup-ux.md).
 *
 * Launches the real Electron app WITHOUT MPCS_TEST_AUTO_SESSION so the real startup gate
 * is exercised. Each describe block gets an isolated, freshly created userData directory via
 * MPCS_TEST_USER_DATA (test-only hook in src/main.js) so SQLite session state is deterministic.
 */
const { _electron: electron, test, expect } = require("@playwright/test");
const electronPath = require("electron");
const path = require("path");
const os = require("os");
const fs = require("fs");
const {
	DEFAULT_SESSION,
	selectCard,
	fillSessionForm,
	editSession,
	enterBenchMode,
	readSessionBarChips,
} = require("./helpers/session-helper");

const MAIN_JS = path.join(__dirname, "..", "..", "src", "main.js");

function makeUserDataDir(label) {
	return fs.mkdtempSync(path.join(os.tmpdir(), `mpcs-session-e2e-${label}-`));
}

function removeUserDataDir(dir) {
	try {
		fs.rmSync(dir, { recursive: true, force: true });
	} catch (e) {
		console.log(`[session-setup] cleanup skipped for ${dir}: ${e.message}`);
	}
}

/** Launch the real app against an isolated userData dir with no auto-session bypass. */
async function launchApp(userDataDir) {
	const env = { ...process.env, MPCS_TEST_USER_DATA: userDataDir };
	delete env.MPCS_TEST_AUTO_SESSION;
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		executablePath: electronPath,
		args: [MAIN_JS],
		env,
	});
	const win = await app.firstWindow();
	await win.waitForLoadState("domcontentloaded");
	await win.waitForSelector("#modal-session-setup", { state: "visible", timeout: 20000 });
	return { app, win };
}

/** Collect native dialogs and renderer errors so tests can assert none occurred. */
function attachProbes(win, probe) {
	win.on("dialog", async (d) => {
		probe.dialogs.push(d.message());
		await d.dismiss();
	});
	win.on("pageerror", (err) => probe.pageErrors.push(err.message));
}

function newProbe() {
	return { dialogs: [], pageErrors: [] };
}

/**
 * Resize the BrowserWindow so the renderer's *inner* viewport equals w x h.
 * setContentSize targets the content area but the frame delta can differ, so we
 * iteratively correct the outer size by the measured inner-size error.
 */
async function resizeTo(app, win, w, h) {
	// createWindow enforces a 800x600 floor; lift it so 640x480 stress viewports can be
	// reached, then restore the production floor so UI-07 keeps checking the real minimum.
	await app.evaluate(({ BrowserWindow }) => {
		BrowserWindow.getAllWindows()[0].setMinimumSize(0, 0);
	});
	try {
		return await resizeToInner(app, win, w, h);
	} finally {
		await app.evaluate(({ BrowserWindow }) => {
			BrowserWindow.getAllWindows()[0].setMinimumSize(800, 600);
		});
	}
}

async function resizeToInner(app, win, w, h) {
	// Electron frame/DPI rounding can leave the inner viewport off by a pixel or two;
	// accept a small tolerance and return the measured size for assertions.
	const TOLERANCE = 2;
	let inner = { w: 0, h: 0 };
	for (let attempt = 0; attempt < 6; attempt++) {
		inner = await win.evaluate(() => ({
			w: window.innerWidth,
			h: window.innerHeight,
		}));
		if (Math.abs(inner.w - w) <= TOLERANCE && Math.abs(inner.h - h) <= TOLERANCE) {
			return inner;
		}
		await app.evaluate(
			({ BrowserWindow }, t) => {
				const bw = BrowserWindow.getAllWindows()[0];
				const [outerW, outerH] = bw.getSize();
				// Shift the outer size by the measured inner-size error.
				bw.setSize(outerW + (t.w - t.curW), outerH + (t.h - t.curH));
			},
			{ w, h, curW: inner.w, curH: inner.h },
		);
		await win.waitForTimeout(250);
	}
	const final = await win.evaluate(() => ({
		w: window.innerWidth,
		h: window.innerHeight,
	}));
	expect(
		Math.abs(final.w - w) <= TOLERANCE && Math.abs(final.h - h) <= TOLERANCE,
		`viewport resized to ${w}x${h} (got ${final.w}x${final.h})`,
	).toBe(true);
	return final;
}

test.describe.configure({ mode: "serial" });

// ---------------------------------------------------------------------------
// 1. Startup gate, inline validation, live DIP preview, confirmation, persistence
// ---------------------------------------------------------------------------
test.describe("Startup Session Gate (first run, configured, persistence)", () => {
	const userDataDir = makeUserDataDir("gate");
	const probe = newProbe();
	let app;
	let win;

	test.beforeAll(async () => {
		({ app, win } = await launchApp(userDataDir));
		attachProbes(win, probe);
	});

	test.afterAll(async () => {
		if (app) await app.close();
		removeUserDataDir(userDataDir);
	});

	test("opens #modal-session-setup automatically on launch", async () => {
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-modal-title")).toHaveText("MPCS Test Session Setup");
		// First-ever launch: MPCS Spec is explicitly unselected (no silent V2/V3 fallback)
		await expect(win.locator("input[name='session-spec']:checked")).toHaveCount(0);
	});

	test("Escape and backdrop click do NOT dismiss the unconfigured startup gate", async () => {
		await win.keyboard.press("Escape");
		await expect(win.locator("#modal-session-setup")).toBeVisible();

		await win.locator("#modal-session-setup").click({ position: { x: 5, y: 5 } });
		await expect(win.locator("#modal-session-setup")).toBeVisible();
	});

	test("retired controls do not exist in the DOM", async () => {
		for (const id of [
			"seq-hw-version",
			"seq-loco-type",
			"seq-loco-sel3",
			"seq-loco-sel4",
			"btn-label-v2",
			"btn-label-v3",
			"modal-test-metadata",
		]) {
			await expect(win.locator(`#${id}`), `#${id} must be removed`).toHaveCount(0);
		}
	});

	test("empty submit shows inline errors, no native alert(), and keeps the modal open", async () => {
		await win.locator("#btn-session-submit").click();

		await expect(win.locator("#err-session-spec")).toBeVisible();
		await expect(win.locator("#err-session-mpcs-serial")).toBeVisible();
		await expect(win.locator("#err-session-loco-number")).toBeVisible();
		await expect(win.locator("#err-session-tested-by")).toBeVisible();
		await expect(win.locator("#err-session-tester-id")).toBeVisible();
		await expect(win.locator("#session-footer-hint")).toHaveText(
			"Please complete the highlighted fields",
		);
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		expect(probe.dialogs, "no native alert/confirm dialogs").toEqual([]);
	});

	test("live DIP preview maps Loco/Aux/DBR selections to I-80..I-83", async () => {
		const cases = [
			{ loco: "WAG-5", bits: ["1", "0"] },
			{ loco: "WAG-7", bits: ["0", "0"] },
			{ loco: "WAP-4", bits: ["0", "1"] },
			{ loco: "WAM-4", bits: ["1", "1"] },
		];
		const cardIds = {
			"WAG-5": "card-loco-wag-5",
			"WAG-7": "card-loco-wag-7",
			"WAP-4": "card-loco-wap-4",
			"WAM-4": "card-loco-wam-4",
		};
		for (const c of cases) {
			await win.locator(`#${cardIds[c.loco]}`).click();
			await expect(win.locator("#dip-i80")).toHaveText(new RegExp(`I-80:\\s*${c.bits[0]}`));
			await expect(win.locator("#dip-i81")).toHaveText(new RegExp(`I-81:\\s*${c.bits[1]}`));
		}

		await win.locator("#card-aux-siv").click();
		await expect(win.locator("#dip-i82")).toHaveText(/I-82:\s*1/);
		await win.locator("#card-aux-arno").click();
		await expect(win.locator("#dip-i82")).toHaveText(/I-82:\s*0/);

		await win.locator("#card-dbr-vertical").click();
		await expect(win.locator("#dip-i83")).toHaveText(/I-83:\s*1/);
		await win.locator("#card-dbr-roof").click();
		await expect(win.locator("#dip-i83")).toHaveText(/I-83:\s*0/);
	});

	test("filling all 8 fields and submitting closes the gate and renders the Active Session Bar", async () => {
		// Set WAG-5 / ARNO / Roof-Mounted explicitly and V3 spec with provenance
		await fillSessionForm(win, { hardware_version: "v3" });
		await win.locator("#btn-session-submit").click();

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#active-session-bar")).toBeVisible();
		// Regression: bench row must not render alongside the configured chips row.
		await expect(win.locator("#session-bar-chips")).toBeVisible();
		await expect(win.locator("#session-bar-bench")).toBeHidden();
		await expect(win.locator("#btn-edit-session")).toBeVisible();
		const chips = (await readSessionBarChips(win)).join(" | ");
		for (const expected of [
			"MPCS V3",
			DEFAULT_SESSION.loco_type,
			DEFAULT_SESSION.aux_converter,
			`DBR: ${DEFAULT_SESSION.dbr_type}`,
			`Unit: ${DEFAULT_SESSION.mpcs_serial_number}`,
			`Loco: ${DEFAULT_SESSION.loco_number}`,
			`${DEFAULT_SESSION.tested_by} (${DEFAULT_SESSION.tester_id})`,
		]) {
			expect(chips, `session chip "${expected}"`).toContain(expected);
		}
		expect(probe.dialogs).toEqual([]);
	});

	test("Manual Dashboard signal labels follow the V3 spec from the session", async () => {
		await expect(win.locator("#btn-reset-desired")).toHaveAttribute("title", /V3/);
	});

	test("relaunch remembers the saved session and prefills the gate", async () => {
		await app.close();
		({ app, win } = await launchApp(userDataDir));
		attachProbes(win, probe);

		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-mpcs-serial")).toHaveValue(DEFAULT_SESSION.mpcs_serial_number);
		await expect(win.locator("#session-loco-number")).toHaveValue(DEFAULT_SESSION.loco_number);
		await expect(win.locator("#session-tested-by")).toHaveValue(DEFAULT_SESSION.tested_by);
		await expect(win.locator("#session-tester-id")).toHaveValue(DEFAULT_SESSION.tester_id);
		await expect(win.locator("#card-spec-v3 input")).toBeChecked();
		await expect(win.locator("#session-prefill-banner")).toBeVisible();
	});

	test("New Unit (Clear Serials) clears only MPCS Serial and LOCO Number", async () => {
		await win.locator("#btn-session-new-unit").click();

		await expect(win.locator("#session-mpcs-serial")).toHaveValue("");
		await expect(win.locator("#session-loco-number")).toHaveValue("");
		await expect(win.locator("#session-mpcs-serial")).toBeFocused();

		// Preserved fields
		await expect(win.locator("#session-tested-by")).toHaveValue(DEFAULT_SESSION.tested_by);
		await expect(win.locator("#session-tester-id")).toHaveValue(DEFAULT_SESSION.tester_id);
		await expect(win.locator("#card-spec-v3 input")).toBeChecked();
		await expect(win.locator("#card-loco-wag-5 input")).toBeChecked();
		await expect(win.locator("#card-aux-arno input")).toBeChecked();
		await expect(win.locator("#card-dbr-roof input")).toBeChecked();

		// Re-enter serials and save so the next describe starts configured
		await win.locator("#session-mpcs-serial").fill(DEFAULT_SESSION.mpcs_serial_number);
		await win.locator("#session-loco-number").fill(DEFAULT_SESSION.loco_number);
		await win.locator("#btn-session-submit").click();
		await expect(win.locator("#modal-session-setup")).toBeHidden();
		expect(probe.pageErrors).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// 2. Bench mode escape and strict action interception
// ---------------------------------------------------------------------------
test.describe("Bench Mode Escape & Action Interception", () => {
	const userDataDir = makeUserDataDir("bench");
	const probe = newProbe();
	let app;
	let win;

	test.beforeAll(async () => {
		({ app, win } = await launchApp(userDataDir));
		attachProbes(win, probe);
	});

	test.afterAll(async () => {
		if (app) await app.close();
		removeUserDataDir(userDataDir);
	});

	test("Skip for Calibration / Bench Check dismisses the gate and shows the amber bench bar", async () => {
		await enterBenchMode(win);
		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#session-bar-bench")).toBeVisible();
		await expect(win.locator("#session-bar-bench")).toContainText("Bench / Calibration Mode");
		await expect(win.locator("#active-session-bar")).toHaveClass(/is-bench/);
		// Regression: chips row must be hidden in bench mode; Edit/Configure stays visible.
		await expect(win.locator("#session-bar-bench")).toBeVisible();
		await expect(win.locator("#session-bar-chips")).toBeHidden();
		await expect(win.locator("#btn-edit-session")).toBeVisible();
	});

	test("Run Sequence in bench mode intercepts with a contextual banner; Escape drops the action", async () => {
		await win.locator("#tab-sequence").click();
		await expect(win.locator("#btn-start-seq")).toBeVisible();

		await win.locator("#btn-start-seq").click();
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-pending-banner")).toContainText(
			"Session setup is required before running tests or exporting reports.",
		);

		// Escape closes the intercept and drops the pending action (no run started)
		await win.keyboard.press("Escape");
		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#btn-start-seq")).toBeVisible();
		expect(probe.dialogs).toEqual([]);
	});

	test("Start Recording in bench mode intercepts, and valid save resumes the recording", async () => {
		await win.locator("#tab-manual-v2").click();
		await expect(win.locator("#btn-start-record")).toBeVisible();
		await win.locator("#btn-start-record").click();
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-pending-banner")).toContainText(
			"Session setup is required",
		);

		await fillSessionForm(win, { hardware_version: "v2" });
		await win.locator("#btn-session-submit").click();

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#active-session-bar")).toContainText("MPCS V2");
		// Recording resumed automatically: Stop button becomes visible, Start hidden
		await expect(win.locator("#btn-stop-record")).toBeVisible();
		await expect(win.locator("#btn-start-record")).toBeHidden();
		expect(probe.dialogs).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// 3. Mid-session editing & locking
// ---------------------------------------------------------------------------
test.describe("Mid-Session Editing & Locking", () => {
	const userDataDir = makeUserDataDir("edit");
	const probe = newProbe();
	let app;
	let win;

	test.beforeAll(async () => {
		({ app, win } = await launchApp(userDataDir));
		attachProbes(win, probe);
		await fillSessionForm(win, { hardware_version: "v3" });
		await win.locator("#btn-session-submit").click();
		await expect(win.locator("#modal-session-setup")).toBeHidden();
	});

	test.afterAll(async () => {
		if (app) await app.close();
		removeUserDataDir(userDataDir);
	});

	test("Edit Session opens edit mode; Escape dismisses without mutating state", async () => {
		const barBefore = await win.locator("#active-session-bar").innerText();

		await win.locator("#btn-edit-session").click();
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-modal-title")).toHaveText("Edit Test Session");
		await win.locator("#card-spec-v2").click(); // unsaved change

		await win.keyboard.press("Escape");
		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#active-session-bar")).toContainText("MPCS V3");
		expect(await win.locator("#active-session-bar").innerText()).toBe(barBefore);
	});

	test("Cancel in edit mode dismisses without mutating state", async () => {
		await win.locator("#btn-edit-session").click();
		await expect(win.locator("#btn-session-cancel")).toBeVisible();
		await win.locator("#session-loco-number").fill("CHANGED-DO-NOT-SAVE");
		await win.locator("#btn-session-cancel").click();

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#active-session-bar")).not.toContainText("CHANGED-DO-NOT-SAVE");
		await expect(win.locator("#active-session-bar")).toContainText(DEFAULT_SESSION.loco_number);
	});

	test("editing MPCS Spec V3 -> V2 updates the session bar and Manual Dashboard labels", async () => {
		await editSession(win, { hardware_version: "v2" });

		await expect(win.locator("#active-session-bar")).toContainText("MPCS V2");
		await expect(win.locator("#btn-reset-desired")).toHaveAttribute("title", /V2/);
	});

	test("starting Manual Recording is 1-click (no metadata popup) and locks Edit Session", async () => {
		await win.locator("#btn-start-record").click();

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#btn-stop-record")).toBeVisible();
		await expect(win.locator("#btn-edit-session")).toBeDisabled();
		await expect(win.locator("#btn-edit-session")).toHaveAttribute("aria-disabled", "true");

		// Main-process defense-in-depth: writes are rejected while recording
		const res = await win.evaluate(() =>
			window.api.saveSessionConfig({
				hardware_version: "v3",
				loco_type: "WAG-5",
				aux_converter: "ARNO",
				dbr_type: "Roof-Mounted",
				mpcs_serial_number: "SHOULD-NOT-SAVE",
				loco_number: "X",
				tested_by: "X",
				tester_id: "X",
			}),
		);
		expect(res.success).toBe(false);
		expect(res.code).toBe("SESSION_LOCKED");
		expect(probe.dialogs).toEqual([]);
	});

	test("stopping Manual Recording unlocks Edit Session and opens the post-recording modal", async () => {
		await win.locator("#btn-stop-record").click();

		await expect(win.locator("#modal-post-recording")).toBeVisible();
		await expect(win.locator("#modal-post-recording")).toContainText(DEFAULT_SESSION.mpcs_serial_number);
		await expect(win.locator("#modal-post-recording")).toContainText(DEFAULT_SESSION.loco_number);
		await expect(win.locator("#btn-edit-session")).toBeEnabled();
	});

	test("post-recording 'Wrong unit or tester? Edit Session' updates the recording provenance", async () => {
		const newLoco = "LOCO-E2E-CORRECTED";
		await win.locator("#btn-post-rec-edit-session").click();
		await expect(win.locator("#modal-session-setup")).toBeVisible();
		await expect(win.locator("#session-modal-title")).toHaveText("Edit Test Session");

		await win.locator("#session-loco-number").fill(newLoco);
		await win.locator("#btn-session-submit").click();

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#active-session-bar")).toContainText(newLoco);
		await expect(win.locator("#modal-post-recording")).toContainText(newLoco);
		expect(probe.pageErrors).toEqual([]);
	});

	test("stacked modal Escape closes only the topmost (#modal-session-setup), leaving #modal-post-recording open", async () => {
		await expect(win.locator("#modal-post-recording")).toBeVisible();

		await win.locator("#btn-post-rec-edit-session").click();
		await expect(win.locator("#modal-session-setup")).toBeVisible();

		await win.keyboard.press("Escape");

		await expect(win.locator("#modal-session-setup")).toBeHidden();
		await expect(win.locator("#modal-post-recording")).toBeVisible();
		expect(probe.pageErrors).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// 4. Responsive layout & z-index verification
// ---------------------------------------------------------------------------
test.describe("Responsive Layout & Z-Index", () => {
	const userDataDir = makeUserDataDir("layout");
	const probe = newProbe();
	let app;
	let win;

	test.beforeAll(async () => {
		({ app, win } = await launchApp(userDataDir));
		attachProbes(win, probe);
	});

	test.afterAll(async () => {
		if (app) await app.close();
		removeUserDataDir(userDataDir);
	});

	for (const { w, h } of [
		{ w: 1200, h: 800 },
		{ w: 800, h: 600 },
		{ w: 640, h: 480 },
	]) {
		test(`${w}x${h}: modal sits above footer/status bar and submit is reachable`, async () => {
			await resizeTo(app, win, w, h);
			await expect(win.locator("#modal-session-setup")).toBeVisible();

			const layers = await win.evaluate(() => {
				const z = (sel) => {
					const el = document.querySelector(sel);
					return el ? parseInt(getComputedStyle(el).zIndex, 10) || 0 : null;
				};
				return {
					modal: z("#modal-session-setup"),
					footer: z("#app-footer"),
					status: z("#bottom-status-bar"),
				};
			});
			expect(layers.modal, "modal z-index").toBeGreaterThan(layers.footer);
			expect(layers.modal, "modal z-index").toBeGreaterThan(layers.status);

			const submit = win.locator("#btn-session-submit");
			await submit.scrollIntoViewIfNeeded();
			const box = await submit.boundingBox();
			expect(box, "submit has a bounding box").not.toBeNull();
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(w);
			expect(box.y + box.height).toBeLessThanOrEqual(h);

			const topmost = await win.evaluate(() => {
				const btn = document.getElementById("btn-session-submit");
				const r = btn.getBoundingClientRect();
				const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
				return !!(el && el.closest("#modal-session-setup"));
			});
			expect(topmost, "submit is the topmost element at its center").toBe(true);
		});
	}

	test("no page errors during responsive checks", async () => {
		expect(probe.pageErrors).toEqual([]);
	});
});
