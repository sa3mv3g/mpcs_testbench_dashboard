// ui-primitives.js — Modal stack controller and in-app dialog primitives.
// ADR 0004 / plans/ui-design-system-plan.md §3.3.
// Zero-build vanilla JS. Loaded after icons.js and before renderer.js.
(function () {
	"use strict";

	const MODAL_BASE_Z = 10000;
	const MODAL_Z_STEP = 10;
	const FOCUSABLE_SELECTOR = [
		"a[href]",
		"button:not([disabled])",
		"input:not([disabled]):not([type='hidden'])",
		"select:not([disabled])",
		"textarea:not([disabled])",
		"[tabindex]:not([tabindex='-1'])",
	].join(",");

	/** @type {Array<{el: HTMLElement, opts: object, triggerEl: HTMLElement|null}>} */
	const stack = [];

	function isVisibleEl(el) {
		return !!el && el.isConnected && !el.hidden && el.getClientRects().length > 0;
	}

	function getFocusables(container) {
		return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
			(el) => !el.hasAttribute("hidden") && el.getAttribute("aria-hidden") !== "true" && isVisibleEl(el),
		);
	}

	function top() {
		return stack.length ? stack[stack.length - 1] : null;
	}

	function findEntry(el) {
		return stack.find((entry) => entry.el === el) || null;
	}

	function applyStackZIndices() {
		stack.forEach((entry, index) => {
			entry.el.style.zIndex = String(MODAL_BASE_Z + index * MODAL_Z_STEP);
		});
	}

	/**
	 * Opens a modal and pushes it on top of the stack.
	 * opts: { initialFocus?: HTMLElement, triggerEl?: HTMLElement, dismissible?: boolean,
	 *         onEscape?: () => boolean|void  (return true to mean "handled", suppresses close),
	 *         onClose?: () => void }
	 */
	function open(el, opts = {}) {
		if (!el) return;
		const existing = findEntry(el);
		const triggerEl =
			opts.triggerEl ||
			(existing ? existing.triggerEl : null) ||
			(document.activeElement instanceof HTMLElement && document.activeElement !== document.body
				? document.activeElement
				: null);
		if (existing) {
			stack.splice(stack.indexOf(existing), 1);
		}
		const entry = {
			el,
			triggerEl,
			opts: {
				dismissible: opts.dismissible !== false,
				onEscape: typeof opts.onEscape === "function" ? opts.onEscape : null,
				onClose: typeof opts.onClose === "function" ? opts.onClose : null,
				initialFocus: opts.initialFocus || null,
			},
		};
		stack.push(entry);

		if (!el.hasAttribute("role")) el.setAttribute("role", "dialog");
		el.setAttribute("aria-modal", "true");
		el.classList.add("is-open");
		applyStackZIndices();

		const focusTarget =
			entry.opts.initialFocus && isVisibleEl(entry.opts.initialFocus)
				? entry.opts.initialFocus
				: getFocusables(el)[0];
		if (focusTarget) focusTarget.focus();
		return entry;
	}

	/** Closes a specific modal (and removes it from wherever it sits in the stack). */
	function close(el) {
		const entry = findEntry(el);
		if (!entry) {
			// Still make sure it is hidden even if untracked.
			if (el) {
				el.classList.remove("is-open");
				el.style.zIndex = "";
			}
			return;
		}
		stack.splice(stack.indexOf(entry), 1);
		el.classList.remove("is-open");
		el.style.zIndex = "";
		applyStackZIndices();

		if (entry.opts.onClose) {
			try {
				entry.opts.onClose();
			} catch (err) {
				console.error("[ModalStack] onClose failed:", err);
			}
		}

		// Restore focus: prefer the new top modal, otherwise the original trigger.
		const next = top();
		if (next) {
			const target = getFocusables(next.el)[0] || next.el;
			if (target && target.focus) target.focus();
		} else if (isVisibleEl(entry.triggerEl)) {
			entry.triggerEl.focus();
		}
	}

	/** Updates the dismissible policy of an already-open modal. */
	function setDismissible(el, dismissible) {
		const entry = findEntry(el);
		if (entry) entry.opts.dismissible = !!dismissible;
	}

	function isOpen(el) {
		return !!findEntry(el);
	}

	function isTop(el) {
		const entry = top();
		return !!entry && entry.el === el;
	}

	// Single global Escape listener: acts ONLY on the topmost modal.
	document.addEventListener(
		"keydown",
		(e) => {
			const entry = top();
			if (!entry) return;

			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				if (entry.opts.onEscape && entry.opts.onEscape() === true) return;
				if (!entry.opts.dismissible) return;
				close(entry.el);
				return;
			}

			if (e.key === "Tab") {
				const focusables = getFocusables(entry.el);
				if (focusables.length === 0) {
					e.preventDefault();
					return;
				}
				const first = focusables[0];
				const last = focusables[focusables.length - 1];
				const active = document.activeElement;
				const inside = entry.el.contains(active);
				if (e.shiftKey) {
					if (!inside || active === first) {
						e.preventDefault();
						last.focus();
					}
				} else if (!inside || active === last) {
					e.preventDefault();
					first.focus();
				}
			}
		},
		true,
	);

	// Delegated backdrop click: dismiss the topmost modal only when the click lands on its overlay.
	document.addEventListener("mousedown", (e) => {
		const entry = top();
		if (!entry || !entry.opts.dismissible) return;
		if (e.target === entry.el) {
			entry.backdropPressed = true;
		} else {
			entry.backdropPressed = false;
		}
	});
	document.addEventListener("click", (e) => {
		const entry = top();
		if (!entry || !entry.opts.dismissible) return;
		if (e.target === entry.el && entry.backdropPressed !== false) {
			close(entry.el);
		}
		entry.backdropPressed = undefined;
	});

	window.ModalStack = {
		open,
		close,
		setDismissible,
		isOpen,
		isTop,
		top: () => (top() ? top().el : null),
		get depth() {
			return stack.length;
		},
	};

	// ── In-app dialog (#modal-app-dialog) ───────────────────────────────────

	let dialogQueue = Promise.resolve();

	function getDialogEls() {
		return {
			overlay: document.getElementById("modal-app-dialog"),
			icon: document.getElementById("app-dialog-icon"),
			title: document.getElementById("app-dialog-title"),
			message: document.getElementById("app-dialog-message"),
			actions: document.getElementById("app-dialog-actions"),
		};
	}

	const ICON_BY_VARIANT = {
		danger: "alert-triangle",
		warning: "alert-triangle",
		primary: "info",
		info: "info",
	};

	/**
	 * Core dialog renderer. Resolves with the chosen button's id, or null on Cancel/Escape/backdrop.
	 * options: { title, message, variant, icon, buttons: [{ id, label, variant, testId, focus?: boolean }],
	 *            cancelId?: string (default 'cancel'), cancelText?: string, cancelHidden?: boolean }
	 */
	function openDialogOnce(options) {
		return new Promise((resolve) => {
			const els = getDialogEls();
			if (!els.overlay || !els.actions) {
				// Should never happen (markup is in index.html); fail closed.
				resolve(null);
				return;
			}
			const variant = options.variant || "primary";
			const triggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			els.title.textContent = options.title || "Confirm Action";
			els.message.textContent = options.message || "";
			const iconName = options.icon || ICON_BY_VARIANT[variant] || "info";
			els.icon.innerHTML = window.UiIcons
				? window.UiIcons.iconHtml(iconName, { size: 18, className: `app-dialog-icon-svg app-dialog-icon--${variant}` })
				: "";
			els.overlay.dataset.variant = variant;

			els.actions.innerHTML = "";
			let settled = false;
			const finish = (value) => {
				if (settled) return;
				settled = true;
				close(els.overlay);
				resolve(value);
			};

			const cancelId = options.cancelId || "cancel";
			const buttons = options.buttons || [];
			let focusBtn = null;

			const makeBtn = (cfg, isCancel) => {
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = `btn btn-md ${isCancel ? "btn-secondary" : `btn-${cfg.variant || "primary"}`}`;
				btn.id = isCancel ? "btn-app-dialog-cancel" : `btn-app-dialog-${cfg.id}`;
				if (cfg.testId) btn.dataset.testid = cfg.testId;
				btn.textContent = cfg.label;
				btn.addEventListener("click", () => finish(isCancel ? null : cfg.id));
				return btn;
			};

			// Buttons in order; cancel is always last.
			for (const cfg of buttons) {
				const btn = makeBtn(cfg, false);
				els.actions.appendChild(btn);
				if (cfg.focus) focusBtn = btn;
			}
			if (!options.cancelHidden) {
				const cancelBtn = makeBtn({ label: options.cancelText || "Cancel", id: cancelId }, true);
				els.actions.appendChild(cancelBtn);
				if (!focusBtn && variant === "danger") focusBtn = cancelBtn;
			}
			if (!focusBtn) focusBtn = els.actions.querySelector("button:last-child") || els.actions.firstElementChild;

			open(els.overlay, {
				triggerEl,
				dismissible: true,
				initialFocus: focusBtn,
				onEscape: null,
				onClose: () => finish(null),
			});
		});
	}

	/** Serializes dialogs so only one is on screen at a time. */
	function openDialog(options) {
		const run = dialogQueue.then(() => openDialogOnce(options));
		dialogQueue = run.catch(() => {});
		return run;
	}

	function alertDialog({ title = "Notice", message = "", okText = "OK", variant = "primary" } = {}) {
		return openDialog({
			title,
			message,
			variant,
			buttons: [{ id: "ok", label: okText, variant: "primary", focus: true }],
			cancelHidden: true,
		}).then(() => undefined);
	}

	function confirm({
		title = "Confirm Action",
		message = "",
		confirmText = "Confirm",
		cancelText = "Cancel",
		variant = "primary",
	} = {}) {
		return openDialog({
			title,
			message,
			variant,
			cancelText,
			buttons: [{ id: "confirm", label: confirmText, variant: variant === "warning" ? "warning" : variant, focus: variant !== "danger" }],
		}).then((id) => id === "confirm");
	}

	/** choices: [{ id, label, variant, testId }] → Promise<string|null> */
	function choice({ title = "Choose", message = "", choices = [], cancelText = "Cancel", variant = "primary" } = {}) {
		return openDialog({
			title,
			message,
			variant,
			cancelText,
			buttons: choices.map((c) => ({ id: c.id, label: c.label, variant: c.variant || "primary", testId: c.testId })),
		});
	}

	window.UiPrimitives = {
		ModalStack: window.ModalStack,
		alert: alertDialog,
		confirm,
		choice,
		openDialog,
	};
	// Compatibility alias used by plan §3.3 wording.
	window.AppDialog = { confirm, choice, alert: alertDialog };
})();
