/**
 * Shared helpers for driving the Startup Session Setup UX in Playwright Electron specs.
 * See plans/startup-session-setup-ux.md §3–§5.
 *
 * All helpers operate on the real renderer DOM (no IPC shortcuts) except where noted.
 */

const DEFAULT_SESSION = {
	hardware_version: "v3", // 'v2' | 'v3'
	loco_type: "WAG-5", // WAG-5 | WAG-7 | WAP-4 | WAM-4
	aux_converter: "ARNO", // ARNO | SIV
	dbr_type: "Roof-Mounted", // Roof-Mounted | Vertical
	mpcs_serial_number: "MPCS-E2E-0001",
	loco_number: "LOCO-E2E-23145",
	tested_by: "E2E Operator",
	tester_id: "TECH-E2E",
};

const CARD_IDS = {
	hardware_version: { v2: "card-spec-v2", v3: "card-spec-v3" },
	loco_type: {
		"WAG-5": "card-loco-wag-5",
		"WAG-7": "card-loco-wag-7",
		"WAP-4": "card-loco-wap-4",
		"WAM-4": "card-loco-wam-4",
	},
	aux_converter: { ARNO: "card-aux-arno", SIV: "card-aux-siv" },
	dbr_type: { "Roof-Mounted": "card-dbr-roof", Vertical: "card-dbr-vertical" },
};

const TEXT_FIELDS = {
	mpcs_serial_number: "session-mpcs-serial",
	loco_number: "session-loco-number",
	tested_by: "session-tested-by",
	tester_id: "session-tester-id",
};

/** Wait until the Startup/Edit session modal is visible. */
async function waitForSessionModal(window, timeout = 15000) {
	await window
		.locator("#modal-session-setup")
		.waitFor({ state: "visible", timeout });
}

/** True when #modal-session-setup is visible. */
async function isSessionModalOpen(window) {
	return window.locator("#modal-session-setup").isVisible();
}

/** Select a segmented card by its canonical field value. */
async function selectCard(window, field, value) {
	const cardId = CARD_IDS[field] && CARD_IDS[field][value];
	if (!cardId) throw new Error(`Unknown ${field} value: ${value}`);
	await window.locator(`#${cardId}`).click();
}

/**
 * Fill the session modal with the given overrides merged over DEFAULT_SESSION.
 * Does NOT submit. Returns the merged values that were applied.
 */
async function fillSessionForm(window, overrides = {}) {
	const values = { ...DEFAULT_SESSION, ...overrides };
	for (const field of [
		"hardware_version",
		"loco_type",
		"aux_converter",
		"dbr_type",
	]) {
		if (values[field]) await selectCard(window, field, values[field]);
	}
	for (const [field, inputId] of Object.entries(TEXT_FIELDS)) {
		if (values[field] === undefined) continue;
		const input = window.locator(`#${inputId}`);
		await input.fill("");
		if (values[field] !== "") await input.fill(String(values[field]));
	}
	return values;
}

/**
 * Complete the Startup Session Setup modal and submit with "Start Testing Session".
 * Waits for the modal to close. Returns the applied session values.
 */
async function completeSessionSetup(window, overrides = {}) {
	await waitForSessionModal(window);
	const values = await fillSessionForm(window, overrides);
	await window.locator("#btn-session-submit").click();
	await window
		.locator("#modal-session-setup")
		.waitFor({ state: "hidden", timeout: 15000 });
	return values;
}

/**
 * Open the modal via #btn-edit-session, apply overrides, and save.
 * Fields not in overrides keep their current prefilled values.
 */
async function editSession(window, overrides = {}) {
	await window.locator("#btn-edit-session").click();
	await waitForSessionModal(window);
	await fillSessionForm(window, overrides);
	await window.locator("#btn-session-submit").click();
	await window
		.locator("#modal-session-setup")
		.waitFor({ state: "hidden", timeout: 15000 });
}

/**
 * Enter Bench / Calibration (unconfigured) mode via the "Skip" action.
 */
async function enterBenchMode(window) {
	await waitForSessionModal(window);
	await window.locator("#btn-session-bench").click();
	await window
		.locator("#modal-session-setup")
		.waitFor({ state: "hidden", timeout: 15000 });
}

/** Read the currently visible Active Session Bar chip texts. */
async function readSessionBarChips(window) {
	return window
		.locator("#session-bar-chips")
		.evaluate((el) => Array.from(el.querySelectorAll("*")).map((n) => n.textContent.trim()).filter(Boolean));
}

module.exports = {
	DEFAULT_SESSION,
	CARD_IDS,
	TEXT_FIELDS,
	waitForSessionModal,
	isSessionModalOpen,
	selectCard,
	fillSessionForm,
	completeSessionSetup,
	editSession,
	enterBenchMode,
	readSessionBarChips,
};
