const { _electron: electron } = require("@playwright/test");
const { test, expect } = require("@playwright/test");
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
	await electronApp.evaluate(
		({ BrowserWindow }, { w, h }) => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win && !win.isDestroyed()) {
				win.setContentSize(w, h);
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
			for (let j = i + 1; j < visibleInteractives.length; j++) {
				const b = visibleInteractives[j];
				if (a.contains(b) || b.contains(a)) continue;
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

		// 2g. Reset to Default (dismiss native confirm dialog, verify button remains visible)
		window.once("dialog", (d) => d.dismiss());
		await window.locator("#btn-reset-desired").click();
		await window.waitForTimeout(150);
		expect(
			(await getElementMetrics(window, "#btn-reset-desired")).isVisible,
			"#btn-reset-desired disappeared after click",
		).toBe(true);

		// 2h. Check #btn-network-refresh hidden="hidden" attribute conflict when connected
		const refreshHiddenAttr = await window
			.locator("#btn-network-refresh")
			.getAttribute("hidden");
		if (refreshHiddenAttr !== null) {
			const effectiveVisibility = await window.evaluate(() => {
				const btn = document.getElementById("btn-network-refresh");
				const origDisplay = btn.style.display;
				btn.style.display = "inline-block";
				const cs = window.getComputedStyle(btn);
				const rect = btn.getBoundingClientRect();
				btn.style.display = origDisplay;
				return {
					hasHiddenAttr: btn.hasAttribute("hidden"),
					computedDisplay: cs.display,
					width: Math.round(rect.width),
					height: Math.round(rect.height),
				};
			});
			recordFinding(
				"UI-02-refresh-hidden-attr",
				"button-visibility",
				"LOW",
				"#btn-network-refresh retains HTML hidden='hidden' attribute even when JS sets style.display='inline-block'",
				effectiveVisibility,
				null,
			);
		}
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
				.querySelector("#calibration-dashboard h3:last-of-type")
				?.textContent?.trim(),
		}));
		if (calButtonTexts.calc !== "2. Calculate Line") {
			recordFinding(
				"UI-03-cal-step-numbering",
				"ui-consistency",
				"LOW",
				"Calibration tab step numbering & E2E POM selector mismatch ('Calculate Line' vs '3. Program & Handshake' & '3. Calibration History')",
				{
					actualTexts: calButtonTexts,
					calibrationPageExpected: "2. Calculate Line",
				},
				null,
			);
		}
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
						<tr><td>110VAC (AI-CH-1)</td><td>1</td><td><button style="background:#007bff;color:white;">Select</button></td></tr>
						<tr><td>5A AC (AI-CH-3)</td><td>2</td><td><button style="background:#007bff;color:white;">Select</button></td></tr>
					`;
				}
				const histTbody = document.getElementById("seq-history-tbody");
				if (histTbody && histTbody.textContent.includes("No test history")) {
					histTbody.innerHTML = `
						<tr>
							<td style="padding:6px 8px;">#1</td>
							<td style="padding:6px 8px;">Master Full Locomotive Commissioning Suite (TS-00)</td>
							<td style="padding:6px 8px;">POSITIVE</td>
							<td style="padding:6px 8px;">PASS</td>
							<td style="padding:6px 8px;">2026-12-22 06:00:00</td>
							<td style="padding:6px 8px;">14.2s</td>
							<td style="padding:6px 8px;">10/10</td>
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
						document.getElementById("modal-about").style.display = "none";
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
						document.getElementById("modal-session-setup").style.display =
							"none";
					});
				},
			},
			{
				name: "modal-post-recording",
				overlaySel: "#modal-post-recording",
				buttonSels: ["#btn-export-session-excel", "#btn-close-export-modal"],
				open: async () => {
					await window.evaluate(() => {
						document.getElementById("modal-post-recording").style.display =
							"flex";
					});
				},
				close: async () => {
					await window.evaluate(() => {
						document.getElementById("modal-post-recording").style.display =
							"none";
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
		if (
			statusOverflow.scrollHeight > statusOverflow.clientHeight + 2 ||
			statusOverflow.scrollWidth > statusOverflow.clientWidth + 2
		) {
			const shot = await captureScreenshot(
				window,
				"UI-07-status-bar-text-overflow-800x600.png",
			);
			recordFinding(
				"UI-07-status-bar-overflow",
				"text-overflow",
				"MEDIUM",
				"#bottom-status-bar overflows its fixed 35px height on long status messages at <=800px width (missing overflow/ellipsis handling)",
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
				"LOW",
				"Manual Dashboard v2 has truncated widget labels (e.g. '110VAC (AO-CH-1)', 'I-79') and inconsistent DO widget heights (95px/108px/120px)",
				widgetAudit,
				shot,
			);
			defects.push({ id: "widget-label-truncation", details: widgetAudit });
		}

		// 7c. Calibration #data-points-container max-height: 70px clipping with 3 rows (after clicking + Add Point once)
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
				"LOW",
				"Calibration #data-points-container (max-height: 70px) clips/scrolls with only 3 data points",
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
});
