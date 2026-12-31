const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
const { cancelAppDialog } = require("./helpers/dialog-helper");
const electronPath = require("electron");
const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.join(__dirname, "..", "..");
const ARTIFACT_DIR = path.join(PROJECT_ROOT, "test-results", "ui-audit");
const REPORT_PATH = path.join(ARTIFACT_DIR, "audit-report.json");
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const VIEWPORTS = [
	{ name: "desktop-1920x1080", width: 1920, height: 1080 },
	{ name: "laptop-1366x768", width: 1366, height: 768 },
	{ name: "default-1200x800", width: 1200, height: 800 },
	{ name: "compact-1024x768", width: 1024, height: 768 },
	{ name: "small-800x600", width: 800, height: 600 },
	{ name: "narrow-640x480", width: 640, height: 480 },
];

const VISIBLE_TABS = [
	{ buttonId: "tab-manual-v2", panelId: "manual-dashboard-v2", name: "manual" },
	{ buttonId: "tab-sequence", panelId: "sequence-dashboard", name: "sequence" },
	{
		buttonId: "tab-calibration",
		panelId: "calibration-dashboard",
		name: "calibration",
	},
];

function loadReport() {
	if (fs.existsSync(REPORT_PATH)) {
		try {
			return JSON.parse(fs.readFileSync(REPORT_PATH, "utf8"));
		} catch (_) {}
	}
	return {
		timestamp: new Date().toISOString(),
		consoleErrors: [],
		pageErrors: [],
		findings: [],
	};
}

function saveReport(report) {
	fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
}

function recordFinding(key, category, severity, title, details, screenshotPath) {
	const report = loadReport();
	const entry = {
		key,
		category,
		severity,
		title,
		details,
		screenshot: screenshotPath
			? path.relative(PROJECT_ROOT, screenshotPath).replace(/\\/g, "/")
			: null,
	};
	const idx = report.findings.findIndex((f) => f.key === key);
	if (idx >= 0) {
		report.findings[idx] = entry;
	} else {
		report.findings.push(entry);
	}
	saveReport(report);
}

function recordRuntimeError(kind, text) {
	const report = loadReport();
	const list = kind === "page" ? report.pageErrors : report.consoleErrors;
	if (!list.includes(text)) {
		list.push(text);
		saveReport(report);
	}
}

async function captureScreenshot(window, filename, fullPage = false) {
	const filePath = path.join(ARTIFACT_DIR, filename);
	await window.screenshot({ path: filePath, fullPage });
	return filePath;
}

/**
 * Resize the Electron BrowserWindow & Playwright viewport reliably.
 */
async function setAppViewport(electronApp, window, width, height) {
	// The production floor (createWindow minWidth/minHeight = 800x600) would clamp
	// sub-floor stress viewports such as 640x480. Lift it for the resize only, then
	// restore it so UI-07 keeps verifying the true enforced minimum.
	await electronApp.evaluate(
		({ BrowserWindow }, { w, h }) => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win && !win.isDestroyed()) {
				win.setMinimumSize(0, 0);
				win.setContentSize(w, h);
				win.setMinimumSize(800, 600);
			}
		},
		{ w: width, h: height },
	);
	await window.setViewportSize({ width, height });
	await window.waitForTimeout(150);
}

/**
 * Inspect button/element visibility, bounding box geometry, and hit-test occlusion.
 */
async function getElementMetrics(window, selector) {
	return window.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!el) return { exists: false };
		const style = window.getComputedStyle(el);
		const rect = el.getBoundingClientRect();
		const cx = rect.left + rect.width / 2;
		const cy = rect.top + rect.height / 2;
		const topEl =
			rect.width > 0 &&
			rect.height > 0 &&
			cx >= 0 &&
			cy >= 0 &&
			cx <= window.innerWidth &&
			cy <= window.innerHeight
				? document.elementFromPoint(cx, cy)
				: null;
		const hitSelfOrChild =
			topEl != null && (topEl === el || el.contains(topEl));

		return {
			exists: true,
			id: el.id || null,
			tag: el.tagName,
			text: (el.textContent || "").trim().slice(0, 80),
			disabled: Boolean(el.disabled),
			hiddenAttr: el.hasAttribute("hidden"),
			inlineDisplay: el.style.display || "",
			computedDisplay: style.display,
			visibility: style.visibility,
			opacity: parseFloat(style.opacity),
			rect: {
				left: Math.round(rect.left),
				top: Math.round(rect.top),
				right: Math.round(rect.right),
				bottom: Math.round(rect.bottom),
				width: Math.round(rect.width),
				height: Math.round(rect.height),
			},
			isVisible:
				style.display !== "none" &&
				style.visibility !== "hidden" &&
				parseFloat(style.opacity) > 0 &&
				rect.width > 0 &&
				rect.height > 0,
			clippedByViewport:
				rect.right > window.innerWidth + 1 ||
				rect.left < -1 ||
				rect.bottom > window.innerHeight + 1 ||
				rect.top < -1,
			hitSelfOrChild,
			occludedBy: topEl
				? `${topEl.tagName.toLowerCase()}${topEl.id ? "#" + topEl.id : ""}${topEl.className && typeof topEl.className === "string" ? "." + topEl.className.trim().split(/\s+/).join(".") : ""}`
				: null,
		};
	}, selector);
}

/**
 * Comprehensive DOM layout, overflow, clipping, and overlap audit for the active viewport.
 */
async function inspectViewportLayout(window) {
	return window.evaluate(() => {
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const docScrollWidth = document.documentElement.scrollWidth;
		const bodyScrollWidth = document.body.scrollWidth;
		const horizontalOverflowPx = Math.max(docScrollWidth, bodyScrollWidth) - vw;

		const describeEl = (el) => {
			const idPart = el.id ? `#${el.id}` : "";
			const cls =
				typeof el.className === "string" && el.className.trim()
					? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
					: "";
			const txt = (el.textContent || "")
				.trim()
				.replace(/\s+/g, " ")
				.slice(0, 35);
			return `${el.tagName.toLowerCase()}${idPart}${cls}${txt ? ` ("${txt}")` : ""}`;
		};

		const isRendered = (el) => {
			const style = window.getComputedStyle(el);
			if (
				style.display === "none" ||
				style.visibility === "hidden" ||
				parseFloat(style.opacity) === 0
			) {
				return false;
			}
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0;
		};

		// 1. Elements extending beyond viewport right/left
		const viewportOverflows = [];
		const interactiveSelectors =
			"button, select, input, textarea, a, .tabs, .app-header, #live-device-status, #app-footer, #bottom-status-bar, table, .v2-device-row, .v2-action-bar, #seq-status-card, #active-session-bar";
		document.querySelectorAll(interactiveSelectors).forEach((el) => {
			if (!isRendered(el)) return;
			const r = el.getBoundingClientRect();
			const scrollParent = el.closest("#manual-dashboard-v2");
			const insideScrollableTab =
				scrollParent &&
				scrollParent !== el &&
				window.getComputedStyle(scrollParent).overflowX === "auto" &&
				scrollParent.getBoundingClientRect().right <= vw + 1;

			if (!insideScrollableTab && (r.right > vw + 2 || r.left < -2)) {
				viewportOverflows.push({
					element: describeEl(el),
					left: Math.round(r.left),
					right: Math.round(r.right),
					overflowRightPx: Math.round(r.right - vw),
					overflowLeftPx: Math.round(-r.left),
				});
			}
		});

		// 2. Elements clipped by an overflow:hidden/clip ancestor
		const clippedElements = [];
		document
			.querySelectorAll(
				"button, select, input, a, #app-footer, #bottom-status-bar",
			)
			.forEach((el) => {
				if (!isRendered(el)) return;
				const r = el.getBoundingClientRect();
				let parent = el.parentElement;
				while (parent && parent !== document.body) {
					const ps = window.getComputedStyle(parent);
					if (
						ps.overflowX === "hidden" ||
						ps.overflowX === "clip" ||
						ps.overflowY === "hidden" ||
						ps.overflowY === "clip"
					) {
						const pr = parent.getBoundingClientRect();
						if (
							r.right > pr.right + 2 ||
							r.left < pr.left - 2 ||
							r.bottom > pr.bottom + 2 ||
							r.top < pr.top - 2
						) {
							clippedElements.push({
								element: describeEl(el),
								clippedBy: describeEl(parent),
								elRect: {
									l: Math.round(r.left),
									t: Math.round(r.top),
									r: Math.round(r.right),
									b: Math.round(r.bottom),
								},
								parentRect: {
									l: Math.round(pr.left),
									t: Math.round(pr.top),
									r: Math.round(pr.right),
									b: Math.round(pr.bottom),
								},
							});
							break;
						}
					}
					parent = parent.parentElement;
				}
			});

		// 3. Containers where content overflows horizontally without overflow-x scroll/auto
		const containerOverflows = [];
		document
			.querySelectorAll(
				".tab-content, .app-header, #live-device-status, #app-footer, #bottom-status-bar, #sequence-dashboard > div, #calibration-dashboard > div, #calibration-dashboard > div > div",
			)
			.forEach((el) => {
				if (!isRendered(el)) return;
				const s = window.getComputedStyle(el);
				const hasHorizScroll =
					s.overflowX === "auto" || s.overflowX === "scroll";
				if (!hasHorizScroll && el.scrollWidth > el.clientWidth + 3) {
					containerOverflows.push({
						container: describeEl(el),
						scrollWidth: el.scrollWidth,
						clientWidth: el.clientWidth,
						overflowPx: el.scrollWidth - el.clientWidth,
						overflowX: s.overflowX,
					});
				}
			});

		// 4. Interactive element & key label overlap check
		const overlaps = [];
		const visibleInteractives = Array.from(
			document.querySelectorAll("button, select, input, a"),
		).filter((el) => isRendered(el));

		for (let i = 0; i < visibleInteractives.length; i++) {
			const a = visibleInteractives[i];
			const ra = a.getBoundingClientRect();
			const aInFixedFooter = Boolean(a.closest("#app-footer"));
			for (let j = i + 1; j < visibleInteractives.length; j++) {
				const b = visibleInteractives[j];
				if (a.contains(b) || b.contains(a)) continue;
				// Scrollable document elements inevitably pass behind the position:fixed footer
				// at certain viewport heights; only compare elements in the same stacking layer.
				const bInFixedFooter = Boolean(b.closest("#app-footer"));
				if (aInFixedFooter !== bInFixedFooter) continue;
				const rb = b.getBoundingClientRect();
				const xOverlap =
					Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
				const yOverlap =
					Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
				if (xOverlap > 2 && yOverlap > 2) {
					overlaps.push({
						a: describeEl(a),
						b: describeEl(b),
						overlapPx: { x: Math.round(xOverlap), y: Math.round(yOverlap) },
					});
				}
			}
		}

		// 4b. Check sequence status card footer/header text collision or zero-gap jamming
		const textJams = [];
		const stepLbl = document.getElementById("seq-step-count-lbl");
		const descLbl = document.getElementById("seq-desc-lbl");
		if (stepLbl && descLbl && isRendered(stepLbl) && isRendered(descLbl)) {
			const r1 = stepLbl.getBoundingClientRect();
			const r2 = descLbl.getBoundingClientRect();
			if (Math.abs(r1.top - r2.top) < 12 && r2.left - r1.right < 4) {
				textJams.push({
					a: describeEl(stepLbl),
					b: describeEl(descLbl),
					gapPx: Math.round(r2.left - r1.right),
				});
			}
		}

		// 5. Fixed footer & status bar internal overflow/wrap check
		const footer = document.getElementById("app-footer");
		const statusBar = document.getElementById("bottom-status-bar");
		const footerIssues = [];
		if (footer && isRendered(footer)) {
			if (footer.scrollHeight > footer.clientHeight + 2) {
				footerIssues.push(
					`#app-footer vertical overflow: scrollHeight=${footer.scrollHeight} > clientHeight=${footer.clientHeight}`,
				);
			}
			if (footer.scrollWidth > footer.clientWidth + 2) {
				footerIssues.push(
					`#app-footer horizontal overflow: scrollWidth=${footer.scrollWidth} > clientWidth=${footer.clientWidth}`,
				);
			}
			const children = Array.from(footer.children);
			if (children.length >= 2) {
				const r0 = children[0].getBoundingClientRect();
				const r1 = children[1].getBoundingClientRect();
				if (r0.right > r1.left - 2) {
					footerIssues.push(
						`#app-footer left/right children collide: left.right=${Math.round(r0.right)} vs right.left=${Math.round(r1.left)}`,
					);
				}
			}
		}
		if (statusBar && isRendered(statusBar)) {
			if (statusBar.scrollHeight > statusBar.clientHeight + 2) {
				footerIssues.push(
					`#bottom-status-bar vertical overflow: scrollHeight=${statusBar.scrollHeight} > clientHeight=${statusBar.clientHeight}`,
				);
			}
			if (statusBar.scrollWidth > statusBar.clientWidth + 2) {
				footerIssues.push(
					`#bottom-status-bar horizontal overflow: scrollWidth=${statusBar.scrollWidth} > clientWidth=${statusBar.clientWidth}`,
				);
			}
		}

		return {
			viewport: { vw, vh },
			horizontalOverflowPx,
			viewportOverflows,
			clippedElements,
			containerOverflows,
			overlaps,
			textJams,
			footerIssues,
		};
	});
}

test.describe("Comprehensive UI Audit — MPCS Testbench Dashboard", () => {
	let electronApp;
	let window;
	const nativeDialogsFired = [];

	test.beforeAll(async () => {
		// MPCS_TEST_AUTO_SESSION pre-configures V3/WAG-5/ARNO/Roof-Mounted so the startup gate is bypassed
		const env = { ...process.env, MPCS_TEST_AUTO_SESSION: "1" };
		delete env.ELECTRON_RUN_AS_NODE;

		// Launch with PROJECT_ROOT so Electron resolves package.json version (1.13.2) accurately
		electronApp = await electron.launch({
			executablePath: electronPath,
			args: [PROJECT_ROOT],
			env,
		});
		window = await electronApp.firstWindow();
		await window.waitForLoadState("domcontentloaded");
		await window.waitForTimeout(500);

		// Reset localStorage for deterministic initial state
		await window.evaluate(() => {
			localStorage.removeItem("manual_dashboard_interlock_enabled");
			localStorage.removeItem("manual_dashboard_label_version");
		});
		await window.reload();
		await window.waitForLoadState("domcontentloaded");
		await window.waitForTimeout(500);

		window.on("dialog", (dialog) => {
			nativeDialogsFired.push({
				type: dialog.type(),
				message: dialog.message(),
			});
			dialog.dismiss().catch(() => {});
		});

		window.on("console", (msg) => {
			if (msg.type() === "error") {
				recordRuntimeError("console", msg.text());
			}
		});
		window.on("pageerror", (err) => {
			recordRuntimeError("page", err.message || String(err));
		});
	});

	test.afterAll(async () => {
		if (electronApp) {
			await electronApp.close();
		}
	});

	// -------------------------------------------------------------------------
	// 1. INITIAL BUTTON STATE & VISIBILITY INTEGRITY
	// -------------------------------------------------------------------------
	test("UI-01: Initial standby button visibility across tabs (no hidden-by-design buttons leaked)", async () => {
		await setAppViewport(electronApp, window, 1200, 800);

		await window.locator("#tab-manual-v2").click();
		const btnDisconnect = await getElementMetrics(
			window,
			"#btn-network-disconnect",
		);
		const btnRefresh = await getElementMetrics(window, "#btn-network-refresh");
		const btnStopRec = await getElementMetrics(window, "#btn-stop-record");
		const recBanner = await getElementMetrics(window, "#recording-live-banner");

		expect(
			btnDisconnect.isVisible,
			"#btn-network-disconnect should be hidden on startup",
		).toBe(false);
		expect(
			btnRefresh.isVisible,
			"#btn-network-refresh should be hidden on startup",
		).toBe(false);
		expect(
			btnStopRec.isVisible,
			"#btn-stop-record should be hidden on startup",
		).toBe(false);
		expect(
			recBanner.isVisible,
			"#recording-live-banner should be hidden on startup",
		).toBe(false);

		// Active session bar is visible once the session is configured
		const sessionBar = await getElementMetrics(window, "#active-session-bar");
		expect(
			sessionBar.isVisible,
			"#active-session-bar should be visible when a session is configured",
		).toBe(true);
		const btnEditSession = await getElementMetrics(window, "#btn-edit-session");
		expect(
			btnEditSession.isVisible,
			"#btn-edit-session should be visible on the Active Session Bar",
		).toBe(true);

		// Sequence tab standby checks
		await window.locator("#tab-sequence").click();
		await window.waitForTimeout(200);

		const btnStartSeq = await getElementMetrics(window, "#btn-start-seq");
		const btnStopSeq = await getElementMetrics(window, "#btn-stop-seq");
		const btnExportSeq = await getElementMetrics(window, "#btn-export-seq-excel");
		const seqActiveBadge = await getElementMetrics(window, "#seq-active-badge");

		expect(
			btnStartSeq.isVisible,
			"#btn-start-seq should be visible on standby",
		).toBe(true);
		expect(
			btnExportSeq.isVisible,
			"#btn-export-seq-excel should be hidden on standby",
		).toBe(false);
		expect(
			seqActiveBadge.isVisible,
			"#seq-active-badge should be hidden on standby",
		).toBe(false);

		if (btnStopSeq.isVisible) {
			const shot = await captureScreenshot(
				window,
				"UI-01-emergency-stop-visible-on-standby.png",
			);
			recordFinding(
				"UI-01-emergency-stop-standby",
				"button-visibility",
				"HIGH",
				"Emergency Stop button (#btn-stop-seq) is erroneously visible on initial standby",
				{
					inlineStyle: await window
						.locator("#btn-stop-seq")
						.getAttribute("style"),
					computedDisplay: btnStopSeq.computedDisplay,
					rect: btnStopSeq.rect,
				},
				shot,
			);
		}
		expect(
			btnStopSeq.isVisible,
			"DEFECT: #btn-stop-seq (Emergency Stop) is visible on standby because inline style declares 'display: none;' followed by 'display: inline-flex;'",
		).toBe(false);
	});

	// -------------------------------------------------------------------------
	// 2. BUTTONS DISAPPEARING / HIDING UPON CLICK — SYSTEMATIC CLICK AUDIT
	// -------------------------------------------------------------------------
	test("UI-02: Header & Manual Dashboard buttons remain visible and interactive after clicks", async () => {
		await setAppViewport(electronApp, window, 1200, 800);
		await window.locator("#tab-manual-v2").click();

		// 2a. About modal open & close
		await window.locator("#btn-about-dialog").click();
		await expect(window.locator("#modal-about")).toBeVisible();
		await window.locator("#btn-close-about-modal").click();
		await expect(window.locator("#modal-about")).toBeHidden();
		const aboutAfter = await getElementMetrics(window, "#btn-about-dialog");
		expect(
			aboutAfter.isVisible,
			"#btn-about-dialog disappeared after click",
		).toBe(true);

		// 2b. Network Connect clicked with no interface selected
		await window.locator("#network-interface-select").selectOption("");
		await window.locator("#btn-network-connect").click();
		await window.waitForTimeout(150);
		const connectAfterNoIface = await getElementMetrics(
			window,
			"#btn-network-connect",
		);
		expect(
			connectAfterNoIface.isVisible && !connectAfterNoIface.disabled,
			"#btn-network-connect disappeared or stayed disabled after clicking with no interface selected",
		).toBe(true);

		// 2c. Session Edit button opened & cancelled repeatedly (replaces retired V2/V3 label toggles)
		for (let i = 0; i < 2; i++) {
			await window.locator("#btn-edit-session").click();
			await expect(window.locator("#modal-session-setup")).toBeVisible();
			await window.locator("#btn-session-cancel").click();
			await expect(window.locator("#modal-session-setup")).toBeHidden();
			await window.waitForTimeout(100);
			const sessionBar = await getElementMetrics(window, "#active-session-bar");
			const editBtn = await getElementMetrics(window, "#btn-edit-session");
			expect(
				sessionBar.isVisible,
				`#active-session-bar disappeared after Edit Session cancel #${i + 1}`,
			).toBe(true);
			expect(
				editBtn.isVisible,
				`#btn-edit-session disappeared after Edit Session cancel #${i + 1}`,
			).toBe(true);
		}

		// 2d. Redundant Interlock toggle button clicked OFF then ON
		for (let i = 0; i < 2; i++) {
			await window.locator("#btn-manual-interlock").click();
			await window.waitForTimeout(100);
			const m = await getElementMetrics(window, "#btn-manual-interlock");
			expect(
				m.isVisible,
				`#btn-manual-interlock disappeared on click #${i + 1}`,
			).toBe(true);
		}

		// 2e. Save Snapshot as Excel stays visible after clicking
		await window.locator("#btn-save-excel").click();
		await window.waitForTimeout(300);
		expect(
			(await getElementMetrics(window, "#btn-save-excel")).isVisible,
		).toBe(true);

		// 2f. Start Recording (session-bound, no metadata modal) -> Stop -> Close Export Modal
		await window.locator("#btn-start-record").click();
		await window.waitForTimeout(400);

		const stopRecMetrics = await getElementMetrics(window, "#btn-stop-record");
		const bannerMetrics = await getElementMetrics(
			window,
			"#recording-live-banner",
		);
		expect(
			stopRecMetrics.isVisible,
			"#btn-stop-record did not appear when recording started",
		).toBe(true);
		expect(
			bannerMetrics.isVisible,
			"#recording-live-banner did not appear when recording started",
		).toBe(true);

		await window.locator("#btn-stop-record").click();
		await window.waitForTimeout(400);
		await expect(window.locator("#modal-post-recording")).toBeVisible();
		await window.locator("#btn-close-export-modal").click();
		await expect(window.locator("#modal-post-recording")).toBeHidden();

		const startRecRestored = await getElementMetrics(
			window,
			"#btn-start-record",
		);
		const stopRecHidden = await getElementMetrics(window, "#btn-stop-record");
		expect(
			startRecRestored.isVisible,
			"#btn-start-record did not reappear after stopping recording",
		).toBe(true);
		expect(
			stopRecHidden.isVisible,
			"#btn-stop-record remained visible after stopping recording",
		).toBe(false);

		// 2g. Reset to Default (cancel the in-app confirm dialog, verify button remains visible)
		await window.locator("#btn-reset-desired").click();
		await cancelAppDialog(window);
		await window.waitForTimeout(150);
		expect(
			(await getElementMetrics(window, "#btn-reset-desired")).isVisible,
			"#btn-reset-desired disappeared after click",
		).toBe(true);

		// 2h. Verify #btn-network-refresh no longer carries a conflicting HTML hidden attribute
		const refreshHiddenAttr = await window
			.locator("#btn-network-refresh")
			.getAttribute("hidden");
		expect(
			refreshHiddenAttr,
			"#btn-network-refresh should not have HTML hidden attribute conflicting with JS style.display",
		).toBeNull();
	});

	test("UI-03: Sequence Execution & Calibration buttons remain visible and functional upon click", async () => {
		await setAppViewport(electronApp, window, 1200, 800);

		// Switch across all tabs twice to ensure tab buttons never vanish
		for (let round = 0; round < 2; round++) {
			for (const tab of VISIBLE_TABS) {
				await window.locator(`#${tab.buttonId}`).click();
				await window.waitForTimeout(100);
				for (const checkTab of VISIBLE_TABS) {
					const m = await getElementMetrics(window, `#${checkTab.buttonId}`);
					expect(
						m.isVisible,
						`Tab button #${checkTab.buttonId} disappeared after clicking #${tab.buttonId}`,
					).toBe(true);
				}
			}
		}

		// Sequence tab button click audit
		await window.locator("#tab-sequence").click();
		await window.waitForTimeout(200);

		await window.locator("#btn-clear-seq-log").click();
		expect(
			(await getElementMetrics(window, "#btn-clear-seq-log")).isVisible,
		).toBe(true);

		await window.locator("#btn-refresh-history").click();
		await window.waitForTimeout(150);
		expect(
			(await getElementMetrics(window, "#btn-refresh-history")).isVisible,
		).toBe(true);

		// Session bar is the single source of MPCS spec (retired #seq-hw-version blank-select no longer exists)
		await expect(window.locator("#seq-hw-version")).toHaveCount(0);
		await expect(window.locator("#active-session-bar")).toBeVisible();

		// Run Sequence button must be visible and recover after a run
		await window.locator("#btn-start-seq").click();
		await window.waitForTimeout(1000);

		const startRecovered = await getElementMetrics(window, "#btn-start-seq");
		expect(
			startRecovered.isVisible,
			"#btn-start-seq should recover and be visible after sequence finishes/fails",
		).toBe(true);

		// Calibration tab button click audit
		await window.locator("#tab-calibration").click();
		await window.waitForTimeout(200);

		const calButtons = [
			"#btn-cal-zero",
			"#btn-add-point",
			"#btn-cal-calculate",
			"#btn-cal-program",
		];
		for (const sel of calButtons) {
			const before = await getElementMetrics(window, sel);
			expect(before.isVisible, `${sel} should be visible before click`).toBe(
				true,
			);
			await window.locator(sel).click();
			await window.waitForTimeout(150);
			const after = await getElementMetrics(window, sel);
			expect(after.isVisible, `${sel} disappeared after click`).toBe(true);
		}

		// Verify CalibrationPage POM locator compatibility & step numbering consistency
		const calButtonTexts = await window.evaluate(() => ({
			zero: document.getElementById("btn-cal-zero")?.textContent?.trim(),
			calc: document.getElementById("btn-cal-calculate")?.textContent?.trim(),
			prog: document
				.getElementById("btn-cal-program")
				?.textContent?.trim()
				.replace(/\s+/g, " "),
			histHeading: document
				.querySelector("#calibration-dashboard .cal-history-card h3")
				?.textContent?.trim(),
		}));
		expect(calButtonTexts.zero).toContain("1. Zero Device");
		expect(calButtonTexts.calc).toBe("2. Calculate Line");
		expect(calButtonTexts.prog).toBe("3. Program & Handshake");
		expect(calButtonTexts.histHeading).toBe("Calibration History");
	});

	// -------------------------------------------------------------------------
	// 3. MULTI-VIEWPORT RESPONSIVENESS, OVERFLOW, CLIPPING & OVERLAP AUDIT
	// -------------------------------------------------------------------------
	for (const vp of VIEWPORTS) {
		test(`UI-04 [${vp.name}]: Layout overflow, clipping, and overlap audit across all tabs`, async () => {
			await setAppViewport(electronApp, window, vp.width, vp.height);

			// Inject realistic sample calibration targets and sequence history rows so tables are audited under real load
			await window.evaluate(() => {
				const calTbody = document.getElementById("cal-target-list");
				if (calTbody && calTbody.children.length === 0) {
					calTbody.innerHTML = `
						<tr><td>110VAC (AI-CH-1)</td><td>1</td><td><button type="button" class="btn btn-sm btn-primary">Select</button></td></tr>
						<tr><td>5A AC (AI-CH-3)</td><td>2</td><td><button type="button" class="btn btn-sm btn-primary">Select</button></td></tr>
					`;
				}
				const histTbody = document.getElementById("seq-history-tbody");
				if (histTbody && histTbody.textContent.includes("No test history")) {
					histTbody.innerHTML = `
						<tr>
							<td class="seq-cell-num tabular-nums">#1</td>
							<td class="seq-cell-name">Master Full Locomotive Commissioning Suite (TS-00)</td>
							<td class="seq-cell-type">POSITIVE</td>
							<td class="seq-cell-center"><span class="seq-badge seq-badge--pass">PASS</span></td>
							<td class="seq-cell-mono">2026-12-22 06:00:00</td>
							<td class="seq-cell-center seq-cell-mono">14.2s</td>
							<td class="seq-cell-center seq-cell-muted tabular-nums">10/10</td>
						</tr>
					`;
				}
			});

			const tabFailures = [];
			for (const tab of VISIBLE_TABS) {
				await window.locator(`#${tab.buttonId}`).click();
				await window.waitForTimeout(200);

				const report = await inspectViewportLayout(window);
				const hasDefect =
					report.horizontalOverflowPx > 2 ||
					report.viewportOverflows.length > 0 ||
					report.clippedElements.length > 0 ||
					report.containerOverflows.length > 0 ||
					report.overlaps.length > 0 ||
					report.textJams.length > 0 ||
					report.footerIssues.length > 0;

				if (hasDefect) {
					const shot = await captureScreenshot(
						window,
						`UI-04-${vp.name}-${tab.name}.png`,
					);
					recordFinding(
						`UI-04-${vp.name}-${tab.name}`,
						"responsive-layout",
						vp.width >= 1024 ? "HIGH" : "MEDIUM",
						`Layout/overflow/clipping/overlap defect on ${tab.name} tab at ${vp.width}x${vp.height}`,
						report,
						shot,
					);
					tabFailures.push({ tab: tab.name, report, shot });
				}
			}

			expect(
				tabFailures,
				`Layout defects found at ${vp.name}:\n${JSON.stringify(tabFailures, null, 2)}`,
			).toHaveLength(0);
		});
	}

	// -------------------------------------------------------------------------
	// 4. NETWORK STATUS BAR WITH 8 DEVICES POPULATED (REAL-WORLD CONDITION)
	// -------------------------------------------------------------------------
	test("UI-05: Network status bar (#live-device-status) overflow when 8 MPCS boards are populated", async () => {
		const mockStatuses = Array.from({ length: 8 }, (_, i) => ({
			unitId: i + 1,
			ip: `169.254.4.${100 + i}`,
			port: 502,
			state: i < 6 ? "LIVE" : i === 6 ? "PROBATION" : "OFFLINE",
			lastResponseAt: Date.now() - 200,
			consecutiveTimeouts: i === 7 ? 3 : 0,
			tidMismatches: 0,
			backoffIndex: i === 7 ? 2 : 0,
			queueDepth: 0,
			error: i === 7 ? "TIMEOUT" : null,
		}));

		await electronApp.evaluate(({ BrowserWindow }, statuses) => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win && !win.isDestroyed()) {
				win.webContents.send("network-update", statuses);
			}
		}, mockStatuses);
		await window.waitForTimeout(250);

		const failures = [];
		for (const vp of [
			{ name: "desktop-1920x1080", width: 1920, height: 1080 },
			{ name: "laptop-1366x768", width: 1366, height: 768 },
			{ name: "default-1200x800", width: 1200, height: 800 },
			{ name: "compact-1024x768", width: 1024, height: 768 },
			{ name: "small-800x600", width: 800, height: 600 },
		]) {
			await setAppViewport(electronApp, window, vp.width, vp.height);
			await window.locator("#tab-manual-v2").click();
			await window.waitForTimeout(150);

			const metrics = await window.evaluate(() => {
				const el = document.getElementById("live-device-status");
				const rect = el.getBoundingClientRect();
				const style = window.getComputedStyle(el);
				return {
					viewportWidth: window.innerWidth,
					docScrollWidth: document.documentElement.scrollWidth,
					flexWrap: style.flexWrap,
					rectRight: Math.round(rect.right),
					scrollWidth: el.scrollWidth,
					clientWidth: el.clientWidth,
					overflowRightPx: Math.round(rect.right - window.innerWidth),
					docOverflowPx: document.documentElement.scrollWidth - window.innerWidth,
				};
			});

			if (metrics.docOverflowPx > 2 || metrics.overflowRightPx > 2) {
				const shot = await captureScreenshot(
					window,
					`UI-05-network-bar-8boards-${vp.name}.png`,
				);
				recordFinding(
					`UI-05-network-bar-${vp.name}`,
					"overflow",
					vp.width >= 1024 ? "HIGH" : "MEDIUM",
					`#live-device-status overflows viewport with 8 devices at ${vp.name} (missing flex-wrap: wrap)`,
					metrics,
					shot,
				);
				failures.push({ viewport: vp.name, metrics });
			}
		}

		// Clear mock statuses back to empty
		await electronApp.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win && !win.isDestroyed()) {
				win.webContents.send("network-update", []);
			}
		});

		expect(
			failures,
			`#live-device-status overflowed with 8 devices:\n${JSON.stringify(failures, null, 2)}`,
		).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// 5. MODAL Z-INDEX OCCLUSION & SMALL-VIEWPORT CLIPPING AUDIT
	// -------------------------------------------------------------------------
	test("UI-06: Modals (#modal-about, #modal-session-setup, #modal-post-recording) z-index & viewport fit", async () => {
		const modalIssues = [];

		const zIndexes = await window.evaluate(() => {
			const getZ = (sel) => {
				const el = document.querySelector(sel);
				return el ? parseInt(window.getComputedStyle(el).zIndex, 10) : null;
			};
			return {
				modalOverlay: getZ(".modal-overlay"),
				appFooter: getZ("#app-footer"),
				bottomStatusBar: getZ("#bottom-status-bar"),
			};
		});

		if (
			zIndexes.modalOverlay <= zIndexes.appFooter ||
			zIndexes.modalOverlay <= zIndexes.bottomStatusBar
		) {
			recordFinding(
				"UI-06-modal-zindex",
				"z-index-stacking",
				"HIGH",
				"Fixed footer (#app-footer) and status bar (#bottom-status-bar) have higher z-index than .modal-overlay",
				zIndexes,
				null,
			);
			modalIssues.push({ type: "z-index", zIndexes });
		}

		const modalsToCheck = [
			{
				name: "modal-about",
				overlaySel: "#modal-about",
				buttonSels: ["#btn-close-about-modal"],
				open: async () => {
					await window.locator("#btn-about-dialog").click();
				},
				close: async () => {
					await window.evaluate(() => {
						window.ModalStack.close(document.getElementById("modal-about"));
					});
				},
			},
			{
				name: "modal-session-setup",
				overlaySel: "#modal-session-setup",
				buttonSels: ["#btn-session-submit", "#btn-session-cancel"],
				open: async () => {
					await window.locator("#btn-edit-session").click();
				},
				close: async () => {
					await window.evaluate(() => {
						window.ModalStack.close(document.getElementById("modal-session-setup"));
					});
				},
			},
			{
				name: "modal-post-recording",
				overlaySel: "#modal-post-recording",
				buttonSels: ["#btn-export-session-excel", "#btn-close-export-modal"],
				open: async () => {
					await window.evaluate(() => {
						window.ModalStack.open(
							document.getElementById("modal-post-recording"),
						);
					});
				},
				close: async () => {
					await window.evaluate(() => {
						window.ModalStack.close(
							document.getElementById("modal-post-recording"),
						);
					});
				},
			},
		];

		for (const vp of [
			{ name: "default-1200x800", width: 1200, height: 800 },
			{ name: "small-800x600", width: 800, height: 600 },
			{ name: "narrow-640x480", width: 640, height: 480 },
		]) {
			await setAppViewport(electronApp, window, vp.width, vp.height);

			for (const modal of modalsToCheck) {
				await modal.open();
				await window.waitForTimeout(150);

				const contentCheck = await window.evaluate((overlaySel) => {
					const content = document.querySelector(`${overlaySel} .modal-content`);
					const footer = document.getElementById("app-footer");
					const r = content.getBoundingClientRect();
					const fr = footer.getBoundingClientRect();
					const overlay = document.querySelector(overlaySel);
					const style = window.getComputedStyle(content);

					// Footer occlusion is judged by stacking order, not raw 2D box overlap.
					// A modal overlay (z-index above #app-footer) legitimately covers the
					// footer. Only flag if the footer is the topmost element at the
					// overlapping region, i.e. the modal failed to stack above it.
					const ox1 = Math.max(r.left, fr.left);
					const ox2 = Math.min(r.right, fr.right);
					const oy1 = Math.max(r.top, fr.top);
					const oy2 = Math.min(r.bottom, fr.bottom);
					const boxOverlap = ox2 > ox1 && oy2 > oy1;
					let topAtOverlap = null;
					let footerOnTopOfModal = false;
					if (boxOverlap) {
						const px = (ox1 + ox2) / 2;
						const py = (oy1 + oy2) / 2;
						topAtOverlap = document.elementFromPoint(px, py);
						footerOnTopOfModal =
							topAtOverlap != null &&
							(topAtOverlap === footer || footer.contains(topAtOverlap));
					}

					return {
						viewport: { w: window.innerWidth, h: window.innerHeight },
						rect: {
							top: Math.round(r.top),
							bottom: Math.round(r.bottom),
							left: Math.round(r.left),
							right: Math.round(r.right),
							width: Math.round(r.width),
							height: Math.round(r.height),
						},
						footerTop: Math.round(fr.top),
						boxOverlapsFooter: boxOverlap,
						// Defect only when the fixed footer is actually painted ABOVE the modal
						// at the overlap point. A box overlap with the modal on top is correct.
						footerOnTopOfModal,
						topElementAtOverlap: topAtOverlap
							? topAtOverlap.tagName.toLowerCase() +
								(topAtOverlap.id ? "#" + topAtOverlap.id : "")
							: null,
						overflowY: style.overflowY,
						maxHeight: style.maxHeight,
						clipsTop: r.top < 0,
						clipsBottom: r.bottom > window.innerHeight,
						clipsHorizontal: r.left < 0 || r.right > window.innerWidth,
					};
				}, modal.overlaySel);

				const btnChecks = [];
				for (const btnSel of modal.buttonSels) {
					const m = await getElementMetrics(window, btnSel);
					btnChecks.push({ selector: btnSel, ...m });
				}

				const anyOcclusion = btnChecks.some(
					(b) => !b.isVisible || b.clippedByViewport || !b.hitSelfOrChild,
				);
				const anyClipOrFooterOverlap =
					contentCheck.clipsTop ||
					contentCheck.clipsBottom ||
					contentCheck.clipsHorizontal ||
					contentCheck.footerOnTopOfModal;

				if (anyOcclusion || anyClipOrFooterOverlap) {
					const shot = await captureScreenshot(
						window,
						`UI-06-${modal.name}-${vp.name}.png`,
					);
					recordFinding(
						`UI-06-${modal.name}-${vp.name}`,
						"modal-clipping-occlusion",
						"HIGH",
						`Modal ${modal.name} clips viewport, overlaps fixed footer/status bar, or has occluded buttons at ${vp.name}`,
						{ contentCheck, btnChecks },
						shot,
					);
					modalIssues.push({
						modal: modal.name,
						viewport: vp.name,
						contentCheck,
						btnChecks,
					});
				}

				await modal.close();
			}
		}

		expect(
			modalIssues,
			`Modal z-index/clipping/occlusion defects:\n${JSON.stringify(modalIssues, null, 2)}`,
		).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// 6. HIDDEN UI DEFECTS: STATUS BAR OVERFLOW, LABEL TRUNCATION, CALIBRATION CONTAINER, WINDOW MIN-SIZE
	// -------------------------------------------------------------------------
	test("UI-07: Status bar long message overflow, manual widget label clipping, calibration container height, and window minSize", async () => {
		const defects = [];

		// 7a. Long status bar message overflow at 800x600 (real message from Reset to Default in renderer.js)
		await setAppViewport(electronApp, window, 800, 600);
		await window.locator("#tab-manual-v2").click();
		await window.waitForTimeout(150);

		const statusOverflow = await window.evaluate(() => {
			window.showStatus(
				"Reset to V3 default (I-19, I-28, I-31, I-48, I-57, I-63, I-80, I-107, I-108 = HIGH, rest = 0). Hardware will sync on the next polling tick.",
			);
			const bar = document.getElementById("bottom-status-bar");
			const cs = window.getComputedStyle(bar);
			return {
				viewportWidth: window.innerWidth,
				clientHeight: bar.clientHeight,
				scrollHeight: bar.scrollHeight,
				clientWidth: bar.clientWidth,
				scrollWidth: bar.scrollWidth,
				overflow: cs.overflow,
				whiteSpace: cs.whiteSpace,
				textOverflow: cs.textOverflow,
			};
		});
		// Phase 1 contract (plan §1.5 #7): long messages render as a single line with
		// ellipsis truncation. Horizontal scrollWidth is expected to exceed clientWidth
		// under text-overflow: ellipsis, so only single-line + ellipsis are asserted.
		const singleLineEllipsis =
			statusOverflow.whiteSpace === "nowrap" &&
			statusOverflow.textOverflow === "ellipsis" &&
			statusOverflow.overflow === "hidden" &&
			statusOverflow.scrollHeight <= statusOverflow.clientHeight + 2;
		if (!singleLineEllipsis) {
			const shot = await captureScreenshot(
				window,
				"UI-07-status-bar-text-overflow-800x600.png",
			);
			recordFinding(
				"UI-07-status-bar-overflow",
				"text-overflow",
				"MEDIUM",
				"#bottom-status-bar does not render a single-line ellipsis for long status messages at <=800px width",
				statusOverflow,
				shot,
			);
			defects.push({ id: "status-bar-overflow", details: statusOverflow });
		}

		// 7b. Manual Dashboard v2 widget label truncation & inconsistent height at 1200x800
		await setAppViewport(electronApp, window, 1200, 800);
		const widgetAudit = await window.evaluate(() => {
			const truncatedLabels = [];
			const widgetHeights = new Map();
			document.querySelectorAll("#manual-dashboard-v2 .v2-widget").forEach((w) => {
				const lbl = w.querySelector(".v2-widget-label");
				const h = Math.round(w.getBoundingClientRect().height);
				if (w.querySelector(".v2-do-switch")) {
					widgetHeights.set(h, (widgetHeights.get(h) || 0) + 1);
				}
				if (lbl && lbl.scrollWidth > lbl.clientWidth + 1) {
					truncatedLabels.push({
						signal: lbl.getAttribute("data-signal") || lbl.textContent.trim(),
						text: lbl.textContent.trim().replace(/\s+/g, " "),
						scrollWidth: lbl.scrollWidth,
						clientWidth: lbl.clientWidth,
					});
				}
			});
			return {
				truncatedCount: truncatedLabels.length,
				truncatedSamples: truncatedLabels.slice(0, 15),
				doWidgetHeightDistribution: Object.fromEntries(widgetHeights),
			};
		});
		if (
			widgetAudit.truncatedCount > 0 ||
			Object.keys(widgetAudit.doWidgetHeightDistribution).length > 1
		) {
			const shot = await captureScreenshot(
				window,
				"UI-07-manual-v2-widget-labels.png",
			);
			recordFinding(
				"UI-07-widget-label-truncation",
				"styling-truncation",
				"MEDIUM",
				"Manual Dashboard v2 has truncated widget labels or inconsistent DO widget heights",
				widgetAudit,
				shot,
			);
			defects.push({ id: "widget-label-truncation", details: widgetAudit });
		}

		// 7c. Calibration #data-points-container max-height clipping with 3 rows (after clicking + Add Point once)
		await window.locator("#tab-calibration").click();
		await window.waitForTimeout(150);
		await window.locator("#btn-add-point").click();
		await window.waitForTimeout(100);

		const calPtsMetrics = await window.evaluate(() => {
			const container = document.getElementById("data-points-container");
			const rows = container ? container.children.length : 0;
			return {
				rows,
				clientHeight: container?.clientHeight,
				scrollHeight: container?.scrollHeight,
				clientWidth: container?.clientWidth,
				scrollWidth: container?.scrollWidth,
				clipsVertically: container
					? container.scrollHeight > container.clientHeight + 2
					: false,
			};
		});
		if (calPtsMetrics.clipsVertically) {
			const shot = await captureScreenshot(
				window,
				"UI-07-calibration-datapoints-clipped.png",
			);
			recordFinding(
				"UI-07-calibration-datapoints-clip",
				"clipping",
				"MEDIUM",
				"Calibration #data-points-container clips/scrolls with 3 data points",
				calPtsMetrics,
				shot,
			);
			defects.push({ id: "calibration-datapoints-clip", details: calPtsMetrics });
		}

		// 7d. Electron BrowserWindow minimum size check
		const minSize = await electronApp.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows()[0];
			return win ? win.getMinimumSize() : [0, 0];
		});
		if (minSize[0] === 0 && minSize[1] === 0) {
			recordFinding(
				"UI-07-no-window-min-size",
				"window-config",
				"MEDIUM",
				"Electron BrowserWindow has no minWidth/minHeight configured (returns [0, 0]), allowing window shrink into broken narrow layouts",
				{ minWidth: minSize[0], minHeight: minSize[1] },
				null,
			);
			defects.push({ id: "no-window-min-size", details: { minSize } });
		}

		// 7e. Backdrop click & ESC behavior for the Session Setup modal (edit mode, configured session)
		await window.locator("#tab-manual-v2").click();
		await window.locator("#btn-edit-session").click();
		await expect(window.locator("#modal-session-setup")).toBeVisible();
		await window.waitForTimeout(100);
		await window.mouse.click(5, 5);
		await window.waitForTimeout(100);
		const sessionStillOpenAfterBackdropClick = await window
			.locator("#modal-session-setup")
			.isVisible();
		await window.keyboard.press("Escape");
		await window.waitForTimeout(100);
		const sessionClosedOnEsc = !(await window
			.locator("#modal-session-setup")
			.isVisible());
		if (sessionClosedOnEsc === false) {
			// Close via the explicit Cancel action so later checks are not affected
			await window.locator("#btn-session-cancel").click();
		}
		if (!sessionStillOpenAfterBackdropClick && !sessionClosedOnEsc) {
			// no-op: both dismissed
		}

		expect(
			defects,
			`Hidden UI defects detected:\n${JSON.stringify(defects, null, 2)}`,
		).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// 7. ASSETS, VERSION SYNC & CONSOLE/RUNTIME ERROR AUDIT
	// -------------------------------------------------------------------------
	test("UI-08: Broken images, version display accuracy, and zero console/page errors", async () => {
		await setAppViewport(electronApp, window, 1200, 800);

		const assetCheck = await window.evaluate(() => {
			const brokenImages = [];
			document.querySelectorAll("img").forEach((img) => {
				if (!img.complete || img.naturalWidth === 0) {
					brokenImages.push({
						src: img.getAttribute("src"),
						alt: img.getAttribute("alt"),
					});
				}
			});
			return {
				totalImages: document.querySelectorAll("img").length,
				brokenImages,
				headerVersion: document
					.getElementById("app-version")
					?.textContent?.trim(),
				aboutModalVersion: document
					.getElementById("about-modal-version")
					?.textContent?.trim(),
			};
		});

		const pkgVersion = require("../../package.json").version;
		const report = loadReport();

		expect(assetCheck.brokenImages, "Broken <img> assets found").toHaveLength(0);
		expect(assetCheck.headerVersion).toBe(`v${pkgVersion}`);
		expect(assetCheck.aboutModalVersion).toBe(`v${pkgVersion}`);
		expect(
			report.pageErrors,
			`Uncaught page errors: ${JSON.stringify(report.pageErrors)}`,
		).toHaveLength(0);
		expect(
			report.consoleErrors,
			`Console errors: ${JSON.stringify(report.consoleErrors)}`,
		).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// 8. DESIGN SYSTEM & ACCESSIBILITY GOVERNANCE GUARDRAILS (Phase 4 / ADR 0004)
	// -------------------------------------------------------------------------
	test("UI-09: Governance guardrails — zero native dialogs, button/icon/ARIA hygiene, focus-visible & ModalStack ESC isolation", async () => {
		await setAppViewport(electronApp, window, 1200, 800);

		// 9a. Zero native browser alert/confirm/prompt at runtime AND in renderer source
		expect(
			nativeDialogsFired,
			`Unexpected native dialogs fired: ${JSON.stringify(nativeDialogsFired)}`,
		).toHaveLength(0);

		const rendererSourceFiles = [
			"renderer.js",
			"macro-switches.js",
			"ui-primitives.js",
			"icons.js",
			"dashboard-exporter.js",
			"signal-labels.js",
		];
		const nativeDialogSourceHits = [];
		for (const fname of rendererSourceFiles) {
			const fpath = path.join(PROJECT_ROOT, "src", "renderer", fname);
			if (!fs.existsSync(fpath)) continue;
			const lines = fs.readFileSync(fpath, "utf8").split(/\r?\n/);
			lines.forEach((line, idx) => {
				const trimmed = line.trim();
				if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
				if (/^\s*(async\s+)?function\s+(alert|confirm|prompt)\s*\(/.test(line)) {
					return;
				}
				if (
					/(?:^|[^.\w])(alert|confirm|prompt)\s*\(/.test(line) ||
					/\bwindow\.(alert|confirm|prompt)\s*\(/.test(line)
				) {
					nativeDialogSourceHits.push(`${fname}:${idx + 1}: ${trimmed}`);
				}
			});
		}
		expect(
			nativeDialogSourceHits,
			`Native dialog calls found in renderer source:\n${nativeDialogSourceHits.join("\n")}`,
		).toHaveLength(0);

		// 9b. Focus-visible rules exist in loaded stylesheets
		const focusVisibleCheck = await window.evaluate(() => {
			const requiredSelectors = [
				":focus-visible",
				".btn:focus-visible",
				".tabs button:focus-visible",
				".interlock-tab:focus-visible",
				".v2-macro-btn:focus-visible",
				".v2-macro-header:focus-visible",
				".cal-history-item:focus-visible",
			];
			const found = new Set();
			for (const sheet of Array.from(document.styleSheets)) {
				let rules;
				try {
					rules = sheet.cssRules;
				} catch (_) {
					continue;
				}
				for (const rule of Array.from(rules || [])) {
					if (!rule.selectorText) continue;
					const outline = rule.style?.outline || rule.style?.outlineStyle || "";
					if (!outline || outline === "none") continue;
					for (const req of requiredSelectors) {
						if (rule.selectorText.includes(req)) {
							found.add(req);
						}
					}
				}
			}
			return {
				missing: requiredSelectors.filter((s) => !found.has(s)),
			};
		});
		expect(
			focusVisibleCheck.missing,
			`Missing :focus-visible stylesheet rules: ${JSON.stringify(focusVisibleCheck.missing)}`,
		).toHaveLength(0);

		// 9c. Button hygiene (type, accessible name, .btn class, zero emoji glyphs, no non-focusable div[role=button])
		const prohibitedEmojis = [
			"ℹ️",
			"ℹ",
			"🔒",
			"✏️",
			"✏",
			"🔴",
			"📊",
			"🔗",
			"🔓",
			"⚡",
			"📂",
			"🔄",
			"💾",
		];

		const buttonViolations = [];
		const emojiViolations = [];
		const divButtonViolations = [];

		const inspectButtonsInView = async (viewLabel) => {
			const res = await window.evaluate((emojis) => {
				const isVisible = (el) => {
					const cs = window.getComputedStyle(el);
					if (
						cs.display === "none" ||
						cs.visibility === "hidden" ||
						parseFloat(cs.opacity) === 0
					) {
						return false;
					}
					const r = el.getBoundingClientRect();
					return r.width > 0 && r.height > 0;
				};
				const btnIssues = [];
				const emojiIssues = [];
				document.querySelectorAll("button").forEach((btn) => {
					if (!isVisible(btn)) return;
					const id = btn.id ? `#${btn.id}` : btn.className || "(button)";
					const typeAttr = btn.getAttribute("type");
					if (!typeAttr || (typeAttr !== "button" && typeAttr !== "submit" && typeAttr !== "reset")) {
						btnIssues.push({ element: id, issue: `missing/invalid type="${typeAttr}"` });
					}
					const text = (btn.textContent || "").trim();
					const ariaLabel = (btn.getAttribute("aria-label") || "").trim();
					if (!text && !ariaLabel) {
						btnIssues.push({ element: id, issue: "empty accessible name (no textContent or aria-label)" });
					}
					const isSpecializedButton =
						btn.classList.contains("tablinks") ||
						btn.getAttribute("role") === "tab" ||
						btn.classList.contains("v2-macro-btn") ||
						btn.classList.contains("v2-macro-header") ||
						btn.classList.contains("cal-history-item");
					if (!isSpecializedButton && !btn.classList.contains("btn")) {
						btnIssues.push({ element: id, issue: "chrome action <button> missing .btn class" });
					}
					for (const glyph of emojis) {
						if (text.includes(glyph)) {
							emojiIssues.push({ element: id, glyph, text });
						}
					}
				});

				const divRoleButtons = [];
				document.querySelectorAll('[role="button"]').forEach((el) => {
					if (!isVisible(el)) return;
					if (el.tagName !== "BUTTON" && el.getAttribute("tabindex") !== "0") {
						divRoleButtons.push(el.id ? `#${el.id}` : el.tagName);
					}
				});
				return { btnIssues, emojiIssues, divRoleButtons };
			}, prohibitedEmojis);

			for (const b of res.btnIssues) buttonViolations.push({ view: viewLabel, ...b });
			for (const e of res.emojiIssues) emojiViolations.push({ view: viewLabel, ...e });
			for (const d of res.divRoleButtons) divButtonViolations.push({ view: viewLabel, element: d });
		};

		for (const tab of VISIBLE_TABS) {
			await window.locator(`#${tab.buttonId}`).click();
			await window.waitForTimeout(120);
			await inspectButtonsInView(`tab:${tab.name}`);
		}

		// Also inspect buttons inside modals (About, Interlock Rules, Session Setup)
		await window.locator("#tab-manual-v2").click();
		await window.locator("#btn-about-dialog").click();
		await expect(window.locator("#modal-about")).toBeVisible();
		await inspectButtonsInView("modal:about");
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-about")).toBeHidden();

		await window.locator("#btn-interlock-rules").click();
		await expect(window.locator("#modal-interlock-rules")).toBeVisible();
		await inspectButtonsInView("modal:interlock-rules");
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-interlock-rules")).toBeHidden();

		await window.locator("#btn-edit-session").click();
		await expect(window.locator("#modal-session-setup")).toBeVisible();
		await inspectButtonsInView("modal:session-setup");
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-session-setup")).toBeHidden();

		expect(
			buttonViolations,
			`Button hygiene violations:\n${JSON.stringify(buttonViolations, null, 2)}`,
		).toHaveLength(0);
		expect(
			emojiViolations,
			`Prohibited emoji glyphs in chrome buttons:\n${JSON.stringify(emojiViolations, null, 2)}`,
		).toHaveLength(0);
		expect(
			divButtonViolations,
			`Non-keyboard-accessible [role="button"] elements:\n${JSON.stringify(divButtonViolations, null, 2)}`,
		).toHaveLength(0);

		// 9d. Modal ARIA integrity for all 5 defined modals
		const modalAriaIssues = await window.evaluate(() => {
			const modalIds = [
				"modal-session-setup",
				"modal-interlock-rules",
				"modal-post-recording",
				"modal-about",
				"modal-app-dialog",
			];
			const issues = [];
			for (const id of modalIds) {
				const el = document.getElementById(id);
				if (!el) {
					issues.push({ id, issue: "missing modal element" });
					continue;
				}
				const role = el.getAttribute("role");
				if (role !== "dialog" && role !== "alertdialog") {
					issues.push({ id, issue: `invalid role="${role}"` });
				}
				if (el.getAttribute("aria-modal") !== "true") {
					issues.push({ id, issue: `missing aria-modal="true"` });
				}
				const labelledBy = el.getAttribute("aria-labelledby");
				if (!labelledBy || !document.getElementById(labelledBy)) {
					issues.push({ id, issue: `invalid aria-labelledby="${labelledBy}"` });
				}
			}
			return issues;
		});
		expect(
			modalAriaIssues,
			`Modal ARIA issues:\n${JSON.stringify(modalAriaIssues, null, 2)}`,
		).toHaveLength(0);

		// 9e. Stacked ModalStack top-only Escape isolation (#modal-post-recording -> #modal-session-setup)
		await window.locator("#tab-manual-v2").click();
		await window.locator("#btn-start-record").click();
		await window.waitForTimeout(300);
		await window.locator("#btn-stop-record").click();
		await expect(window.locator("#modal-post-recording")).toBeVisible();

		await window.locator("#btn-post-rec-edit-session").click();
		await expect(window.locator("#modal-session-setup")).toBeVisible();

		const stackZ = await window.evaluate(() => ({
			postRecZ: parseInt(
				window.getComputedStyle(document.getElementById("modal-post-recording")).zIndex,
				10,
			),
			sessionZ: parseInt(
				window.getComputedStyle(document.getElementById("modal-session-setup")).zIndex,
				10,
			),
		}));
		expect(stackZ.sessionZ).toBeGreaterThan(stackZ.postRecZ);

		// First Escape closes ONLY the topmost modal (#modal-session-setup)
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-session-setup")).toBeHidden();
		await expect(window.locator("#modal-post-recording")).toBeVisible();

		// Second Escape closes the underlying modal (#modal-post-recording)
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-post-recording")).toBeHidden();
	});

	test("UI-10: WCAG AA (>= 4.5:1) contrast & zero hardcoded chrome inline-style guardrails", async () => {
		await setAppViewport(electronApp, window, 1200, 800);

		// Helper executed in page context to measure WCAG 2.1 contrast ratio for selectors
		const measureContrast = async (selectors) =>
			window.evaluate((sels) => {
				const parseRgba = (str) => {
					const m = String(str).match(
						/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
					);
					if (!m) return null;
					return {
						r: parseFloat(m[1]),
						g: parseFloat(m[2]),
						b: parseFloat(m[3]),
						a: m[4] === undefined ? 1 : parseFloat(m[4]),
					};
				};
				const compositeOver = (fg, bg) => ({
					r: fg.r * fg.a + bg.r * (1 - fg.a),
					g: fg.g * fg.a + bg.g * (1 - fg.a),
					b: fg.b * fg.a + bg.b * (1 - fg.a),
					a: 1,
				});
				const getEffectiveBg = (el) => {
					const layers = [];
					let cur = el;
					while (cur && cur.nodeType === 1) {
						const bg = parseRgba(window.getComputedStyle(cur).backgroundColor);
						if (bg && bg.a > 0) {
							layers.push(bg);
							if (bg.a >= 0.999) break;
						}
						cur = cur.parentElement;
					}
					let acc = { r: 255, g: 255, b: 255, a: 1 };
					for (let i = layers.length - 1; i >= 0; i--) {
						acc = compositeOver(layers[i], acc);
					}
					return acc;
				};
				const luminance = ({ r, g, b }) => {
					const toLinear = (c) => {
						const s = c / 255;
						return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
					};
					return (
						0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
					);
				};
				const contrastRatio = (c1, c2) => {
					const l1 = luminance(c1);
					const l2 = luminance(c2);
					return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
				};

				const results = [];
				for (const sel of sels) {
					const el = document.querySelector(sel);
					if (!el) {
						results.push({ selector: sel, missing: true });
						continue;
					}
					const cs = window.getComputedStyle(el);
					const fgRaw = parseRgba(cs.color);
					const bg = getEffectiveBg(el);
					const fg = fgRaw ? compositeOver(fgRaw, bg) : { r: 0, g: 0, b: 0, a: 1 };
					const ratio = Number(contrastRatio(fg, bg).toFixed(2));
					results.push({
						selector: sel,
						color: cs.color,
						bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
						ratio,
					});
				}
				return results;
			}, selectors);

		const contrastFailures = [];
		const assertContrastBatch = async (label, selectors) => {
			const res = await measureContrast(selectors);
			for (const item of res) {
				if (item.missing || item.ratio < 4.5) {
					contrastFailures.push({ batch: label, ...item });
				}
			}
		};

		// 10a. Manual Dashboard v2, header, network bar, tabs, footer
		await window.locator("#tab-manual-v2").click();
		await window.waitForTimeout(120);
		await assertContrastBatch("manual-chrome", [
			"#btn-about-dialog",
			"#btn-edit-session",
			"#btn-network-connect",
			"#network-status-text",
			"#tab-manual-v2",
			"#tab-sequence",
			"#tab-calibration",
			"#btn-start-record",
			"#btn-save-excel",
			"#btn-reset-desired",
			"#btn-manual-interlock",
			"#btn-manual-o2i-interlock",
			"#btn-interlock-rules",
			".interlock-count-badge",
			"#link-footer-website",
		]);

		// 10b. All 4 typed #bottom-status-bar variants (wait past 180ms background-color transition)
		for (const statusType of ["info", "success", "warning", "error"]) {
			await window.evaluate((t) => {
				window.showStatus(`WCAG AA check (${t})`, { type: t });
			}, statusType);
			await window.waitForTimeout(260);
			await assertContrastBatch(`status-bar:${statusType}`, ["#bottom-status-bar"]);
		}

		// 10c. Sequence Execution controls, pause/resume states, verdict badges, empty-state & dark terminal
		await window.locator("#tab-sequence").click();
		await window.waitForTimeout(120);
		await assertContrastBatch("sequence-standby", [
			"#btn-import-custom-seq",
			"#btn-start-seq",
			"#btn-clear-seq-log",
			"#btn-refresh-history",
			"#seq-verdict-badge",
			"#seq-log-box",
		]);

		// Verify empty-state hint (.seq-empty-cell) and terminal standby hint (.seq-log-standby) contrast
		const emptyAndStandbyContrast = await window.evaluate(() => {
			const parseRgba = (str) => {
				const m = String(str).match(
					/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
				);
				return m
					? {
							r: parseFloat(m[1]),
							g: parseFloat(m[2]),
							b: parseFloat(m[3]),
							a: m[4] === undefined ? 1 : parseFloat(m[4]),
						}
					: { r: 255, g: 255, b: 255, a: 1 };
			};
			const compositeOver = (fg, bg) => ({
				r: fg.r * fg.a + bg.r * (1 - fg.a),
				g: fg.g * fg.a + bg.g * (1 - fg.a),
				b: fg.b * fg.a + bg.b * (1 - fg.a),
				a: 1,
			});
			const getEffectiveBg = (el) => {
				const layers = [];
				let cur = el;
				while (cur && cur.nodeType === 1) {
					const bg = parseRgba(window.getComputedStyle(cur).backgroundColor);
					if (bg && bg.a > 0) {
						layers.push(bg);
						if (bg.a >= 0.999) break;
					}
					cur = cur.parentElement;
				}
				let acc = { r: 255, g: 255, b: 255, a: 1 };
				for (let i = layers.length - 1; i >= 0; i--) {
					acc = compositeOver(layers[i], acc);
				}
				return acc;
			};
			const lum = ({ r, g, b }) => {
				const lin = (c) => {
					const s = c / 255;
					return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
				};
				return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
			};
			const ratioOf = (el) => {
				const cs = window.getComputedStyle(el);
				const bg = getEffectiveBg(el);
				const fg = compositeOver(parseRgba(cs.color), bg);
				const l1 = lum(fg);
				const l2 = lum(bg);
				return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
			};

			const out = [];
			// Measure .seq-log-standby inside #seq-log-box (insert temp node if cleared by prior test)
			const logBox = document.getElementById("seq-log-box");
			let standbyEl = logBox.querySelector(".seq-log-standby");
			let createdStandby = false;
			if (!standbyEl) {
				standbyEl = document.createElement("div");
				standbyEl.className = "seq-log-standby";
				standbyEl.textContent = "Ready.";
				logBox.appendChild(standbyEl);
				createdStandby = true;
			}
			out.push({ selector: ".seq-log-standby", ratio: ratioOf(standbyEl) });
			if (createdStandby) standbyEl.remove();

			// Measure .seq-empty-cell inside #seq-steps-tbody (insert temp row if populated)
			const stepsTbody = document.getElementById("seq-steps-tbody");
			let emptyCell = stepsTbody.querySelector(".seq-empty-cell");
			let tempRow = null;
			if (!emptyCell) {
				tempRow = document.createElement("tr");
				tempRow.innerHTML = '<td colspan="4" class="seq-empty-cell">No sequence loaded</td>';
				stepsTbody.appendChild(tempRow);
				emptyCell = tempRow.querySelector(".seq-empty-cell");
			}
			out.push({ selector: ".seq-empty-cell", ratio: ratioOf(emptyCell) });
			if (tempRow) tempRow.remove();

			return out;
		});
		for (const item of emptyAndStandbyContrast) {
			if (item.ratio < 4.5) {
				contrastFailures.push({ batch: "sequence-empty-and-standby", ...item });
			}
		}

		// Check pause (warning) & resume (success) states on #btn-pause-resume-seq, plus all verdict badge variants
		const seqVariantResults = await window.evaluate(() => {
			const pauseBtn = document.getElementById("btn-pause-resume-seq");
			const badge = document.getElementById("seq-verdict-badge");
			const prevDisabled = pauseBtn.disabled;
			const prevPaused = pauseBtn.classList.contains("is-paused");
			const prevBadgeCls = badge.className;

			const parseRgba = (str) => {
				const m = String(str).match(
					/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
				);
				return m
					? {
							r: parseFloat(m[1]),
							g: parseFloat(m[2]),
							b: parseFloat(m[3]),
							a: m[4] === undefined ? 1 : parseFloat(m[4]),
						}
					: { r: 255, g: 255, b: 255, a: 1 };
			};
			const lum = ({ r, g, b }) => {
				const lin = (c) => {
					const s = c / 255;
					return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
				};
				return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
			};
			const ratioOf = (el) => {
				const cs = window.getComputedStyle(el);
				const l1 = lum(parseRgba(cs.color));
				const l2 = lum(parseRgba(cs.backgroundColor));
				return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
			};

			const out = [];
			pauseBtn.disabled = false;
			pauseBtn.classList.remove("is-paused");
			out.push({ selector: "#btn-pause-resume-seq (Pause)", ratio: ratioOf(pauseBtn) });
			pauseBtn.classList.add("is-paused");
			out.push({ selector: "#btn-pause-resume-seq.is-paused (Resume)", ratio: ratioOf(pauseBtn) });

			for (const v of ["standby", "running", "paused", "pass", "fail", "aborted"]) {
				badge.className = `seq-verdict-badge verdict-${v}`;
				out.push({ selector: `#seq-verdict-badge.verdict-${v}`, ratio: ratioOf(badge) });
			}

			// Restore original states
			pauseBtn.disabled = prevDisabled;
			pauseBtn.classList.toggle("is-paused", prevPaused);
			badge.className = prevBadgeCls;
			return out;
		});
		for (const item of seqVariantResults) {
			if (item.ratio < 4.5) {
				contrastFailures.push({ batch: "sequence-variants", ...item });
			}
		}

		// 10d. Calibration buttons & empty-state contrast
		await window.locator("#tab-calibration").click();
		await window.waitForTimeout(120);
		await assertContrastBatch("calibration-chrome", [
			"#btn-cal-zero",
			"#btn-add-point",
			"#btn-cal-calculate",
			"#btn-cal-program",
		]);

		// 10e. Modals (About & Session Setup headers, links, buttons)
		await window.locator("#btn-about-dialog").click();
		await expect(window.locator("#modal-about")).toBeVisible();
		await assertContrastBatch("modal-about", [
			"#about-modal-title",
			"#link-about-website",
			".about-desc",
			"#btn-close-about-modal",
		]);
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-about")).toBeHidden();

		await window.locator("#btn-edit-session").click();
		await expect(window.locator("#modal-session-setup")).toBeVisible();
		await assertContrastBatch("modal-session-setup", [
			"#session-modal-title",
			"#btn-session-submit",
			"#btn-session-cancel",
			"#btn-session-bench",
		]);
		await window.keyboard.press("Escape");
		await expect(window.locator("#modal-session-setup")).toBeHidden();

		expect(
			contrastFailures,
			`WCAG AA (< 4.5:1) contrast failures:\n${JSON.stringify(contrastFailures, null, 2)}`,
		).toHaveLength(0);

		// 10f. Zero hardcoded chrome hex / color inline style="" violations on active views & modals
		const inlineColorViolations = [];
		for (const tab of VISIBLE_TABS) {
			await window.locator(`#${tab.buttonId}`).click();
			await window.waitForTimeout(100);
			const violations = await window.evaluate(() => {
				const hits = [];
				const forbiddenPropRe =
					/(^|;)\s*(color|background|background-color|border-color|outline)\s*:/i;
				const hexRe = /#[0-9a-f]{3,6}\b/i;
				document.querySelectorAll("[style]").forEach((el) => {
					const tag = el.tagName.toLowerCase();
					if (tag.startsWith("webaudio-")) return;
					if (el.id === "mpcs-icon-sprite") return;
					if (el.closest("#canvas-container")) return;
					if (el.closest("#manual-dashboard")) return;
					const styleAttr = el.getAttribute("style") || "";
					if (forbiddenPropRe.test(styleAttr) || hexRe.test(styleAttr)) {
						hits.push({
							element: `${tag}${el.id ? "#" + el.id : ""}`,
							style: styleAttr,
						});
					}
				});
				return hits;
			});
			for (const v of violations) {
				inlineColorViolations.push({ tab: tab.name, ...v });
			}
		}
		expect(
			inlineColorViolations,
			`Hardcoded inline presentation color styles found in active DOM:\n${JSON.stringify(inlineColorViolations, null, 2)}`,
		).toHaveLength(0);

		// 10g. Static source hygiene: zero border="1" and zero inline style= in index.html, zero hex colors in renderer.js
		const indexHtml = fs.readFileSync(
			path.join(PROJECT_ROOT, "src", "renderer", "index.html"),
			"utf8",
		);
		const rendererJs = fs.readFileSync(
			path.join(PROJECT_ROOT, "src", "renderer", "renderer.js"),
			"utf8",
		);
		expect(
			(indexHtml.match(/border="1"/g) || []).length,
			'src/renderer/index.html should contain zero border="1" attributes',
		).toBe(0);
		expect(
			(indexHtml.match(/\bstyle="/g) || []).length,
			'src/renderer/index.html should contain zero inline style="..." attributes',
		).toBe(0);
		expect(
			(rendererJs.match(/#[0-9a-fA-F]{3,6}\b/g) || []).length,
			"src/renderer/renderer.js should contain zero hardcoded hex color literals",
		).toBe(0);
	});
});
