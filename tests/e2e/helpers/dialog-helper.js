// dialog-helper.js — Playwright helpers for the in-app #modal-app-dialog
// (ADR 0004 / plans/ui-design-system-plan.md §4.2). Replaces native window "dialog" hooks.

const DIALOG_SEL = "#modal-app-dialog";

/** Waits until the in-app dialog is open and returns its locator. */
async function waitForAppDialog(win, { timeout = 5000 } = {}) {
	const dialog = win.locator(DIALOG_SEL);
	await dialog.waitFor({ state: "visible", timeout });
	return dialog;
}

/** Confirms the dialog via its primary action button (#btn-app-dialog-confirm or the first non-cancel action). */
async function confirmAppDialog(win, { timeout = 5000 } = {}) {
	await waitForAppDialog(win, { timeout });
	const confirmBtn = win.locator(`${DIALOG_SEL} #btn-app-dialog-confirm`);
	const target = (await confirmBtn.count()) > 0
		? confirmBtn
		: win.locator(`${DIALOG_SEL} #app-dialog-actions button:not(#btn-app-dialog-cancel)`).first();
	await target.click();
	await win.locator(DIALOG_SEL).waitFor({ state: "hidden", timeout });
}

/** Cancels/dismisses the dialog via #btn-app-dialog-cancel. */
async function cancelAppDialog(win, { timeout = 5000 } = {}) {
	await waitForAppDialog(win, { timeout });
	await win.locator(`${DIALOG_SEL} #btn-app-dialog-cancel`).click();
	await win.locator(DIALOG_SEL).waitFor({ state: "hidden", timeout });
}

/** Clicks a specific choice by its choice id (e.g. 'merge', 'replace'). */
async function chooseAppDialogOption(win, choiceId, { timeout = 5000 } = {}) {
	await waitForAppDialog(win, { timeout });
	await win.locator(`${DIALOG_SEL} #btn-app-dialog-${choiceId}`).click();
	await win.locator(DIALOG_SEL).waitFor({ state: "hidden", timeout });
}

/**
 * Installs a page-level probe that records any native alert/confirm/prompt
 * attempts. Use with `probe.dialogs` to assert zero native dialogs.
 */
async function installNativeDialogProbe(win) {
	const dialogs = [];
	win.on("dialog", (d) => {
		dialogs.push({ type: d.type(), message: d.message() });
		d.dismiss().catch(() => {});
	});
	return { dialogs };
}

module.exports = {
	DIALOG_SEL,
	waitForAppDialog,
	confirmAppDialog,
	cancelAppDialog,
	chooseAppDialogOption,
	installNativeDialogProbe,
};
