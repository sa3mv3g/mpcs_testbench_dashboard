// This file is required by the index.html file and will
// be executed in the renderer process for that window.
// No Node.js APIs are available in this process because
// `nodeIntegration` is turned off. Use `window.api` instead.

const manual_dashboard_max_elements_horz = 15;

window.openTab = function (evt, tabName) {
	console.log(`[Renderer] Switching to tab: ${tabName}`);
	window.api.setActiveDashboard(tabName);
	const tabcontent = document.getElementsByClassName("tab-content");
	for (let i = 0; i < tabcontent.length; i++) {
		tabcontent[i].style.display = "none";
	}

	const tablinks = document.getElementsByClassName("tablinks");
	for (let i = 0; i < tablinks.length; i++) {
		tablinks[i].className = tablinks[i].className.replace(" active", "");
	}

	document.getElementById(tabName).style.display = "block";
	evt.currentTarget.className += " active";
};

/**
 * Typed status notification (ADR 0004 §3.4).
 * showStatus(msg, true)  → error   (legacy boolean)
 * showStatus(msg, false) → info    (legacy boolean)
 * showStatus(msg, { type: 'info'|'success'|'warning'|'error', durationMs })
 */
window.showStatus = function (message, optionsOrIsError = false) {
	const bar = document.getElementById("bottom-status-bar");
	if (!bar) return;
	const opts =
		typeof optionsOrIsError === "object" && optionsOrIsError !== null
			? optionsOrIsError
			: { type: optionsOrIsError ? "error" : "info" };
	const type = ["info", "success", "warning", "error"].includes(opts.type) ? opts.type : "info";
	const durationMs = opts.durationMs ?? (type === "error" ? 6000 : 4000);
	bar.textContent = message;
	bar.title = String(message);
	bar.dataset.statusType = type;
	bar.classList.remove("status-info", "status-success", "status-warning", "status-error");
	bar.classList.add(`status-${type}`);
	bar.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
	clearTimeout(window.statusTimeout);
	window.statusTimeout = setTimeout(() => {
		bar.textContent = "Ready";
		bar.title = "";
		bar.dataset.statusType = "info";
		bar.classList.remove("status-info", "status-success", "status-warning", "status-error");
		bar.classList.add("status-info");
		bar.setAttribute("aria-live", "polite");
	}, durationMs);
};

document.addEventListener("DOMContentLoaded", async () => {
	// Populate App Version
	const getVersionFn =
		window.api?.getAppVersion || window.electronAPI?.getAppVersion;
	if (getVersionFn) {
		try {
			const version = await getVersionFn();
			const versionEl = document.getElementById("app-version");
			if (versionEl && version) {
				versionEl.textContent = `v${version}`;
			}
			const aboutVersionEl = document.getElementById("about-modal-version");
			if (aboutVersionEl && version) {
				aboutVersionEl.textContent = `v${version}`;
			}
		} catch (err) {
			console.error("Failed to load app version:", err);
		}
	}

	// --- External Links Delegate Handler ---
	document.addEventListener("click", (e) => {
		const link = e.target.closest(
			"a.external-link, a[href^='http://'], a[href^='https://']",
		);
		if (link) {
			e.preventDefault();
			const url = link.getAttribute("href");
			if (url) {
				const openFn =
					(window.api && window.api.openExternal) ||
					(window.electronAPI && window.electronAPI.openExternal);
				if (openFn) {
					openFn(url);
				}
			}
		}
	});

// --- About Modal Dialog Handling (ModalStack, ADR 0004 §3.3) ---
const btnAboutDialog = document.getElementById("btn-about-dialog");
const modalAbout = document.getElementById("modal-about");
const btnCloseAboutModal = document.getElementById("btn-close-about-modal");

if (btnAboutDialog && modalAbout) {
	btnAboutDialog.addEventListener("click", () => {
		window.ModalStack.open(modalAbout, {
			triggerEl: btnAboutDialog,
			initialFocus: btnCloseAboutModal,
		});
	});
}

if (btnCloseAboutModal && modalAbout) {
	btnCloseAboutModal.addEventListener("click", () => {
		window.ModalStack.close(modalAbout);
	});
}

	// --- Startup Test Session State (plans/startup-session-setup-ux.md §6.2) ---
	// Mirrors main-process session:get / session:updated payloads. Single source of truth
	// for the hardware profile and unit provenance used by Manual and Sequence dashboards.
	const sessionState = {
		configured: false,
		benchOnly: false,
		active: null,
		lastSaved: null,
		isLocked: false,
		lockReason: null,
	};
	let isManualRecordingActive = false;

	// Escape handling is centralized in ModalStack (ui-primitives.js). No per-modal global listeners here.

	const controlsContainer = document.getElementById("controls-container");

	// --- Global Network State ---
	const CUSTOM_INTERFACE_VALUE = "__custom__";
	const DEFAULT_CUSTOM_INTERFACE_IP = "127.0.0.1";
	const networkInterfaceSelect = document.getElementById(
		"network-interface-select",
	);
	const customInterfaceIpInput = document.getElementById(
		"network-interface-custom-ip",
	);
	const btnConnect = document.getElementById("btn-network-connect");
	const btnDisconnect = document.getElementById("btn-network-disconnect");
	const btnRefresh = document.getElementById("btn-network-refresh");
	const statusText = document.getElementById("network-status-text");

	function isValidIpv4(ip) {
		return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(
			ip,
		);
	}

	function setNetworkStatus(text, stateClass) {
		if (!statusText) return;
		statusText.textContent = text;
		statusText.className = `status-text status-${stateClass}`;
	}

	function syncCustomIpVisibility() {
		if (!customInterfaceIpInput || !networkInterfaceSelect) return;
		const isCustom = networkInterfaceSelect.value === CUSTOM_INTERFACE_VALUE;
		customInterfaceIpInput.style.display = isCustom ? "inline-block" : "none";
		if (isCustom && !customInterfaceIpInput.value.trim()) {
			customInterfaceIpInput.value = DEFAULT_CUSTOM_INTERFACE_IP;
		}
		if (!isCustom) {
			customInterfaceIpInput.classList.remove("input-invalid");
		}
	}

	// Populate Network Interfaces (keep Custom IP option at the bottom)
	if (networkInterfaceSelect && window.api.getNetworkInterfaces) {
		const interfaces = await window.api.getNetworkInterfaces();
		const customOption = networkInterfaceSelect.querySelector(
			`option[value="${CUSTOM_INTERFACE_VALUE}"]`,
		);
		interfaces.forEach((iface) => {
			const opt = document.createElement("option");
			opt.value = iface.address;
			opt.textContent = `${iface.name} - ${iface.address}`;
			if (customOption) {
				networkInterfaceSelect.insertBefore(opt, customOption);
			} else {
				networkInterfaceSelect.appendChild(opt);
			}
		});
	}

	if (networkInterfaceSelect) {
		networkInterfaceSelect.addEventListener("change", () => {
			syncCustomIpVisibility();
			if (
				networkInterfaceSelect.value === CUSTOM_INTERFACE_VALUE &&
				customInterfaceIpInput
			) {
				customInterfaceIpInput.focus();
			}
		});
		syncCustomIpVisibility();
	}

	if (customInterfaceIpInput) {
		customInterfaceIpInput.addEventListener("input", () => {
			customInterfaceIpInput.classList.remove("input-invalid");
		});
		customInterfaceIpInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && btnConnect && !btnConnect.disabled) {
				btnConnect.click();
			}
		});
	}

	btnConnect.addEventListener("click", async () => {
		const isCustomSelected =
			networkInterfaceSelect &&
			networkInterfaceSelect.value === CUSTOM_INTERFACE_VALUE;
		let interfaceIp = null;

		if (isCustomSelected) {
			const customIp = customInterfaceIpInput
				? customInterfaceIpInput.value.trim()
				: "";
			if (!customIp) {
				if (customInterfaceIpInput) {
					customInterfaceIpInput.classList.add("input-invalid");
					customInterfaceIpInput.focus();
				}
				window.showStatus("Please enter a custom IP address", { type: "error" });
				return;
			}
			if (!isValidIpv4(customIp)) {
				if (customInterfaceIpInput) {
					customInterfaceIpInput.classList.add("input-invalid");
					customInterfaceIpInput.focus();
				}
				window.showStatus(
					"Please enter a valid IPv4 address (e.g., 192.168.1.10)",
					{ type: "error" },
				);
				return;
			}
			interfaceIp = customIp;
		} else {
			interfaceIp = networkInterfaceSelect
				? networkInterfaceSelect.value
				: null;
			if (!interfaceIp) {
				window.showStatus("Please select a network interface", { type: "error" });
				return;
			}
		}

		btnConnect.disabled = true;
		if (networkInterfaceSelect) networkInterfaceSelect.disabled = true;
		if (customInterfaceIpInput) customInterfaceIpInput.disabled = true;
		setNetworkStatus("Discovering...", "discovering");

		const res = await window.api.connectAllDevices(interfaceIp, {
			isCustom: isCustomSelected,
		});
		if (res && res.success) {
			btnConnect.style.display = "none";
			if (networkInterfaceSelect) networkInterfaceSelect.style.display = "none";
			if (customInterfaceIpInput) customInterfaceIpInput.style.display = "none";
			btnDisconnect.style.display = "inline-flex";
			btnRefresh.style.display = "inline-flex";
			btnConnect.disabled = false;
			setNetworkStatus("Connected (Polling)", "connected");

			// Refresh UI tables to show newly discovered IPs
			if (typeof loadDevices === "function") loadDevices();
			if (typeof loadMappedSignalsForCal === "function")
				loadMappedSignalsForCal();
			if (typeof window.renderManualDashboard === "function")
				window.renderManualDashboard();
		} else {
			setNetworkStatus(
				res && res.error ? `Error: ${res.error}` : "Error Connecting",
				"error",
			);
			btnConnect.disabled = false;
			if (networkInterfaceSelect) networkInterfaceSelect.disabled = false;
			if (customInterfaceIpInput) customInterfaceIpInput.disabled = false;
		}
	});

	btnDisconnect.addEventListener("click", async () => {
		btnDisconnect.disabled = true;
		const res = await window.api.disconnectAllDevices();
		if (res && res.success) {
			btnDisconnect.style.display = "none";
			btnRefresh.style.display = "none";
			btnConnect.style.display = "inline-flex";
			if (networkInterfaceSelect) {
				networkInterfaceSelect.style.display = "inline-block";
				networkInterfaceSelect.disabled = false;
			}
			if (customInterfaceIpInput) {
				customInterfaceIpInput.disabled = false;
				syncCustomIpVisibility();
			}
			btnDisconnect.disabled = false;
			setNetworkStatus("Disconnected", "disconnected");

			// Refresh UI tables to show cleared IPs
			if (typeof loadDevices === "function") loadDevices();
			if (typeof loadMappedSignalsForCal === "function")
				loadMappedSignalsForCal();
			if (typeof window.renderManualDashboard === "function")
				window.renderManualDashboard();
		} else {
			setNetworkStatus("Error Disconnecting", "error");
			btnDisconnect.disabled = false;
		}
	});

	btnRefresh.addEventListener("click", async () => {
		btnRefresh.disabled = true;
		await window.api.refreshConnections();

		// Refresh UI tables
		if (typeof loadDevices === "function") loadDevices();
		if (typeof loadMappedSignalsForCal === "function")
			loadMappedSignalsForCal();
		if (typeof window.renderManualDashboard === "function")
			window.renderManualDashboard();

		setTimeout(() => {
			btnRefresh.disabled = false;
		}, 1000);
	});

	// --- Live Device Status Monitoring ---
	const liveDeviceStatusContainer =
		document.getElementById("live-device-status");

	// Stream Discovery devices
	if (window.api.onDiscoveryDeviceFound) {
		window.api.onDiscoveryDeviceFound((device) => {
			if (
				liveDeviceStatusContainer.innerHTML.includes("No devices registered") ||
				liveDeviceStatusContainer.innerHTML.includes(
					"No devices discovered yet",
				)
			) {
				liveDeviceStatusContainer.innerHTML = "";
			}
			const div = document.createElement("div");
			div.className = "device-status-item";
			div.innerHTML = `
				<div class="device-status-dot device-status-dot--found"></div>
				[Found] ${device.name} (${device.ip}:${device.port})
			`;
			liveDeviceStatusContainer.appendChild(div);
		});
	}

	if (window.api.onNetworkUpdate) {
		window.api.onNetworkUpdate((statuses) => {
			liveDeviceStatusContainer.innerHTML = "";
			if (!statuses || statuses.length === 0) {
				liveDeviceStatusContainer.innerHTML =
					'<span class="device-status-empty">No devices registered</span>';
				return;
			}
			statuses.forEach((s) => {
				const dotVariant =
					s.state === "LIVE"
						? "live"
						: s.state === "PROBATION"
							? "probation"
							: "offline";
				const age = s.lastResponseAt
					? ((Date.now() - s.lastResponseAt) / 1000).toFixed(1) + "s ago"
					: "never";
				const details = `[${s.state}] Age: ${age} | TOs: ${s.consecutiveTimeouts} | TIDs: ${s.tidMismatches} | BO: ${s.backoffIndex}`;

				const label = s.error
					? `Unit ${s.unitId} (${s.ip}:${s.port}) <span class="device-status-error">[${s.error}]</span>`
					: `Unit ${s.unitId} (${s.ip}:${s.port})`;
				const div = document.createElement("div");
				div.className = "device-status-item";
				// Show details on hover instead of alert popup
				div.title = `${details} | Queue: ${s.queueDepth}`;
				div.innerHTML = `
					<div class="device-status-dot device-status-dot--${dotVariant}"></div>
					<span class="device-status-label">${label}</span>
				`;
				liveDeviceStatusContainer.appendChild(div);
			});
		});
	}

	// --- Global State Polling Listener (Manual Dashboard v2) ---
	const getFeedbackDotId = (guiId) => {
		if (!guiId) return "";
		if (guiId.startsWith("do-")) return guiId.replace(/^do-/, "do-fb-");
		if (guiId.startsWith("ao-")) return guiId.replace(/^ao-/, "ao-fb-");
		if (guiId.startsWith("en_amp-"))
			return guiId.replace(/^en_amp-/, "en_amp-fb-");
		return `${guiId}-fb`;
	};

	if (window.api.onStateUpdate) {
		window.api.onStateUpdate((updates) => {
			updates.forEach(({ guiId, processValue, confirmationState }) => {
				const el = document.getElementById(guiId);
				if (!el) return;

				const feedbackDot = document.getElementById(getFeedbackDotId(guiId));

				if (
					guiId.startsWith("do-") ||
					guiId.startsWith("ao-") ||
					guiId.startsWith("en_amp-")
				) {
					// Update feedback dot for output controls
					if (feedbackDot && feedbackDot !== el) {
						feedbackDot.className = "v2-feedback-dot"; // Reset classes
						feedbackDot.title = `State: ${confirmationState}`;
						if (confirmationState === "PENDING") {
							feedbackDot.classList.add("pending");
						} else if (confirmationState === "MISMATCH") {
							feedbackDot.classList.add("mismatch");
						} else if (confirmationState === "FAULT") {
							feedbackDot.classList.add("fault");
						}
					}
				} else if (guiId.startsWith("di-")) {
					// webaudio-switch (enable=0) used as LED indicator
					el.value = processValue ? 1 : 0;
				} else if (guiId.startsWith("ai-")) {
					// webaudio-param used as read-only numeric display
					el.value =
						typeof processValue === "number" ? processValue.toFixed(1) : "0.0";
				}
			});
		});
	}

	// --- Manual Dashboard v2 — directWrite event handlers ---
	// Helper to fetch dynamic IP & port of a device from the database
	const getDeviceTarget = async (devId) => {
		const devices = await window.api.getDevices();
		const dev = devices.find((d) => d.id === devId);
		if (!dev || !dev.ip) return null;
		return { ip: dev.ip, port: dev.port || 502, id: dev.id };
	};

	// --- Generic Interlocking Engine UI (plans/generic-interlocking-plan.md §7) ---
	const I2I_STORAGE_KEY = "manual_dashboard_interlock_enabled";
	const O2I_STORAGE_KEY = "manual_dashboard_o2i_interlock_enabled";
	let isManualInterlockEnabled = true;
	try {
		if (localStorage.getItem(I2I_STORAGE_KEY) === "false") {
			isManualInterlockEnabled = false;
		}
	} catch (e) {}
	let isO2IInterlockEnabled = false;

	const btnManualInterlock = document.getElementById("btn-manual-interlock");
	const btnO2iInterlock = document.getElementById("btn-manual-o2i-interlock");
	const btnInterlockRules = document.getElementById("btn-interlock-rules");
	const interlockRulesCount = document.getElementById("interlock-rules-count");
	const modalInterlock = document.getElementById("modal-interlock-rules");
	const interlockSpecPill = document.getElementById("interlock-spec-pill");

	const persistLocal = (key, value) => {
		try {
			localStorage.setItem(key, String(value));
		} catch (e) {}
	};

	/** Shows/hides the #manual-lockout overlay (plan §7.3). */
	const setManualLockout = (locked) => {
		const overlay = document.getElementById("manual-lockout");
		if (overlay) overlay.style.display = locked ? "flex" : "none";
	};

	/** Sets a button's content to a bundled SVG icon plus a text label (state is carried by CSS classes). */
	const setIconLabel = (btn, iconName, label) => {
		btn.innerHTML = `${window.UiIcons.iconHtml(iconName, { size: 14 })}<span>${label}</span>`;
	};

	const updateManualInterlockButton = () => {
		if (!btnManualInterlock) return;
		btnManualInterlock.classList.toggle("active", isManualInterlockEnabled);
		btnManualInterlock.setAttribute("aria-pressed", String(isManualInterlockEnabled));
		setIconLabel(
			btnManualInterlock,
			isManualInterlockEnabled ? "link" : "unlink",
			isManualInterlockEnabled ? "Redundant Interlock: ON" : "Redundant Interlock: OFF",
		);
	};

	const updateO2iInterlockButton = () => {
		if (!btnO2iInterlock) return;
		btnO2iInterlock.setAttribute("aria-pressed", String(isO2IInterlockEnabled));
		btnO2iInterlock.classList.toggle("active", isO2IInterlockEnabled);
		setIconLabel(
			btnO2iInterlock,
			"zap",
			isO2IInterlockEnabled ? "Auto-Feedback (O→I): ON" : "Auto-Feedback (O→I): OFF",
		);
	};

	/** Pushes a partial config patch to Main; returns the authoritative config or null on failure. */
	const pushInterlockConfig = async (patch) => {
		if (!window.api || !window.api.setInterlockConfig) return null;
		try {
			const res = await window.api.setInterlockConfig(patch);
			return res && res.config ? res.config : null;
		} catch (err) {
			console.error("Interlock config sync failed:", err);
			return null;
		}
	};

	/** Applies a Main-Process config snapshot to local state, persistence and buttons. */
	const applyInterlockConfigToUi = (cfg) => {
		if (!cfg) return;
		if (
			typeof cfg.iToIEnabled === "boolean" &&
			cfg.iToIEnabled !== isManualInterlockEnabled
		) {
			isManualInterlockEnabled = cfg.iToIEnabled;
			persistLocal(I2I_STORAGE_KEY, isManualInterlockEnabled);
			updateManualInterlockButton();
		}
		if (
			typeof cfg.oToIEnabled === "boolean" &&
			cfg.oToIEnabled !== isO2IInterlockEnabled
		) {
			isO2IInterlockEnabled = cfg.oToIEnabled;
			persistLocal(O2I_STORAGE_KEY, isO2IInterlockEnabled);
			updateO2iInterlockButton();
		}
	};

	// --- Interlock Rules Editor (plans/generic-interlocking-plan.md §7.2) ---
	const interlockState = {
		rules: [],
		filterType: "all",
		filterHw: "all",
		search: "",
		editingRule: null,
	};
	const interlockTbody = document.getElementById("interlock-rules-tbody");
	const interlockEmpty = document.getElementById("interlock-rules-empty");
	const formInterlock = document.getElementById("interlock-rule-form");
	const fInterlockTitle = document.getElementById("interlock-form-title");
	const fName = document.getElementById("interlock-form-name");
	const fType = document.getElementById("interlock-form-type");
	const fHw = document.getElementById("interlock-form-hw");
	const fSource = document.getElementById("interlock-form-source");
	const fEdge = document.getElementById("interlock-form-edge");
	const fBidir = document.getElementById("interlock-form-bidirectional");
	const fBidirWrap = document.getElementById("interlock-form-bidir-wrap");
	const fTargets = document.getElementById("interlock-form-targets");
	const fNotes = document.getElementById("interlock-form-notes");
	const fError = document.getElementById("interlock-form-error");

	const canonicalPin = (raw) => {
		const m = String(raw || "")
			.trim()
			.toUpperCase()
			.match(/^([IO])-(\d+)$/);
		if (!m) return "";
		return `${m[1]}-${String(parseInt(m[2], 10)).padStart(2, "0")}`;
	};

	/** Human-readable pin label for the active spec, from SIGNAL_LABELS. */
	const pinLabel = (tag) => {
		const entry = window.SIGNAL_LABELS && window.SIGNAL_LABELS[tag];
		if (!entry) return "";
		return entry[getActiveManualHardwareVersion()] || "";
	};

	const pinDisplay = (tag) => {
		const label = pinLabel(tag);
		return label ? `${tag} — ${label}` : tag;
	};

	const buildPinOptions = (prefix, count, selected) => {
		const frag = document.createDocumentFragment();
		for (let i = 0; i < count; i++) {
			const tag = `${prefix}-${String(i).padStart(2, "0")}`;
			const opt = document.createElement("option");
			opt.value = tag;
			opt.textContent = pinDisplay(tag);
			if (tag === selected) opt.selected = true;
			frag.appendChild(opt);
		}
		return frag;
	};

	const populateSourceOptions = (type, selected) => {
		const isI2I = type === "I_TO_I";
		fSource.replaceChildren(
			buildPinOptions(isI2I ? "I" : "O", isI2I ? 128 : 80, selected),
		);
	};

	const updateFormTargetVisibility = () => {
		const edge = fEdge.value;
		fTargets.querySelectorAll(".interlock-target-falling").forEach((sel) => {
			sel.style.display = edge === "rising" ? "none" : "";
		});
	};

	const buildTargetRow = (target) => {
		const row = document.createElement("div");
		row.className = "interlock-target-row";

		const tagSel = document.createElement("select");
		tagSel.className = "interlock-target-tag";
		tagSel.setAttribute("aria-label", "Target input pin");
		tagSel.appendChild(buildPinOptions("I", 128, target ? target.tag : "I-00"));

		const valSel = document.createElement("select");
		valSel.className = "interlock-target-value";
		valSel.setAttribute("aria-label", "On trigger value");
		valSel.append(
			new Option("On trigger: 1 (HIGH)", "1"),
			new Option("On trigger: 0 (LOW)", "0"),
		);
		valSel.value = target && target.value === 0 ? "0" : "1";

		const fallSel = document.createElement("select");
		fallSel.className = "interlock-target-falling";
		fallSel.setAttribute("aria-label", "On falling edge value");
		fallSel.append(
			new Option("On falling: Unchanged", ""),
			new Option("On falling: 0 (LOW)", "0"),
			new Option("On falling: 1 (HIGH)", "1"),
		);
		fallSel.value =
			target && target.onFallingValue === 0
				? "0"
				: target && target.onFallingValue === 1
					? "1"
					: "";

		const removeBtn = document.createElement("button");
		removeBtn.type = "button";
		removeBtn.className = "btn btn-icon btn-danger-outline";
		removeBtn.innerHTML = window.UiIcons.iconHtml("x", { size: 12 });
		removeBtn.setAttribute("aria-label", "Remove target");
		removeBtn.title = "Remove target";
		removeBtn.setAttribute("aria-label", "Remove target");
		removeBtn.addEventListener("click", () => row.remove());

		row.append(tagSel, valSel, fallSel, removeBtn);
		return row;
	};

	const collectFormTargets = () => {
		const edge = fEdge.value;
		const out = [];
		fTargets.querySelectorAll(".interlock-target-row").forEach((row) => {
			const tag = row.querySelector(".interlock-target-tag").value;
			const value = Number(row.querySelector(".interlock-target-value").value);
			const fallRaw = row.querySelector(".interlock-target-falling").value;
			let onFallingValue = null;
			if (edge === "falling") {
				onFallingValue = fallRaw === "" ? value : Number(fallRaw);
			} else if (edge === "both" && fallRaw !== "") {
				onFallingValue = Number(fallRaw);
			}
			out.push({ tag, value, onFallingValue });
		});
		return out;
	};

	const showFormError = (messages) => {
		if (!fError) return;
		if (!messages || messages.length === 0) {
			fError.style.display = "none";
			fError.textContent = "";
			return;
		}
		fError.textContent = messages.join("\n");
		fError.style.display = "block";
	};

	const closeRuleForm = () => {
		if (formInterlock) formInterlock.style.display = "none";
		interlockState.editingRule = null;
		showFormError(null);
	};

	const openRuleForm = (rule) => {
		interlockState.editingRule = rule || null;
		fInterlockTitle.textContent = rule
			? `Edit Rule #${rule.id}`
			: "Add Rule";
		fName.value = rule ? rule.name : "";
		fType.value = rule ? rule.rule_type : "O_TO_I";
		fHw.value = rule ? rule.hardware_version : "all";
		populateSourceOptions(fType.value, rule ? rule.source_tag : "");
		fEdge.value = rule ? rule.trigger_edge : "both";
		fBidir.checked = !!(rule && rule.bidirectional);
		fBidir.disabled = fType.value !== "I_TO_I";
		if (fBidir.disabled) fBidir.checked = false;
		fBidirWrap.classList.toggle("is-disabled", fBidir.disabled);
		fNotes.value = rule ? rule.notes || "" : "";

		fTargets.replaceChildren();
		const targets =
			rule && Array.isArray(rule.targets) && rule.targets.length > 0
				? rule.targets
				: [{ tag: "I-00", value: 1, onFallingValue: 0 }];
		for (const t of targets) fTargets.appendChild(buildTargetRow(t));
		updateFormTargetVisibility();
		showFormError(null);
		formInterlock.style.display = "flex";
		fName.focus();
	};

	const saveRuleFromForm = async () => {
		const name = fName.value.trim();
		const sourceTag = canonicalPin(fSource.value);
		const targets = collectFormTargets();
		const errors = [];
		if (!name) errors.push("Rule name is required.");
		if (!sourceTag) errors.push("Select a source pin.");
		if (targets.length === 0) errors.push("At least one target pin is required.");
		for (const t of targets) {
			if (t.tag === sourceTag) {
				errors.push(`Target ${t.tag} cannot equal the source pin.`);
			}
		}
		if (errors.length > 0) {
			showFormError(errors);
			return;
		}

		const existing = interlockState.editingRule;
		const payload = {
			name,
			rule_type: fType.value,
			hardware_version: fHw.value,
			source_tag: sourceTag,
			trigger_edge: fEdge.value,
			bidirectional: fType.value === "I_TO_I" && fBidir.checked,
			targets,
			enabled: existing ? !!existing.enabled : true,
			notes: fNotes.value.trim(),
		};
		if (existing) payload.id = existing.id;

		try {
			const res = await window.api.saveInterlockRule(payload);
			if (!res || !res.success) {
				const msgs = [];
				if (res && res.error) msgs.push(res.error);
				if (res && res.fieldErrors) {
					for (const [field, msg] of Object.entries(res.fieldErrors)) {
						msgs.push(`${field}: ${msg}`);
					}
				}
				showFormError(msgs.length ? msgs : ["Save failed."]);
				return;
			}
			closeRuleForm();
			await refreshInterlockRules();
			if (typeof window.showStatus === "function") {
				window.showStatus(`Interlock rule "${name}" saved`, { type: "success" });
			}
		} catch (err) {
			showFormError([`Save failed: ${err.message}`]);
		}
	};

	const badge = (text, cls) => {
		const span = document.createElement("span");
		span.className = `interlock-badge ${cls}`;
		span.textContent = text;
		return span;
	};

	const filteredInterlockRules = () => {
		const active = getActiveManualHardwareVersion();
		const q = interlockState.search.trim().toLowerCase();
		const hw = interlockState.filterHw;
		return interlockState.rules.filter((r) => {
			if (interlockState.filterType !== "all" && r.rule_type !== interlockState.filterType) {
				return false;
			}
			if (hw === "active" && !(r.hardware_version === "all" || r.hardware_version === active)) {
				return false;
			}
			if ((hw === "v2" || hw === "v3") && r.hardware_version !== hw) return false;
			if (hw === "all-hw" && r.hardware_version !== "all") return false;
			if (q) {
				const hay = [
					r.name,
					r.source_tag,
					pinLabel(r.source_tag),
					r.notes,
					...(r.targets || []).map((t) => `${t.tag} ${pinLabel(t.tag)}`),
				]
					.join(" ")
					.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	};

	const renderInterlockRulesTable = () => {
		if (!interlockTbody) return;
		const rows = filteredInterlockRules();
		interlockTbody.replaceChildren();
		interlockEmpty.style.display = rows.length === 0 ? "block" : "none";

		for (const rule of rows) {
			const tr = document.createElement("tr");
			tr.dataset.ruleId = String(rule.id);

			// Enabled toggle
			const tdEnabled = document.createElement("td");
			const cb = document.createElement("input");
			cb.type = "checkbox";
			cb.checked = !!rule.enabled;
			cb.className = "interlock-rule-enabled";
			cb.setAttribute("aria-label", `Enable rule ${rule.name}`);
			cb.addEventListener("change", async () => {
				try {
					const res = await window.api.toggleInterlockRule(rule.id, cb.checked);
					if (!res || !res.success) throw new Error((res && res.error) || "toggle failed");
					await refreshInterlockRules();
				} catch (err) {
					cb.checked = !cb.checked;
					if (typeof window.showStatus === "function") {
						window.showStatus(`Rule toggle failed: ${err.message}`, { type: "error" });
					}
				}
			});
			tdEnabled.appendChild(cb);

			// Type
			const tdType = document.createElement("td");
			tdType.appendChild(
				badge(
					rule.rule_type === "I_TO_I" ? "I→I" : "O→I",
					rule.rule_type === "I_TO_I" ? "interlock-badge--i2i" : "interlock-badge--o2i",
				),
			);

			// Spec
			const tdHw = document.createElement("td");
			tdHw.appendChild(badge(String(rule.hardware_version).toUpperCase(), "interlock-badge--hw"));

			// Name & notes
			const tdName = document.createElement("td");
			const nameEl = document.createElement("div");
			nameEl.className = "interlock-rule-name";
			nameEl.textContent = rule.name;
			tdName.appendChild(nameEl);
			if (rule.notes) {
				const notesEl = document.createElement("div");
				notesEl.className = "interlock-rule-notes";
				notesEl.textContent = rule.notes;
				tdName.appendChild(notesEl);
			}

			// Source pin
			const tdSource = document.createElement("td");
			tdSource.textContent = pinDisplay(rule.source_tag);

			// Edge + bidirectional
			const tdEdge = document.createElement("td");
			const edgeText = { rising: "Rising", falling: "Falling", both: "Both" }[rule.trigger_edge] || rule.trigger_edge;
			tdEdge.append(document.createTextNode(edgeText));
			if (rule.bidirectional) {
				tdEdge.append(" ", badge("⇄ Bidir", "interlock-badge--bidir"));
			}

			// Targets
			const tdTargets = document.createElement("td");
			for (const t of rule.targets || []) {
				const chip = document.createElement("span");
				chip.className = "interlock-target-chip";
				const fall = t.onFallingValue === null || t.onFallingValue === undefined ? "–" : t.onFallingValue;
				chip.textContent = `${t.tag}: ${t.value}/${fall}`;
				chip.title = pinDisplay(t.tag);
				tdTargets.appendChild(chip);
			}

			// Actions
			const tdActions = document.createElement("td");
			const btnEdit = document.createElement("button");
			btnEdit.type = "button";
			btnEdit.className = "btn btn-sm btn-secondary";
			btnEdit.textContent = "Edit";
			btnEdit.addEventListener("click", () => openRuleForm(rule));
			const btnDel = document.createElement("button");
			btnDel.type = "button";
			btnDel.className = "btn btn-sm btn-danger-outline";
			btnDel.textContent = "Delete";
			btnDel.addEventListener("click", async () => {
				const ok = await window.UiPrimitives.confirm({
					title: "Delete Interlock Rule",
					message: `Delete interlock rule "${rule.name}"?`,
					confirmText: "Delete Rule",
					variant: "danger",
				});
				if (!ok) return;
				try {
					const res = await window.api.deleteInterlockRule(rule.id);
					if (!res || !res.success) throw new Error((res && res.error) || "delete failed");
					await refreshInterlockRules();
				} catch (err) {
					if (typeof window.showStatus === "function") {
						window.showStatus(`Delete failed: ${err.message}`, { type: "error" });
					}
				}
			});
			tdActions.append(btnEdit, " ", btnDel);

			tr.append(tdEnabled, tdType, tdHw, tdName, tdSource, tdEdge, tdTargets, tdActions);
			interlockTbody.appendChild(tr);
		}
	};

	const updateInterlockRulesCountBadge = () => {
		if (!interlockRulesCount) return;
		const active = getActiveManualHardwareVersion();
		const n = interlockState.rules.filter(
			(r) => r.enabled && (r.hardware_version === "all" || r.hardware_version === active),
		).length;
		interlockRulesCount.textContent = String(n);
		interlockRulesCount.title = `${n} enabled rule(s) for MPCS ${active.toUpperCase()}`;
	};

	const refreshInterlockRules = async () => {
		if (!window.api || !window.api.listInterlockRules) return;
		try {
			const rules = await window.api.listInterlockRules();
			interlockState.rules = Array.isArray(rules) ? rules : [];
		} catch (err) {
			if (typeof window.showStatus === "function") {
				window.showStatus(`Failed to load interlock rules: ${err.message}`, { type: "error" });
			}
			return;
		}
		renderInterlockRulesTable();
		updateInterlockRulesCountBadge();
	};

	const openInterlockModal = async () => {
		if (!modalInterlock) return;
		if (interlockSpecPill) {
			interlockSpecPill.textContent = `Active Spec: MPCS ${getActiveManualHardwareVersion().toUpperCase()}`;
		}
		closeRuleForm();
		window.ModalStack.open(modalInterlock, {
			triggerEl: btnInterlockRules,
			initialFocus: document.getElementById("btn-add-interlock-rule"),
			// Sub-form closes first; only then does Escape dismiss the modal.
			onEscape: () => {
				if (formInterlock && formInterlock.style.display === "flex") {
					closeRuleForm();
					return true;
				}
				return false;
			},
		});
		await refreshInterlockRules();
	};

	const closeInterlockModal = () => {
		closeRuleForm();
		if (modalInterlock) window.ModalStack.close(modalInterlock);
	};

	const isInterlockModalOpen = () =>
		!!modalInterlock && window.ModalStack.isOpen(modalInterlock);

	/** One-time wiring + startup sync (plan §7.3 & §6.6). */
	const initInterlockUi = async () => {
		updateManualInterlockButton();
		updateO2iInterlockButton();

		if (btnManualInterlock) {
			btnManualInterlock.addEventListener("click", async () => {
				isManualInterlockEnabled = !isManualInterlockEnabled;
				persistLocal(I2I_STORAGE_KEY, isManualInterlockEnabled);
				updateManualInterlockButton();
				await pushInterlockConfig({ iToIEnabled: isManualInterlockEnabled });
				if (typeof window.showStatus === "function") {
					window.showStatus(
						`Manual Dashboard Redundant Interlock ${isManualInterlockEnabled ? "ENABLED" : "DISABLED"}`,
					);
				}
			});
		}

		if (btnO2iInterlock) {
			btnO2iInterlock.addEventListener("click", async () => {
				const next = !isO2IInterlockEnabled;
				const cfg = await pushInterlockConfig({ oToIEnabled: next });
				if (!cfg) {
					if (typeof window.showStatus === "function") {
						window.showStatus("Auto-Feedback (O→I) toggle failed: Main process unavailable", { type: "error" });
					}
					return;
				}
				applyInterlockConfigToUi(cfg);
				if (typeof window.showStatus === "function") {
					window.showStatus(
						`Auto-Feedback (O→I) ${isO2IInterlockEnabled ? "ENABLED" : "DISABLED"}`,
					);
				}
			});
		}

		if (btnInterlockRules) {
			btnInterlockRules.addEventListener("click", () => openInterlockModal());
		}

		// Rules Editor wiring
		document.getElementById("btn-close-interlock-modal")?.addEventListener("click", closeInterlockModal);
		document.getElementById("btn-done-interlock-modal")?.addEventListener("click", closeInterlockModal);
		// Backdrop click and Escape are handled by ModalStack.

		document.querySelectorAll("#modal-interlock-rules .interlock-tab").forEach((tab) => {
			tab.addEventListener("click", () => {
				interlockState.filterType = tab.dataset.filter || "all";
				document.querySelectorAll("#modal-interlock-rules .interlock-tab").forEach((t) => {
					const on = t === tab;
					t.classList.toggle("active", on);
					t.setAttribute("aria-selected", String(on));
				});
				renderInterlockRulesTable();
			});
		});
		document.getElementById("interlock-filter-hw")?.addEventListener("change", (e) => {
			interlockState.filterHw = e.target.value;
			renderInterlockRulesTable();
		});
		document.getElementById("interlock-search-input")?.addEventListener("input", (e) => {
			interlockState.search = e.target.value;
			renderInterlockRulesTable();
		});
		document.getElementById("btn-add-interlock-rule")?.addEventListener("click", () => openRuleForm(null));
		document.getElementById("btn-cancel-interlock-rule")?.addEventListener("click", closeRuleForm);
		document.getElementById("btn-save-interlock-rule")?.addEventListener("click", saveRuleFromForm);
		document.getElementById("btn-add-interlock-target")?.addEventListener("click", () => {
			fTargets.appendChild(buildTargetRow({ tag: "I-00", value: 1, onFallingValue: 0 }));
			updateFormTargetVisibility();
		});
		fType.addEventListener("change", () => {
			populateSourceOptions(fType.value, "");
			fBidir.disabled = fType.value !== "I_TO_I";
			if (fBidir.disabled) fBidir.checked = false;
			fBidirWrap.classList.toggle("is-disabled", fBidir.disabled);
		});
		fEdge.addEventListener("change", updateFormTargetVisibility);

		document.getElementById("btn-export-interlock-rules")?.addEventListener("click", async () => {
			try {
				const res = await window.api.exportInterlockRules();
				if (!res || res.canceled) return;
				if (res.success) {
					window.showStatus(`Exported ${res.count} interlock rule(s)`, { type: "success" });
				} else {
					window.showStatus(`Export failed: ${res.error || "unknown error"}`, { type: "error" });
				}
			} catch (err) {
				window.showStatus(`Export failed: ${err.message}`, { type: "error" });
			}
		});

		document.getElementById("btn-import-interlock-rules")?.addEventListener("click", async () => {
			// 3-way choice: Merge / Replace All / Cancel (Cancel aborts without touching rules).
			const mode = await window.UiPrimitives.choice({
				title: "Import Interlock Rules",
				message: "Choose how to apply the imported JSON rules:",
				variant: "primary",
				choices: [
					{ id: "merge", label: "Merge with Existing", variant: "primary", testId: "interlock-import-merge" },
					{ id: "replace", label: "Replace All Rules", variant: "danger", testId: "interlock-import-replace" },
				],
				cancelText: "Cancel",
			});
			if (!mode) return;
			const replace = mode === "replace";
			try {
				const res = await window.api.importInterlockRules({ mode });
				if (!res || res.canceled) return;
				if (res.success) {
					window.showStatus(`Imported ${res.importedCount ?? 0} rule(s) (${replace ? "replace" : "merge"})`, { type: "success" });
					await refreshInterlockRules();
				} else {
					const detail = Array.isArray(res.errors)
						? res.errors.slice(0, 3).map((e) => (typeof e === "string" ? e : e.error || JSON.stringify(e))).join("; ")
						: res.error;
					window.showStatus(`Import failed: ${detail || "unknown error"}`, { type: "error" });
				}
			} catch (err) {
				window.showStatus(`Import failed: ${err.message}`, { type: "error" });
			}
		});

		document.getElementById("btn-reset-interlock-rules")?.addEventListener("click", async () => {
			const ok = await window.UiPrimitives.confirm({
				title: "Reset Interlock Rules",
				message: "Reset all interlock rules to factory defaults? Custom rules will be deleted.",
				confirmText: "Reset to Defaults",
				variant: "danger",
			});
			if (!ok) return;
			try {
				const res = await window.api.resetInterlockRulesToDefaults();
				if (res && res.success) {
					window.showStatus(`Interlock rules reset to ${res.count} factory defaults`, { type: "success" });
					await refreshInterlockRules();
				} else {
					window.showStatus("Reset failed", { type: "error" });
				}
			} catch (err) {
				window.showStatus(`Reset failed: ${err.message}`, { type: "error" });
			}
		});

		// Startup sync: iToI from localStorage -> Main; oToI persisted preference -> Main, then pull authoritative config.
		let storedO2I = false;
		try {
			storedO2I = localStorage.getItem(O2I_STORAGE_KEY) === "true";
		} catch (e) {}
		if (window.api && window.api.setInterlockConfig) {
			await pushInterlockConfig({
				iToIEnabled: isManualInterlockEnabled,
				oToIEnabled: storedO2I,
			});
		}
		if (window.api && window.api.getInterlockConfig) {
			try {
				const cfg = await window.api.getInterlockConfig();
				if (cfg) applyInterlockConfigToUi(cfg);
			} catch (err) {
				console.error("getInterlockConfig failed:", err);
			}
		}
		updateO2iInterlockButton();

		await refreshInterlockRules();

		// Lockout on reload while a sequence is already running
		if (window.api && window.api.getSequenceStatus) {
			try {
				const st = await window.api.getSequenceStatus();
				if (st && st.isRunning) setManualLockout(true);
			} catch (e) {}
		}
	};

	// Active hardware spec comes exclusively from the session (plans §5.2). Bench/unconfigured mode defaults to V3.
	const getActiveManualHardwareVersion = () => {
		if (sessionState.configured && sessionState.active) {
			return sessionState.active.hardware_version === "v2" ? "v2" : "v3";
		}
		return "v3";
	};

	const setSwitchElementValue = (el, targetVal) => {
		if (!el) return;
		if (typeof el.setValue === "function") {
			el.setValue(targetVal, false);
		} else {
			el.value = targetVal;
		}
	};

	// --- WAG-5 Latched Macro Switches (Manual Dashboard v2) ---
	const MS = window.MacroSwitches;
	const MACRO_COLLAPSE_KEY = "manual_dashboard_macros_collapsed";
	let isMacroWriteInFlight = false;

	const readCurrentDoSwitchStates = () => {
		const states = {};
		document.querySelectorAll(".v2-do-switch").forEach((sw) => {
			if (sw.id.startsWith("do-")) states[sw.id] = sw.value ? 1 : 0;
		});
		return states;
	};

	const syncAllMacroSwitchStates = () => {
		if (!MS) return;
		const states = MS.evaluateAllMacroStates(readCurrentDoSwitchStates());
		let onCount = 0;
		let partialCount = 0;
		for (const def of MS.MACRO_DEFINITIONS) {
			const state = states[def.id];
			if (state === "on") onCount++;
			else if (state === "partial") partialCount++;

			const btn = document.getElementById(`macro-${def.id}`);
			if (!btn) continue;
			btn.dataset.state = state;
			btn.setAttribute("aria-pressed", state === "on" ? "true" : "false");
			btn.classList.remove("macro-on", "macro-partial", "macro-off");
			btn.classList.add(`macro-${state}`);

			const pill = btn.querySelector(".macro-state-pill");
			if (pill) {
				const pillText = def.enforceOnly
					? { on: "SAFE", partial: "PARTIAL", off: "HIGH" }
					: { on: "ON", partial: "PARTIAL", off: "OFF" };
				const pillClass = def.enforceOnly
					? { on: "safe", partial: "partial", off: "high" }
					: { on: "on", partial: "partial", off: "off" };
				pill.textContent = pillText[state];
				pill.className = `macro-state-pill ${pillClass[state]}`;
			}
		}
		const summary = document.getElementById("macro-panel-summary");
		if (summary) {
			summary.textContent = `${onCount} ON | ${partialCount} PARTIAL | ${MS.MACRO_DEFINITIONS.length} macros`;
		}
	};

	const createMacroButton = (def) => {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.id = `macro-${def.id}`;
		btn.dataset.macroId = def.id;
		btn.className = def.isMaster
			? "v2-macro-btn v2-macro-btn-master"
			: "v2-macro-btn";
		btn.title = MS.formatMacroTooltip(def.id);
		btn.setAttribute("aria-pressed", "false");

		const name = document.createElement("span");
		name.className = "macro-name";
		name.textContent = def.label;

		const meta = document.createElement("span");
		meta.className = "macro-meta";
		meta.textContent = `${Object.keys(def.onPins).length} pins`;

		const pill = document.createElement("span");
		pill.className = "macro-state-pill off";
		pill.textContent = "OFF";

		btn.append(name, meta, pill);
		btn.addEventListener("click", () => handleMacroClick(def.id));
		return btn;
	};

	const renderMacroButtons = () => {
		if (!MS) return;
		const gridInitial = document.getElementById("macro-grid-initial-healthy");
		const gridMultiDi = document.getElementById("macro-grid-multi-di");
		if (!gridInitial || !gridMultiDi) return;
		gridInitial.innerHTML = "";
		gridMultiDi.innerHTML = "";

		const subgroupRows = {};
		for (const def of MS.MACRO_DEFINITIONS) {
			const btn = createMacroButton(def);
			if (def.section === "initial-healthy") {
				gridInitial.appendChild(btn);
			} else if (!def.subgroup) {
				gridMultiDi.appendChild(btn);
			} else {
				if (!subgroupRows[def.subgroup]) {
					const wrapper = document.createElement("div");
					wrapper.className = "v2-macro-subgroup";
					const title = document.createElement("div");
					title.className = "v2-macro-subgroup-title";
					title.textContent = def.subgroup;
					const row = document.createElement("div");
					row.className = "v2-macro-grid";
					wrapper.append(title, row);
					gridMultiDi.appendChild(wrapper);
					subgroupRows[def.subgroup] = row;
				}
				subgroupRows[def.subgroup].appendChild(btn);
			}
		}
		syncAllMacroSwitchStates();
	};

	const setMacroFeedbackDot = (guiId, cls, label) => {
		const dot = document.getElementById(getFeedbackDotId(guiId));
		if (!dot) return;
		dot.className = cls ? `v2-feedback-dot ${cls}` : "v2-feedback-dot";
		dot.title = `State: ${label}`;
	};

	const handleMacroClick = async (macroId) => {
		if (!MS) return;
		if (isMacroWriteInFlight) {
			window.showStatus("A macro write is already in progress", { type: "error" });
			return;
		}
		isMacroWriteInFlight = true;
		const macroButtons = Array.from(document.querySelectorAll(".v2-macro-btn"));
		for (const b of macroButtons) b.classList.add("is-busy");

		try {
			const current = MS.evaluateMacroState(
				macroId,
				readCurrentDoSwitchStates(),
			);
			const nextState = MS.getNextMacroToggleState(macroId, current);
			const plan = MS.computeMacroWritePlan(macroId, nextState);
			const devices = await window.api.getDevices();

			await MS.executeMacroPlan(plan, {
				getDevices: () => devices,
				getCurrentPinValue: (guiId) => {
					const el = document.getElementById(guiId);
					return el ? Number(el.value) : 0;
				},
				setDesiredStatesBatch: (entries) =>
					window.api.setDesiredStatesBatch(entries),
				setDesiredState: (guiId, value) =>
					window.api.setDesiredState(guiId, value),
				setFeedbackDotPending: (guiId) =>
					setMacroFeedbackDot(guiId, "pending", "PENDING"),
				clearFeedbackDot: (guiId) => setMacroFeedbackDot(guiId, "", "SYNCED"),
				directWrite: (params) => window.api.directWrite(params),
				setSwitchValue: (guiId, val) =>
					setSwitchElementValue(document.getElementById(guiId), val),
				showStatus: (msg, isError) => window.showStatus(msg, isError),
			});
		} catch (err) {
			window.showStatus(`Macro failed: ${err.message}`, { type: "error" });
		} finally {
			isMacroWriteInFlight = false;
			for (const b of macroButtons) b.classList.remove("is-busy");
			syncAllMacroSwitchStates();
		}
	};

	const macroPanelBody = document.getElementById("v2-macro-body");
	const btnToggleMacroPanel = document.getElementById("btn-toggle-macro-panel");
	const setMacroPanelCollapsed = (collapsed) => {
		if (macroPanelBody) {
			macroPanelBody.style.display = collapsed ? "none" : "";
		}
		if (btnToggleMacroPanel) {
			btnToggleMacroPanel.setAttribute("aria-expanded", String(!collapsed));
		}
		if (btnToggleMacroPanel) {
			btnToggleMacroPanel.classList.toggle("is-collapsed", collapsed);
		}
		try {
			localStorage.setItem(MACRO_COLLAPSE_KEY, String(collapsed));
		} catch (e) {}
	};
	if (btnToggleMacroPanel) {
		btnToggleMacroPanel.addEventListener("click", () => {
			const isCollapsed =
				macroPanelBody !== null && macroPanelBody.style.display === "none";
			setMacroPanelCollapsed(!isCollapsed);
		});
	}
	try {
		setMacroPanelCollapsed(localStorage.getItem(MACRO_COLLAPSE_KEY) === "true");
	} catch (e) {}

	renderMacroButtons();

	/* Digital output switches (webaudio-switch) — writeCoil on change */
	document.querySelectorAll(".v2-do-switch").forEach((sw) => {
		sw.addEventListener("change", async (e) => {
			try {
				const dev = parseInt(e.target.dataset.dev, 10);
				const addr = parseInt(e.target.dataset.addr, 10);
				const val = e.target.value; // webaudio-switch: 0 or 1
				const prevVal = val ? 0 : 1;
				const guiId = e.target.id;

				const targetDev = await getDeviceTarget(dev);
				if (!targetDev) {
					window.showStatus(
						`Cannot write: Device ${dev} is not configured or offline`,
						{ type: "error" },
					);
					setSwitchElementValue(e.target, prevVal);
					return;
				}

				// Mark desired state PENDING before Modbus write so polling loop never treats the new value as MISMATCH
				await window.api.setDesiredState(guiId, val);

				const res = await window.api.directWrite({
					ip: targetDev.ip,
					port: targetDev.port,
					fc: "writeCoil",
					address: addr,
					value: !!val,
					unitId: dev,
				});

				if (!res || !res.success) {
					await window.api.setDesiredState(guiId, prevVal);
					const errMsg =
						res && res.error
							? res.error
							: `Device ${dev} is offline or write failed`;
					window.showStatus(`Cannot write: ${errMsg}`, { type: "error" });
					setSwitchElementValue(e.target, prevVal);
					return;
				}

				// Unified Generic Interlocking Engine (plan §7.3): Main evaluates I→I rules
				// (gated by interlockConfig.iToIEnabled) and performs the 3-way sync for every twin.
				if (window.api.triggerInputInterlock) {
					try {
						const iRes = await window.api.triggerInputInterlock({
							guiId,
							value: val ? 1 : 0,
							hardwareVersion: getActiveManualHardwareVersion(),
						});
						// Apply successful twin writes synchronously so UI is consistent before any IPC event arrives.
						if (iRes && Array.isArray(iRes.applied)) {
							for (const item of iRes.applied) {
								if (!item || !item.guiId) continue;
								setSwitchElementValue(
									document.getElementById(item.guiId),
									item.value ? 1 : 0,
								);
							}
						}
						if (iRes && iRes.offline && iRes.offline.length > 0) {
							const tags = iRes.offline
								.map((o) => `${o.tag} (Device ${o.devId})`)
								.join(", ");
							window.showStatus(`Interlock target offline: ${tags}`, { type: "error" });
						} else if (iRes && iRes.failed && iRes.failed.length > 0) {
							const msg = iRes.failed
								.map((f) => `${f.tag}: ${f.error}`)
								.join("; ");
							window.showStatus(`Interlock target write failed: ${msg}`, { type: "error" });
						}
					} catch (rdtErr) {
						console.error("Interlock trigger error:", rdtErr);
					}
				}
			} finally {
				syncAllMacroSwitchStates();
			}
		});
	});

	/* Analog output sliders (webaudio-slider) — writeRegister on change */
	document.querySelectorAll(".v2-ao-slider").forEach((slider) => {
		slider.dataset.lastVal = slider.value || 0;
		slider.addEventListener("change", async (e) => {
			/* webaudio-slider fires 'change' continuously while dragging and
			 * on release. We write on every change for live feel. */
			const dev = parseInt(e.target.dataset.dev, 10);
			const addr = parseInt(e.target.dataset.addr, 10);
			const rawVal = Math.round(e.target.value);
			const prevVal = parseFloat(
				e.target.dataset.lastVal != null ? e.target.dataset.lastVal : 0,
			);
			const guiId = e.target.id;

			const targetDev = await getDeviceTarget(dev);
			if (!targetDev) {
				window.showStatus(
					`Cannot write: Device ${dev} is not configured or offline`,
					{ type: "error" },
				);
				if (typeof e.target.setValue === "function") {
					e.target.setValue(prevVal, false);
				} else {
					e.target.value = prevVal;
				}
				e.target.dispatchEvent(new Event("input"));
				return;
			}

			const res = await window.api.directWrite({
				ip: targetDev.ip,
				port: targetDev.port,
				fc: "writeRegister",
				address: addr,
				value: rawVal,
				unitId: dev,
			});

			if (!res || !res.success) {
				const errMsg =
					res && res.error
						? res.error
						: `Device ${dev} is offline or write failed`;
				window.showStatus(`Cannot write: ${errMsg}`, { type: "error" });
				if (typeof e.target.setValue === "function") {
					e.target.setValue(prevVal, false);
				} else {
					e.target.value = prevVal;
				}
				e.target.dispatchEvent(new Event("input"));
				return;
			}

			slider.dataset.lastVal = rawVal;
			// Save desired state ONLY after successful write
			await window.api.setDesiredState(guiId, rawVal);
		});
	});

	// --- Set sprite src from preloaded data URIs (avoids Electron path issues) ---
	if (window.SWITCH_METAL_SRC) {
		document.querySelectorAll(".v2-do-switch").forEach((sw) => {
			sw.src = window.SWITCH_METAL_SRC;
		});
	}

	// --- Dynamic Feedback Dot Generation ---
	// Appends a feedback dot to each output widget. The dot is absolutely
	// positioned in the top-right corner of the widget via CSS and is invisible
	// in the SYNCED state, only appearing for PENDING/MISMATCH/FAULT.
	const generateFeedbackDots = () => {
		document
			.querySelectorAll(".v2-do-switch, .v2-ao-slider")
			.forEach((control) => {
				const guiId = control.id;
				const fbId = getFeedbackDotId(guiId);
				if (!fbId || fbId === guiId) return;

				const dot = document.createElement("div");
				dot.id = fbId;
				dot.className = "v2-feedback-dot";
				dot.title = "State: SYNCED";

				// The widget container holds the label, the control, and (for ao) the readout.
				const widget = control.closest(".v2-widget");
				if (widget) {
					widget.appendChild(dot);
				}
			});
	};
	generateFeedbackDots();

	// --- Initialize Desired States from DB ---
	const initDesiredStates = async () => {
		const states = await window.api.getDesiredStates();
		for (const [guiId, val] of Object.entries(states)) {
			const el = document.getElementById(guiId);
			if (!el) continue;

			if (guiId.startsWith("do-") || guiId.startsWith("en_amp-")) {
				// webaudio-switch: set .value (0 or 1)
				if (typeof el.setValue === "function") el.setValue(val ? 1 : 0, false);
				else el.value = val ? 1 : 0;
			} else if (guiId.startsWith("ao-")) {
				// webaudio-slider: set .value directly
				el.dataset.lastVal = val;
				if (typeof el.setValue === "function") el.setValue(val, false);
				else el.value = val;
				el.dispatchEvent(new Event("input"));
			}
		}
	};
	initDesiredStates().then(syncAllMacroSwitchStates);

	// --- 1. Manual Dashboard Logic (v1 — hidden) ---
	const canvasContainer = document.getElementById("canvas-container");

	let isDragging = false;
	let currentWidget = null;
	let offsetX = 0,
		offsetY = 0;

	// Drag events - DISABLED
	/*
	canvasContainer.addEventListener("mousedown", (e) => {
		const widget = e.target.closest('.canvas-widget');
		if (widget && !e.target.closest('button') && !e.target.closest('input')) {
			isDragging = true;
			currentWidget = widget;
			offsetX = e.clientX - widget.offsetLeft;
			offsetY = e.clientY - widget.offsetTop;
		}
	});

	document.addEventListener("mousemove", (e) => {
		if (isDragging && currentWidget) {
			let newX = e.clientX - offsetX;
			let newY = e.clientY - offsetY;
			
			// Constrain to canvas
			newX = Math.max(0, Math.min(newX, canvasContainer.clientWidth - currentWidget.offsetWidth));
			newY = Math.max(0, Math.min(newY, canvasContainer.clientHeight - currentWidget.offsetHeight));

			currentWidget.style.left = newX + "px";
			currentWidget.style.top = newY + "px";
		}
	});

	document.addEventListener("mouseup", async () => {
		if (isDragging && currentWidget) {
			const sigId = currentWidget.dataset.id;
			const x = parseInt(currentWidget.style.left, 10) || 0;
			const y = parseInt(currentWidget.style.top, 10) || 0;
			
			// Save layout
			await window.api.saveLayoutPosition({ signal_id: parseInt(sigId, 10), pos_x: x, pos_y: y });
		}
		isDragging = false;
		currentWidget = null;
	});
	*/

	window.renderManualDashboard = async () => {
		const signals = await window.api.getMappedSignals();
		const layout = await window.api.getLayout();

		canvasContainer.innerHTML = "";

		let manual_dashboard_max_elements_horz =
			Math.floor(canvasContainer.clientWidth / 90) || 10;
		if (manual_dashboard_max_elements_horz < 1)
			manual_dashboard_max_elements_horz = 1;

		for (let i = 0; i < signals.length; i++) {
			const signal = signals[i];

			/*
			 * The old condition rejected (0,0) as "uninitialized" because it was falsy.
			 * A saved position is valid as long as the database row exists (pos != null).
			 * Only fall back to the auto-grid when no DB row is present.
			 */
			let pos = layout.find((l) => l.signal_id === signal.id);
			if (!pos) {
				pos = {
					pos_x: 10 + (i % manual_dashboard_max_elements_horz) * 105,
					pos_y: 10 + parseInt(i / manual_dashboard_max_elements_horz) * 75,
				};
			}

			const div = document.createElement("div");
			div.className = "canvas-widget";
			div.dataset.id = signal.id;
			div.style.left = pos.pos_x + "px";
			div.style.top = pos.pos_y + "px";

			const label = document.createElement("div");
			label.className = "widget-label";
			label.textContent = signal.label;
			div.appendChild(label);

			// SVG Sprites / HTML based on type
			if (signal.type === "analog-in") {
				// Number Read
				const display = document.createElement("div");
				display.className = "number-display";
				display.id = `ui-val-${signal.id}`;
				display.textContent = "0.00";
				div.appendChild(display);
			} else if (signal.type === "analog-out") {
				// Number Write
				const input = document.createElement("input");
				input.type = "number";
				input.className = "number-display v1-analog-input";
				input.id = `ui-write-${signal.id}`;
				input.value = "0.00";

				const btn = document.createElement("button");
				btn.textContent = "SET";
				btn.type = "button";
				btn.className = "btn btn-sm btn-secondary v1-set-btn";
				btn.onclick = () =>
					window.api.modbusPreemptWrite(signal.id, parseFloat(input.value));

				div.appendChild(input);
				div.appendChild(btn);
			} else if (signal.type === "digital-in") {
				// Digital Read (LED)
				const led = document.createElement("div");
				led.className = "svg-led led-off";
				led.id = `ui-val-${signal.id}`;
				div.appendChild(led);
			} else if (signal.type === "digital-out") {
				// Digital Write (Toggle)
				const toggle = document.createElement("input");
				toggle.type = "checkbox";
				toggle.className = "v1-toggle-checkbox";
				toggle.id = `ui-write-${signal.id}`;
				toggle.onchange = async (e) => {
					const newVal = e.target.checked ? 1 : 0;
					const prevVal = newVal === 1 ? 0 : 1;
					const res = await window.api.modbusPreemptWrite(signal.id, newVal);
					if (res && !res.success) {
						// Revert checkbox to previous state on failure
						e.target.checked = prevVal === 1;
					}
				};
				div.appendChild(toggle);
			}

			canvasContainer.appendChild(div);
		}
	};
	renderManualDashboard();

	document
		.getElementById("btn-refresh-layout")
		.addEventListener("click", renderManualDashboard);

	// --- Startup Test Session Setup Modal (plans/startup-session-setup-ux.md §3, §4, §7.3) ---
	const modalSession = document.getElementById("modal-session-setup");
	const formSession = document.getElementById("form-session-setup");
	const sessionSpecGroup = document.getElementById("session-spec-group");
	const sessionSpecErr = document.getElementById("err-session-spec");
	const sessionHint = document.getElementById("session-footer-hint");
	const sessionTitle = document.getElementById("session-modal-title");
	const sessionPendingBanner = document.getElementById("session-pending-banner");
	const sessionPrefillBanner = document.getElementById("session-prefill-banner");
	const sessionPrefillText = document.getElementById("session-prefill-text");
	const btnSessionBench = document.getElementById("btn-session-bench");
	const btnSessionCancel = document.getElementById("btn-session-cancel");
	const btnSessionSubmit = document.getElementById("btn-session-submit");
	const btnSessionNewUnit = document.getElementById("btn-session-new-unit");
	const btnEditSession = document.getElementById("btn-edit-session");
	const sessionBarEl = document.getElementById("active-session-bar");
	const sessionBarChips = document.getElementById("session-bar-chips");
	const sessionBarBench = document.getElementById("session-bar-bench");
	const sessionLockNote = document.getElementById("session-lock-note");
	const sessionHwNotice = document.getElementById("session-hw-notice");

	const SESSION_TEXT_FIELDS = [
		{ key: "mpcs_serial_number", inputId: "session-mpcs-serial", errId: "err-session-mpcs-serial", label: "MPCS Serial Number", max: 80 },
		{ key: "loco_number", inputId: "session-loco-number", errId: "err-session-loco-number", label: "LOCO Number", max: 80 },
		{ key: "tested_by", inputId: "session-tested-by", errId: "err-session-tested-by", label: "Tested By", max: 80 },
		{ key: "tester_id", inputId: "session-tester-id", errId: "err-session-tester-id", label: "Tester ID", max: 40 },
	];
	const SESSION_DEFAULTS = { loco_type: "WAG-5", aux_converter: "ARNO", dbr_type: "Roof-Mounted" };
	const SESSION_REQUIRED_BANNER =
		"Session setup is required before running tests or exporting reports.";
	const LEGACY_SESSION_KEYS = [
		"manual_dashboard_label_version",
		"sequence_loco_type",
		"sequence_loco_sel3",
		"sequence_loco_sel4",
	];
	const HW_PROFILE_FIELDS = ["hardware_version", "loco_type", "aux_converter", "dbr_type"];

	// Modal modes: "startup" (Esc/backdrop ignored), "edit" (Cancel/Esc close, no bench skip),
	// "intercept" (opened by a gated action; Cancel/Esc close and drop the pending action).
	let sessionModalMode = null;
	let sessionPendingAction = null;
	let sessionEditPostRecordingId = null;
	let sessionLastFieldErrors = {};
	let sessionLegacyPrefill = null;
	let sessionHwNoticeTimer = null;

	const sessionReady = () => sessionState.configured && !!sessionState.active;

	const isSessionModalOpen = () =>
		!!modalSession && window.ModalStack.isOpen(modalSession);

	const getSessionProvenance = () => {
		const s = sessionState.active || {};
		return {
			mpcs_serial_number: s.mpcs_serial_number || "",
			loco_number: s.loco_number || "",
			tested_by: s.tested_by || "",
			tester_id: s.tester_id || "",
		};
	};

	// I-80..I-83 LOCO SEL bit mapping per TC 119 Part III §2.0 (see plans §2.1).
	const computeSessionDipBits = (profile) => {
		const loco = profile.loco_type;
		return {
			"I-80": loco === "WAG-5" || loco === "WAM-4" ? 1 : 0,
			"I-81": loco === "WAP-4" || loco === "WAM-4" ? 1 : 0,
			"I-82": profile.aux_converter === "SIV" ? 1 : 0,
			"I-83": profile.dbr_type === "Vertical" ? 1 : 0,
		};
	};

	const getCheckedSessionValue = (name) => {
		const input = formSession.querySelector(`input[name="${name}"]:checked`);
		return input ? input.value : null;
	};

	const setCheckedSessionValue = (name, value) => {
		formSession.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
			input.checked = input.value === value;
		});
		syncSessionCardStates();
	};

	const readSessionForm = () => {
		const payload = {
			hardware_version: getCheckedSessionValue("session-spec"),
			loco_type: getCheckedSessionValue("session-loco"),
			aux_converter: getCheckedSessionValue("session-aux"),
			dbr_type: getCheckedSessionValue("session-dbr"),
		};
		for (const f of SESSION_TEXT_FIELDS) {
			payload[f.key] = document.getElementById(f.inputId).value.trim();
		}
		return payload;
	};

	const updateSessionDipPreview = () => {
		const form = readSessionForm();
		const bits = computeSessionDipBits({
			loco_type: form.loco_type || SESSION_DEFAULTS.loco_type,
			aux_converter: form.aux_converter || SESSION_DEFAULTS.aux_converter,
			dbr_type: form.dbr_type || SESSION_DEFAULTS.dbr_type,
		});
		const dipIds = { "I-80": "dip-i80", "I-81": "dip-i81", "I-82": "dip-i82", "I-83": "dip-i83" };
		for (const [sig, elId] of Object.entries(dipIds)) {
			const el = document.getElementById(elId);
			if (!el) continue;
			el.textContent = `${sig}: ${bits[sig]}`;
			el.classList.toggle("is-on", bits[sig] === 1);
		}
	};

	const syncSessionCardStates = () => {
		formSession.querySelectorAll(".session-seg-card").forEach((card) => {
			const input = card.querySelector("input[type='radio']");
			card.classList.toggle("is-selected", !!(input && input.checked));
		});
		updateSessionDipPreview();
	};

	const validateSessionForm = (payload) => {
		const errors = {};
		if (payload.hardware_version !== "v2" && payload.hardware_version !== "v3") {
			errors.hardware_version = "Select MPCS V2 or V3 hardware specification.";
		}
		for (const f of SESSION_TEXT_FIELDS) {
			const value = payload[f.key];
			if (!value) {
				errors[f.key] = `${f.label} is required.`;
			} else if (value.length > f.max) {
				errors[f.key] = `${f.label} must be ${f.max} characters or fewer.`;
			}
		}
		return errors;
	};

	const clearSessionErrors = () => {
		sessionSpecErr.hidden = true;
		sessionSpecGroup.classList.remove("is-invalid");
		for (const f of SESSION_TEXT_FIELDS) {
			const input = document.getElementById(f.inputId);
			input.classList.remove("input-invalid");
			input.removeAttribute("aria-invalid");
			const errEl = document.getElementById(f.errId);
			errEl.hidden = true;
			errEl.textContent = "";
		}
	};

	const applySessionErrors = (errors) => {
		clearSessionErrors();
		if (errors.hardware_version) {
			sessionSpecErr.textContent = errors.hardware_version;
			sessionSpecErr.hidden = false;
			sessionSpecGroup.classList.add("is-invalid");
		}
		for (const f of SESSION_TEXT_FIELDS) {
			if (!errors[f.key]) continue;
			const input = document.getElementById(f.inputId);
			const errEl = document.getElementById(f.errId);
			input.classList.add("input-invalid");
			input.setAttribute("aria-invalid", "true");
			errEl.textContent = errors[f.key];
			errEl.hidden = false;
		}
		sessionLastFieldErrors = errors;
	};

	const focusFirstSessionError = (errors) => {
		if (errors.hardware_version) {
			const target =
				formSession.querySelector("input[name='session-spec']:checked") ||
				formSession.querySelector("input[name='session-spec']");
			if (target) target.focus();
			return;
		}
		const field = SESSION_TEXT_FIELDS.find((f) => errors[f.key]);
		if (field) document.getElementById(field.inputId).focus();
	};

	// Errors clear dynamically as the operator corrects fields (only after a failed submit).
	const revalidateSessionForm = () => {
		if (Object.keys(sessionLastFieldErrors).length === 0) return;
		const errors = validateSessionForm(readSessionForm());
		applySessionErrors(errors);
		sessionHint.textContent = Object.keys(errors).length
			? "Please complete the highlighted fields"
			: "";
	};

	const populateSessionForm = (source, legacy) => {
		const base = source || {};
		const prefs = legacy || {};
		setCheckedSessionValue(
			"session-spec",
			base.hardware_version || prefs.hardware_version || null,
		);
		setCheckedSessionValue(
			"session-loco",
			base.loco_type || prefs.loco_type || SESSION_DEFAULTS.loco_type,
		);
		setCheckedSessionValue(
			"session-aux",
			base.aux_converter || prefs.aux_converter || SESSION_DEFAULTS.aux_converter,
		);
		setCheckedSessionValue(
			"session-dbr",
			base.dbr_type || prefs.dbr_type || SESSION_DEFAULTS.dbr_type,
		);
		for (const f of SESSION_TEXT_FIELDS) {
			document.getElementById(f.inputId).value = base[f.key] || "";
		}
	};

	const focusInitialSessionField = () => {
		if (!getCheckedSessionValue("session-spec")) {
			const firstSpec = formSession.querySelector("input[name='session-spec']");
			if (firstSpec) firstSpec.focus();
			return;
		}
		const empty = SESSION_TEXT_FIELDS.find(
			(f) => !document.getElementById(f.inputId).value,
		);
		document.getElementById((empty || SESSION_TEXT_FIELDS[0]).inputId).focus();
	};

	function openSessionModal({ mode, pendingAction = null, banner = "", postRecordingId = null }) {
		sessionModalMode = mode;
		sessionPendingAction = pendingAction;
		sessionEditPostRecordingId = postRecordingId;
		clearSessionErrors();
		sessionLastFieldErrors = {};
		sessionHint.textContent = "";

		const useActive = sessionReady();
		const source = useActive ? sessionState.active : sessionState.lastSaved || null;
		populateSessionForm(source, useActive ? null : sessionLegacyPrefill);

		const isEditing = mode === "edit";
		const hasData = !!(source && source.mpcs_serial_number);
		sessionPrefillBanner.hidden = !hasData;
		if (hasData) {
			const when =
				!useActive && source.updated_at ? ` (${source.updated_at})` : "";
			sessionPrefillText.textContent = useActive
				? "Editing active session"
				: `Prefilled from last session${when}`;
		}

		sessionPendingBanner.textContent = banner || "";
		sessionPendingBanner.hidden = !banner;
		sessionTitle.textContent = isEditing
			? "Edit Test Session"
			: "MPCS Test Session Setup";
		btnSessionSubmit.innerHTML = `${window.UiIcons.iconHtml(isEditing ? "save" : "play", { size: 14 })}<span>${isEditing ? "Save Session Changes" : "Start Testing Session"}</span>`;
		btnSessionBench.hidden = isEditing || useActive;
		btnSessionCancel.hidden = mode === "startup";

		syncSessionCardStates();
		window.ModalStack.open(modalSession, {
			dismissible: mode !== "startup",
			onEscape: () => {
				// Startup gate ignores Escape to prevent accidental unconfigured entry.
				return sessionModalMode === "startup";
			},
			onClose: resetSessionModalState,
		});
		focusInitialSessionField();
	}

	// Runs for every close path (ModalStack Escape, backdrop, close/submit buttons).
	function resetSessionModalState() {
		const wasEdit = sessionModalMode === "edit";
		sessionModalMode = null;
		sessionPendingAction = null;
		sessionEditPostRecordingId = null;
		sessionLastFieldErrors = {};
		if (wasEdit && btnEditSession && !btnEditSession.disabled) {
			btnEditSession.focus();
		}
	}

	function closeSessionModal() {
		window.ModalStack.close(modalSession);
	}

	function handleSessionEscape() {
		// Initial unconfigured startup gate ignores Esc to prevent accidental unconfigured entry.
		if (!isSessionModalOpen() || sessionModalMode === "startup") return;
		closeSessionModal();
	}

	// Gate for Run Sequence / Start Recording / Save Snapshot. Runs the action immediately when
	// configured; otherwise opens the setup modal and resumes the action after a successful save.
	function requireSessionThen(pendingAction) {
		if (sessionReady()) {
			pendingAction();
			return true;
		}
		openSessionModal({
			mode: "intercept",
			pendingAction,
			banner: SESSION_REQUIRED_BANNER,
		});
		return false;
	}

	const withSessionProvenance = (triggerEl, callback) => {
		if (!requireSessionThen(() => triggerEl.click())) return;
		callback(getSessionProvenance());
	};

	function renderSessionBar() {
		if (!sessionBarEl) return;
		const s = sessionReady() ? sessionState.active : null;
		sessionBarEl.classList.add("is-visible");
		sessionBarEl.classList.toggle("is-bench", !s);
		sessionBarChips.hidden = !s;
		sessionBarBench.hidden = !!s;
		if (btnEditSession) {
			btnEditSession.innerHTML = `${window.UiIcons.iconHtml(s ? "edit" : "settings", { size: 14 })}<span>${s ? "Edit Session" : "Configure Session"}</span>`;
			btnEditSession.classList.toggle("is-bench-cta", !s);
		}
		if (!s) return;

		const mk = (text, cls) => {
			const el = document.createElement("span");
			el.className = `session-chip ${cls || ""}`.trim();
			el.textContent = text;
			el.title = text;
			return el;
		};
		const isV2 = s.hardware_version === "v2";
		sessionBarChips.replaceChildren(
			mk(isV2 ? "MPCS V2" : "MPCS V3", isV2 ? "session-chip--spec-v2" : "session-chip--spec-v3"),
			mk(s.loco_type),
			mk(`Aux: ${s.aux_converter}`),
			mk(`DBR: ${s.dbr_type}`),
			mk(`Unit: ${s.mpcs_serial_number}`, "session-chip--muted"),
			mk(`Loco: ${s.loco_number}`, "session-chip--muted"),
			mk(`Tester: ${s.tested_by} (${s.tester_id})`, "session-chip--muted"),
		);
	}

	// Edit lock: disabled while a sequence is running/paused or manual telemetry is recording.
	function updateSessionLockState() {
		if (!btnEditSession) return;
		const seqBusy = isSeqRunning || isSeqPaused;
		const busy = seqBusy || isManualRecordingActive;
		const reason = seqBusy
			? "Cannot edit session while a sequence is running or paused."
			: "Cannot edit session while manual telemetry recording is active.";
		btnEditSession.disabled = busy;
		btnEditSession.setAttribute("aria-disabled", String(busy));
		btnEditSession.title = busy
			? reason
			: sessionReady()
				? "Edit the active test session"
				: "Configure a test session";
		if (sessionLockNote) sessionLockNote.hidden = !busy;
	}

	function updateResetDefaultTooltip() {
		const btn = document.getElementById("btn-reset-desired");
		if (!btn) return;
		const s = sessionReady() ? sessionState.active : null;
		btn.title = s
			? `Reset manual outputs to the ${s.hardware_version.toUpperCase()} / ${s.loco_type} / ${s.aux_converter} / ${s.dbr_type} default state (I-80..I-83 from active session)`
			: "Bench mode: resets to the V3 WAG-5 default state. Configure a session for the exact profile.";
	}

	function applySessionUi() {
		const spec = sessionReady() ? sessionState.active.hardware_version : null;
		applySignalLabelVersion(spec || "v3");
		renderSessionBar();
		updateSessionLockState();
		updateResetDefaultTooltip();
	}

	function showSessionHwNotice(message) {
		if (!sessionHwNotice) return;
		if (!sessionHwNotice.querySelector(".session-hw-notice-text")) {
			sessionHwNotice.innerHTML = "";
			const text = document.createElement("span");
			text.className = "session-hw-notice-text";
			const dismiss = document.createElement("button");
			dismiss.type = "button";
			dismiss.className = "btn btn-icon btn-ghost session-hw-notice-dismiss";
			dismiss.setAttribute("aria-label", "Dismiss notice");
			dismiss.title = "Dismiss notice";
			dismiss.innerHTML = window.UiIcons
				? window.UiIcons.iconHtml("x", { size: 12 })
				: "";
			dismiss.addEventListener("click", () => {
				clearTimeout(sessionHwNoticeTimer);
				sessionHwNotice.hidden = true;
			});
			sessionHwNotice.append(text, dismiss);
		}
		sessionHwNotice.querySelector(".session-hw-notice-text").textContent = message;
		sessionHwNotice.hidden = false;
		clearTimeout(sessionHwNoticeTimer);
		sessionHwNoticeTimer = setTimeout(() => {
			sessionHwNotice.hidden = true;
		}, 15000);
	}

	// Non-blocking notice: never auto-flips live Modbus coils (plans §4.4).
	function notifyHardwareProfileChange(prev, next) {
		if (!prev || !next) return;
		if (!HW_PROFILE_FIELDS.some((k) => prev[k] !== next[k])) return;
		const connected =
			!!statusText && String(statusText.textContent).startsWith("Connected");
		if (!connected) return;
		const bits = computeSessionDipBits(next);
		const spec = next.hardware_version === "v2" ? "MPCS V2" : "MPCS V3";
		showSessionHwNotice(
			`Hardware profile updated to ${next.loco_type} / ${next.aux_converter} / ${next.dbr_type} (${spec}; I-80=${bits["I-80"]}, I-81=${bits["I-81"]}, I-82=${bits["I-82"]}, I-83=${bits["I-83"]}). Live outputs were NOT auto-flipped: click Reset to Default on the Manual Dashboard or run a sequence to apply the new I-80..I-83 bits.`,
		);
	}

	function readLegacySessionPrefs() {
		const prefs = {};
		try {
			const hw = localStorage.getItem("manual_dashboard_label_version");
			if (hw === "v2" || hw === "v3") prefs.hardware_version = hw;
			const loco = localStorage.getItem("sequence_loco_type");
			if (["WAG-5", "WAG-7", "WAP-4", "WAM-4"].includes(loco)) prefs.loco_type = loco;
			const aux = localStorage.getItem("sequence_loco_sel3");
			if (aux === "ARNO" || aux === "SIV") prefs.aux_converter = aux;
			const dbr = localStorage.getItem("sequence_loco_sel4");
			if (dbr === "Roof-Mounted" || dbr === "Vertical") prefs.dbr_type = dbr;
		} catch (e) {
			console.warn("Failed to read legacy session preferences:", e);
		}
		return prefs;
	}

	function clearLegacySessionPrefs() {
		try {
			for (const key of LEGACY_SESSION_KEYS) localStorage.removeItem(key);
		} catch (e) {
			console.warn("Failed to clear legacy session preferences:", e);
		}
	}

	async function applyPostRecordingEdit(recordingId, session) {
		const metadata = {
			mpcs_serial_number: session.mpcs_serial_number,
			loco_number: session.loco_number,
			tested_by: session.tested_by,
			tester_id: session.tester_id,
		};
		try {
			// IPC contract (plans §6.2): single { sessionId, metadata } payload.
			const res = await window.api.updateRecordingMetadata({
				sessionId: recordingId,
				metadata,
			});
			if (!res || !res.success) {
				window.showStatus(
					`Recording metadata update failed: ${(res && res.error) || "Unknown error"}`,
					{ type: "error" },
				);
				return;
			}
		} catch (err) {
			window.showStatus(`Recording metadata update failed: ${err.message}`, { type: "error" });
			return;
		}
		if (currentExportSession && currentExportSession.id === recordingId) {
			Object.assign(currentExportSession, metadata);
			renderPostRecordingProvenance(currentExportSession);
		}
		window.showStatus("Recording provenance updated for export.", { type: "success" });
	}

	async function commitSavedSession({ session, prevActive, pendingAction, postRecordingId }) {
		sessionState.configured = true;
		sessionState.benchOnly = false;
		sessionState.active = session;
		sessionState.lastSaved = session;
		sessionLegacyPrefill = null;
		clearLegacySessionPrefs();
		closeSessionModal();
		applySessionUi();
		notifyHardwareProfileChange(prevActive, session);
		if (postRecordingId) {
			await applyPostRecordingEdit(postRecordingId, session);
		}
		if (typeof pendingAction === "function") {
			pendingAction();
		}
	}

	async function initSessionGate() {
		let state = null;
		try {
			state = await window.api.getSessionConfig();
		} catch (err) {
			console.error("Failed to load session config:", err);
		}
		if (state) {
			sessionState.configured = !!state.configured;
			sessionState.benchOnly = !!state.benchOnly;
			sessionState.active = state.active || null;
			sessionState.lastSaved = state.lastSaved || null;
			sessionState.isLocked = !!state.isLocked;
			sessionState.lockReason = state.lockReason || null;
		}
		// One-time legacy localStorage prefill: only when the persisted MPCS spec is empty.
		const persistedSpec = sessionState.lastSaved
			? sessionState.lastSaved.hardware_version
			: null;
		sessionLegacyPrefill = persistedSpec ? null : readLegacySessionPrefs();

		applySessionUi();
		if (sessionReady()) {
			window.ModalStack.close(modalSession);
		} else {
			openSessionModal({ mode: "startup" });
		}
	}

	// --- Session modal bindings ---
	modalSession.addEventListener("click", (e) => {
		if (e.target === modalSession && sessionModalMode !== "startup") {
			closeSessionModal();
		}
	});

	modalSession.addEventListener("keydown", (e) => {
		if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type === "radio") {
			e.preventDefault();
			formSession.requestSubmit();
			return;
		}
		if (e.key === "Tab") {
			// Focus trap: keep Tab / Shift+Tab inside the open session modal.
			const items = Array.from(modalSession.querySelectorAll("input, button")).filter(
				(el) => !el.disabled && !el.closest("[hidden]"),
			);
			if (items.length === 0) return;
			const first = items[0];
			const last = items[items.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	});

	formSession.addEventListener("input", revalidateSessionForm);
	formSession.addEventListener("change", () => {
		syncSessionCardStates();
		revalidateSessionForm();
	});

	formSession.addEventListener("submit", async (e) => {
		e.preventDefault();
		const pendingAction = sessionPendingAction;
		const postRecordingId = sessionEditPostRecordingId;
		const prevActive = sessionReady() ? sessionState.active : null;

		const payload = readSessionForm();
		const errors = validateSessionForm(payload);
		if (Object.keys(errors).length > 0) {
			applySessionErrors(errors);
			sessionHint.textContent = "Please complete the highlighted fields";
			focusFirstSessionError(errors);
			return;
		}
		applySessionErrors({});
		sessionHint.textContent = "";

		btnSessionSubmit.disabled = true;
		let res;
		try {
			res = await window.api.saveSessionConfig(payload);
		} catch (err) {
			res = { success: false, error: err.message };
		} finally {
			btnSessionSubmit.disabled = false;
		}

		if (!res || !res.success) {
			if (res && res.fieldErrors) {
				applySessionErrors(res.fieldErrors);
				focusFirstSessionError(res.fieldErrors);
			}
			sessionHint.textContent = (res && res.error) || "Failed to save session.";
			return;
		}
		await commitSavedSession({
			session: res.session,
			prevActive,
			pendingAction,
			postRecordingId,
		});
	});

	btnSessionCancel.addEventListener("click", () => closeSessionModal());

	btnSessionBench.addEventListener("click", async () => {
		const res = await window.api.enterBenchMode();
		if (!res || !res.success) {
			sessionHint.textContent = (res && res.error) || "Unable to enter bench mode.";
			return;
		}
		sessionState.configured = false;
		sessionState.benchOnly = true;
		sessionState.active = null;
		closeSessionModal();
		applySessionUi();
	});

	btnSessionNewUnit.addEventListener("click", () => {
		document.getElementById("session-mpcs-serial").value = "";
		document.getElementById("session-loco-number").value = "";
		revalidateSessionForm();
		document.getElementById("session-mpcs-serial").focus();
	});

	if (btnEditSession) {
		btnEditSession.addEventListener("click", () => {
			if (btnEditSession.disabled) return;
			if (sessionReady()) {
				openSessionModal({ mode: "edit" });
			} else {
				openSessionModal({
					mode: "intercept",
					banner: "Configure a test session to enable Reports & Sequences.",
				});
			}
		});
	}

	if (window.api && window.api.onSessionUpdated) {
		window.api.onSessionUpdated((payload) => {
			if (!payload) return;
			sessionState.configured = !!payload.configured;
			sessionState.benchOnly = !!payload.benchOnly;
			sessionState.active = payload.active || null;
			sessionState.isLocked = !!payload.isLocked;
			sessionState.lockReason = payload.lockReason || null;
			applySessionUi();
		});
	}

	// --- 1 Hz Recording Session Controls ---
	const btnStartRecord = document.getElementById("btn-start-record");
	const btnStopRecord = document.getElementById("btn-stop-record");
	const recordingBanner = document.getElementById("recording-live-banner");
	const recordingTimerEl = document.getElementById("recording-timer");
	const recordingSampleCountEl = document.getElementById(
		"recording-sample-count",
	);

	const modalPostRec = document.getElementById("modal-post-recording");
	const postRecSummaryText = document.getElementById("post-rec-summary-text");
	const postRecMpcs = document.getElementById("post-rec-mpcs");
	const postRecLoco = document.getElementById("post-rec-loco");
	const postRecTester = document.getElementById("post-rec-tester");
	const postRecSamples = document.getElementById("post-rec-samples");
	const btnExportSessionExcel = document.getElementById(
		"btn-export-session-excel",
	);
	const btnCloseExportModal = document.getElementById("btn-close-export-modal");

	let currentExportSession = null;
	const postRecSpec = document.getElementById("post-rec-spec");
	const postRecProfile = document.getElementById("post-rec-profile");

	// Post-recording provenance uses the active session profile (recordings are taken under it).
	function renderPostRecordingProvenance(session) {
		const s = sessionState.active || {};
		postRecMpcs.textContent = session.mpcs_serial_number || "N/A";
		postRecLoco.textContent = session.loco_number || "N/A";
		postRecTester.textContent = `${session.tested_by || "N/A"} (${session.tester_id || "N/A"})`;
		if (postRecSpec) {
			postRecSpec.textContent = s.hardware_version
				? s.hardware_version.toUpperCase().replace("V", "MPCS V")
				: "N/A";
		}
		if (postRecProfile) {
			postRecProfile.textContent = s.loco_type
				? `${s.loco_type} • ${s.aux_converter} • ${s.dbr_type}`
				: "N/A";
		}
	}

	if (btnStartRecord) {
		btnStartRecord.addEventListener("click", () => {
			requireSessionThen(async () => {
				const res = await window.api.startRecordingSession();
				if (res && res.success) {
					isManualRecordingActive = true;
					updateSessionLockState();
					btnStartRecord.style.display = "none";
					btnStopRecord.style.display = "inline-flex";
					recordingBanner.style.display = "inline-flex";
					recordingTimerEl.textContent = "00:00:00";
					recordingSampleCountEl.textContent = "(1 sample)";
					window.showStatus(
						"1 Hz recording session started — logging to SQLite database",
					);
				} else {
					window.showStatus(
						res && res.error
							? `Error: ${res.error}`
							: "Failed to start recording",
						{ type: "error" },
					);
				}
			});
		});
	}

	if (window.api && window.api.onRecordingTick) {
		window.api.onRecordingTick(({ sampleCount, elapsedSeconds }) => {
			if (recordingTimerEl && window.DashboardExporter) {
				recordingTimerEl.textContent =
					window.DashboardExporter.formatDuration(elapsedSeconds);
			}
			if (recordingSampleCountEl) {
				recordingSampleCountEl.textContent = `(${sampleCount} sample${sampleCount === 1 ? "" : "s"})`;
			}
		});
	}

	if (btnStopRecord) {
		btnStopRecord.addEventListener("click", async () => {
			const res = await window.api.stopRecordingSession();
			if (res && res.success && res.session) {
				btnStopRecord.style.display = "none";
				recordingBanner.style.display = "none";
				btnStartRecord.style.display = "inline-flex";
				isManualRecordingActive = false;
				updateSessionLockState();

				currentExportSession = res.session;
				const sampleCount =
					(res.session.samples && res.session.samples.length) ||
					res.session.total_samples ||
					0;
				const duration = window.DashboardExporter
					? window.DashboardExporter.formatDuration(sampleCount)
					: `${sampleCount}s`;

				postRecSummaryText.textContent = `${sampleCount} samples recorded (${duration})`;
				renderPostRecordingProvenance(res.session);
				postRecSamples.textContent = `${sampleCount} samples @ 1 Hz`;

				window.ModalStack.open(modalPostRec, { triggerEl: btnStopRecord, initialFocus: btnExportSessionExcel });
				window.showStatus(
					`Recording stopped. Total ${sampleCount} samples recorded.`,
				);
			} else {
				window.showStatus(
					res && res.error ? `Error: ${res.error}` : "Failed to stop recording",
					{ type: "error" },
				);
			}
		});
	}

	const btnPostRecEditSession = document.getElementById("btn-post-rec-edit-session");
	if (btnPostRecEditSession) {
		btnPostRecEditSession.addEventListener("click", () => {
			if (!currentExportSession || !sessionReady()) return;
			openSessionModal({
				mode: "edit",
				postRecordingId: currentExportSession.id,
			});
		});
	}

	if (btnCloseExportModal) {
		btnCloseExportModal.addEventListener("click", () => {
			window.ModalStack.close(modalPostRec);
		});
	}

	if (btnExportSessionExcel) {
		btnExportSessionExcel.addEventListener("click", async () => {
			if (!currentExportSession) return;
			const exportFn =
				(window.electronAPI && window.electronAPI.exportExcel) ||
				(window.api && window.api.saveDashboardDataAsExcel) ||
				(window.api && window.api.exportExcel);

			if (!exportFn) {
				window.showStatus("Excel export API is unavailable", { type: "error" });
				return;
			}

			const res = await exportFn({
				metadata: currentExportSession,
				sessionInfo: currentExportSession,
				samples: currentExportSession.samples,
			});

			if (res && res.success) {
				window.showStatus(`Excel report saved successfully to ${res.fileName}`, { type: "success" });
			} else if (res && res.canceled) {
				window.showStatus("Save cancelled");
			} else {
				window.showStatus(
					res && res.error
						? `Error: ${res.error}`
						: "Failed to save Excel workbook",
					{ type: "error" },
				);
			}
		});
	}

	// --- Instantaneous Snapshot Export Controls ---
	const btnSaveExcel = document.getElementById("btn-save-excel");
	if (btnSaveExcel) {
		btnSaveExcel.addEventListener("click", () => {
			requireSessionThen(async () => {
				const metadata = getSessionProvenance();
				const devices = await window.api.getDevices();
				const snapshot = window.DashboardExporter.extractManualDashboardData(
					document,
					devices,
					metadata,
				);

				const exportFn =
					(window.electronAPI && window.electronAPI.exportExcel) ||
					(window.api && window.api.saveDashboardDataAsExcel) ||
					(window.api && window.api.exportExcel);

				if (!exportFn) {
					window.showStatus("Excel export API is unavailable", { type: "error" });
					return;
				}

				const res = await exportFn({
					metadata,
					snapshot,
				});

				if (res && res.success) {
					window.showStatus(`Snapshot Excel workbook saved to ${res.fileName}`, { type: "success" });
				} else if (res && res.canceled) {
					window.showStatus("Save cancelled");
				} else {
					window.showStatus(
						res && res.error
							? `Error: ${res.error}`
							: "Failed to save Excel workbook",
						{ type: "error" },
					);
				}
			});
		});
	}

	const btnResetDesired = document.getElementById("btn-reset-desired");
	if (btnResetDesired) {
		btnResetDesired.addEventListener("click", async () => {
			const activeVersion = getActiveManualHardwareVersion();
			const s = sessionReady() ? sessionState.active : null;
			const profileText = s
				? `${s.hardware_version.toUpperCase()} • ${s.loco_type} • ${s.aux_converter} • ${s.dbr_type}`
				: "V3 • WAG-5 • ARNO • Roof-Mounted (bench default — no session configured)";
			const confirmed = await window.UiPrimitives.confirm({
				title: "Reset Manual Outputs to Default",
				message: `Reset Manual Dashboard to the active profile default state?\n\n${profileText}`,
				confirmText: "Reset Outputs",
				variant: "warning",
			});
			if (confirmed) {
				const res = await window.api.resetManualDefaults({
					hardwareVersion: activeVersion,
					locoType: s ? s.loco_type : undefined,
					auxConverter: s ? s.aux_converter : undefined,
					dbrType: s ? s.dbr_type : undefined,
				});
				if (!res || !res.success) {
					window.showStatus(
						`Reset to Default failed: ${res?.error || "Unknown error"}`,
						{ type: "error" },
					);
					return;
				}
				const highSet = new Set(res.highGuiIds || []);

				// Update the UI elements immediately to match defaults and set feedback dots to PENDING.
				for (const sw of document.querySelectorAll(".v2-do-switch")) {
					const targetVal = highSet.has(sw.id) ? 1 : 0;
					setSwitchElementValue(sw, targetVal);
					const feedbackDot = document.getElementById(getFeedbackDotId(sw.id));
					if (feedbackDot && feedbackDot !== sw) {
						feedbackDot.className = "v2-feedback-dot pending";
						feedbackDot.title = "State: PENDING";
					}
					// Auxiliary control coils (e.g. en_amp-1, Coil 32) are outside the static
					// 0..23 coil polling block, so push their reset directly when connected.
					if (sw.id.startsWith("en_amp-")) {
						const dev = parseInt(sw.dataset.dev, 10);
						const addr = parseInt(sw.dataset.addr, 10);
						const targetDev = await getDeviceTarget(dev);
						if (targetDev && !Number.isNaN(addr)) {
							const writeRes = await window.api.directWrite({
								ip: targetDev.ip,
								port: targetDev.port,
								fc: "writeCoil",
								address: addr,
								value: !!targetVal,
								unitId: dev,
							});
							if (
								writeRes &&
								writeRes.success &&
								feedbackDot &&
								feedbackDot !== sw
							) {
								feedbackDot.className = "v2-feedback-dot";
								feedbackDot.title = "State: SYNCED";
							}
						}
					}
				}
				syncAllMacroSwitchStates();
				document.querySelectorAll(".v2-ao-slider").forEach((slider) => {
					slider.dataset.lastVal = 0;
					if (typeof slider.setValue === "function") slider.setValue(0, false);
					else slider.value = 0;
					slider.dispatchEvent(new Event("input"));
					const feedbackDot = document.getElementById(
						getFeedbackDotId(slider.id),
					);
					if (feedbackDot && feedbackDot !== slider) {
						feedbackDot.className = "v2-feedback-dot pending";
						feedbackDot.title = "State: PENDING";
					}
				});

				window.showStatus(
					`Reset to ${activeVersion.toUpperCase()} default (${(res.highSignals || []).join(", ")} = HIGH, rest = 0). Hardware will sync on the next polling tick.`,
				);
			}
		});
	}

	// --- Manual Dashboard V2 / V3 Signal Label Version Toggle ---
	function applySignalLabelVersion(version) {
		const activeVersion = String(version).toLowerCase() === "v2" ? "v2" : "v3";

		const resolver =
			window.resolveSignalLabel ||
			(typeof resolveSignalLabel === "function" ? resolveSignalLabel : null);
		if (resolver) {
			const labels = document.querySelectorAll(".v2-widget-label");
			labels.forEach((el) => {
				let sigId = el.getAttribute("data-signal");
				if (!sigId) {
					const match = el.textContent.match(/\(([IO]-\d+)\)/);
					if (match) {
						sigId = match[1];
						el.setAttribute("data-signal", sigId);
					}
				}
				if (sigId) {
					el.innerHTML = resolver(sigId, activeVersion);
				}
			});
		}
	}

	window.applySignalLabelVersion = applySignalLabelVersion;

	// --- Action Sequence Dashboard Controller ---
	const seqSelect = document.getElementById("seq-select");
	const btnImportCustomSeq = document.getElementById("btn-import-custom-seq");
	const btnStartSeq = document.getElementById("btn-start-seq");
	const btnPauseResumeSeq = document.getElementById("btn-pause-resume-seq");
	const btnStopSeq = document.getElementById("btn-stop-seq");
	const chkDebugFreeze = document.getElementById("chk-debug-freeze");
	const seqVerdictBadge = document.getElementById("seq-verdict-badge");
	const seqStatusText = document.getElementById("seq-status-text");
	const seqPauseBanner = document.getElementById("seq-pause-banner");
	const seqPauseMessage = document.getElementById("seq-pause-message");
	const seqProgressBar = document.getElementById("seq-progress-bar");
	const seqStepCountLbl = document.getElementById("seq-step-count-lbl");
	const seqWatchdogInd = document.getElementById("seq-watchdog-indicator");
	const seqWatchdogText = document.getElementById("seq-watchdog-text");
	const seqDescLbl = document.getElementById("seq-desc-lbl");
	const seqElapsedTime = document.getElementById("seq-elapsed-time");
	const seqStepsTbody = document.getElementById("seq-steps-tbody");
	const seqLogBox = document.getElementById("seq-log-box");
	const btnClearSeqLog = document.getElementById("btn-clear-seq-log");
	const btnExportSeqExcel = document.getElementById("btn-export-seq-excel");
	const seqHistoryTbody = document.getElementById("seq-history-tbody");
	const btnRefreshHistory = document.getElementById("btn-refresh-history");
	const seqActiveBadge = document.getElementById("seq-active-badge");

	let activeSeqTimer = null;
	let seqStartTime = null;
	let lastFinishedRunId = null;
	let isSeqRunning = false;
	let isSeqPaused = false;

	const setPauseButtonState = (mode) => {
		if (!btnPauseResumeSeq) return;
		if (mode === "paused") {
			btnPauseResumeSeq.disabled = false;
			btnPauseResumeSeq.classList.add("is-paused");
			btnPauseResumeSeq.innerHTML = `${window.UiIcons.iconHtml("play", { size: 14 })}<span>Resume</span>`;
			btnPauseResumeSeq.title = "Resume paused sequence execution";
		} else if (mode === "running") {
			btnPauseResumeSeq.disabled = false;
			btnPauseResumeSeq.classList.remove("is-paused");
			btnPauseResumeSeq.innerHTML = `${window.UiIcons.iconHtml("pause", { size: 14 })}<span>Pause</span>`;
			btnPauseResumeSeq.title = "Pause sequence execution";
		} else {
			btnPauseResumeSeq.disabled = true;
			btnPauseResumeSeq.classList.remove("is-paused");
			btnPauseResumeSeq.innerHTML = `${window.UiIcons.iconHtml("pause", { size: 14 })}<span>Pause</span>`;
			btnPauseResumeSeq.title = "Pause or resume sequence execution";
		}
	};

	const showPauseBanner = (message) => {
		if (seqPauseMessage) {
			seqPauseMessage.textContent = message || "Paused for inspection";
		}
		if (seqPauseBanner) {
			seqPauseBanner.style.display = "flex";
		}
	};

	const hidePauseBanner = () => {
		if (seqPauseMessage) {
			seqPauseMessage.textContent = "";
		}
		if (seqPauseBanner) {
			seqPauseBanner.style.display = "none";
		}
	};

	const formatSeqMs = (ms) => {
		const totalSec = Math.floor(ms / 1000);
		const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
		const secs = String(totalSec % 60).padStart(2, "0");
		const tenths = Math.floor((ms % 1000) / 100);
		return `${mins}:${secs}.${tenths}`;
	};

	const appendSeqLog = (msg) => {
		if (!seqLogBox) return;
		const line = document.createElement("div");
		line.textContent = msg;
		seqLogBox.appendChild(line);
		seqLogBox.scrollTop = seqLogBox.scrollHeight;
	};

	const loadSequencesDropdown = async (preferredSeqId = null) => {
		if (!seqSelect || !window.api || !window.api.listSequences) return;
		try {
			const previousId = preferredSeqId || seqSelect.value || null;
			const list = await window.api.listSequences();
			seqSelect.innerHTML = "";

			const masterGroup = document.createElement("optgroup");
			masterGroup.label = "Master Commissioning Suite";

			const opGroup = document.createElement("optgroup");
			opGroup.label = "Subsystem Operational Tests (Positive)";

			const faultGroup = document.createElement("optgroup");
			faultGroup.label = "Fault Injection & Protection (Negative)";

			const customGroup = document.createElement("optgroup");
			customGroup.label = "Custom Sequences";

			list.forEach((item) => {
				const opt = document.createElement("option");
				opt.value = item.id;
				opt.textContent = item.isCustom
					? `${item.id}: ${item.name} [Custom]`
					: `${item.id}: ${item.name}`;
				opt.dataset.desc = item.description || "";
				opt.dataset.steps = item.stepCount;

				if (item.isCustom) {
					opt.dataset.custom = "true";
					if (item.customFilePath) {
						opt.dataset.filePath = item.customFilePath;
					}
					customGroup.appendChild(opt);
				} else if (item.id === "TS-00") {
					masterGroup.appendChild(opt);
				} else if (item.type === "negative") {
					faultGroup.appendChild(opt);
				} else {
					opGroup.appendChild(opt);
				}
			});

			if (masterGroup.children.length > 0) seqSelect.appendChild(masterGroup);
			if (opGroup.children.length > 0) seqSelect.appendChild(opGroup);
			if (faultGroup.children.length > 0) seqSelect.appendChild(faultGroup);
			if (customGroup.children.length > 0) seqSelect.appendChild(customGroup);

			if (
				previousId &&
				Array.from(seqSelect.options).some((opt) => opt.value === previousId)
			) {
				seqSelect.value = previousId;
			}

			onSequenceSelectionChanged();
		} catch (err) {
			console.error("Failed to load sequence list:", err);
		}
	};

	const setSeqVerdictBadge = (text, variant) => {
		if (!seqVerdictBadge) return;
		seqVerdictBadge.textContent = text;
		seqVerdictBadge.className = `seq-verdict-badge verdict-${variant}`;
	};

	const onSequenceSelectionChanged = async () => {
		if (!seqSelect || !window.api || !window.api.getSequence) return;
		const id = seqSelect.value;
		if (!id) return;

		try {
			const seq = await window.api.getSequence(id);
			if (!seq) return;

			if (seqDescLbl) {
				seqDescLbl.textContent = seq.description || seq.name;
			}
			if (seqStepCountLbl) {
				seqStepCountLbl.textContent = `Steps: 0 / ${seq.steps ? seq.steps.length : 1}`;
			}

			// Render steps table in ready state
			if (seqStepsTbody) {
				seqStepsTbody.innerHTML = "";
				const steps = seq.steps || [{ name: seq.name }];
				steps.forEach((st, idx) => {
					const tr = document.createElement("tr");
					tr.id = `seq-step-row-${idx}`;
					tr.innerHTML = `
						<td class="seq-cell-num tabular-nums">${idx + 1}</td>
						<td class="seq-cell-name">${st.name}</td>
						<td class="seq-cell-center seq-cell-mono" id="seq-step-time-${idx}">-</td>
						<td class="seq-cell-center" id="seq-step-badge-${idx}">
							<span class="seq-badge seq-badge--ready">READY</span>
						</td>
					`;
					seqStepsTbody.appendChild(tr);
				});
			}

			// Reset verdict badge
			setSeqVerdictBadge("STANDBY", "standby");
			if (seqStatusText) {
				seqStatusText.textContent = `Ready to execute "${seq.name}". Click Run Sequence.`;
			}
			if (seqProgressBar) seqProgressBar.style.width = "0%";
			if (btnExportSeqExcel) btnExportSeqExcel.style.display = "none";
		} catch (err) {
			console.error("Failed to load sequence details:", err);
		}
	};

	const loadSequenceHistory = async () => {
		if (!seqHistoryTbody || !window.api || !window.api.getSequenceHistory)
			return;
		try {
			const runs = await window.api.getSequenceHistory(20);
			seqHistoryTbody.innerHTML = "";
			if (!runs || runs.length === 0) {
				seqHistoryTbody.innerHTML =
					'<tr><td colspan="7" class="seq-empty-cell">No test history recorded yet</td></tr>';
				return;
			}

			runs.forEach((r) => {
				const tr = document.createElement("tr");
				const statusKey =
					r.status === "PASS"
						? "pass"
						: r.status === "FAIL"
							? "fail"
							: "aborted";
				const dateStr = r.started_at
					? r.started_at.replace("T", " ").substring(0, 19)
					: "-";
				const durStr = r.duration_ms
					? `${(r.duration_ms / 1000).toFixed(1)}s`
					: "-";

				tr.innerHTML = `
					<td class="seq-cell-num tabular-nums">#${r.id}</td>
					<td class="seq-cell-name">${r.sequence_name} (${r.sequence_id})</td>
					<td class="seq-cell-type">${r.test_type}</td>
					<td class="seq-cell-center">
						<span class="seq-badge seq-badge--${statusKey}">${r.status}</span>
					</td>
					<td class="seq-cell-mono">${dateStr}</td>
					<td class="seq-cell-center seq-cell-mono">${durStr}</td>
					<td class="seq-cell-center seq-cell-muted tabular-nums">${r.passed_steps || 0}/${r.total_steps || 0}</td>
				`;
				seqHistoryTbody.appendChild(tr);
			});
		} catch (err) {
			console.error("Failed to load sequence history:", err);
		}
	};

	if (seqSelect) {
		seqSelect.addEventListener("change", onSequenceSelectionChanged);
	}

	// Sequence hardware profile is session-driven (plans §5.1); no per-toolbar selects remain.
	const getSelectedLocoSelection = () => {
		const s = sessionReady() ? sessionState.active : null;
		return {
			locoType: s ? s.loco_type : SESSION_DEFAULTS.loco_type,
			auxConverter: s ? s.aux_converter : SESSION_DEFAULTS.aux_converter,
			dbrType: s ? s.dbr_type : SESSION_DEFAULTS.dbr_type,
		};
	};

	const getSelectedHardwareVersion = () =>
		sessionReady() ? sessionState.active.hardware_version : null;

	if (btnImportCustomSeq) {
		btnImportCustomSeq.addEventListener("click", async () => {
			if (!window.api || !window.api.loadCustomSequence) return;
			btnImportCustomSeq.disabled = true;
			try {
				const res = await window.api.loadCustomSequence();
				if (res && res.canceled) {
					return;
				}
				if (res && res.success && res.sequence) {
					await loadSequencesDropdown(res.sequence.id);
					appendSeqLog(
						`[CUSTOM] Imported "${res.sequence.id}: ${res.sequence.name}" (${res.sequence.customFilePath})`,
					);
					if (typeof window.showStatus === "function") {
						window.showStatus(
							`Custom sequence loaded: ${res.sequence.id} — ${res.sequence.name}`,
						);
					}
				} else {
					const errMsg =
						(res && res.error) || "Failed to load custom sequence file.";
					appendSeqLog(`[ERROR] Custom sequence import failed: ${errMsg}`);
					if (seqStatusText) {
						seqStatusText.textContent = `Custom sequence import failed: ${errMsg}`;
					}
					if (typeof window.showStatus === "function") {
						window.showStatus(`Import failed: ${errMsg}`, { type: "error" });
					}
				}
			} catch (err) {
				appendSeqLog(`[ERROR] Custom sequence import error: ${err.message}`);
				if (typeof window.showStatus === "function") {
					window.showStatus(`Import error: ${err.message}`, { type: "error" });
				}
			} finally {
				btnImportCustomSeq.disabled = false;
			}
		});
	}

	if (btnStartSeq) {
		btnStartSeq.addEventListener("click", () => {
			if (!seqSelect || !seqSelect.value) {
				window.showStatus("Please select a test recipe to run.", { type: "error" });
				return;
			}
			// Gate: session setup is required before running sequences (plans §3.5).
			requireSessionThen(() => runSelectedSequence());
		});
	}

	async function runSelectedSequence() {
		{
			const seqId = seqSelect ? seqSelect.value : null;
			if (!seqId) {
				return;
			}
			const hardwareVersion = getSelectedHardwareVersion();
			if (!hardwareVersion) {
				window.showStatus(
					"MPCS session is not configured. Start a test session first.",
					{ type: "warning" },
				);
				return;
			}
			const locoSelection = getSelectedLocoSelection();
			const { locoType, auxConverter, dbrType } = locoSelection;
			const debugFreeze = chkDebugFreeze ? chkDebugFreeze.checked : false;

			isSeqRunning = true;
			isSeqPaused = false;
			setPauseButtonState("running");
			updateSessionLockState();
			hidePauseBanner();

			btnStartSeq.style.display = "none";
			if (btnImportCustomSeq) btnImportCustomSeq.disabled = true;
			if (btnStopSeq) {
				btnStopSeq.style.display = "inline-flex";
				btnStopSeq.disabled = false;
			}
			if (seqActiveBadge) seqActiveBadge.style.display = "inline-flex";
			if (btnExportSeqExcel) btnExportSeqExcel.style.display = "none";

			seqStartTime = Date.now();
			if (activeSeqTimer) clearInterval(activeSeqTimer);
			activeSeqTimer = setInterval(() => {
				if (seqElapsedTime && seqStartTime) {
					seqElapsedTime.textContent = formatSeqMs(Date.now() - seqStartTime);
				}
			}, 100);

			appendSeqLog(
				`=== STARTING SEQUENCE: ${seqId} [MPCS ${hardwareVersion.toUpperCase()}] [LOCO: ${locoType}] [AUX: ${auxConverter}] [DBR: ${dbrType}] ===`,
			);
			try {
				const res = await window.api.startSequence(seqId, {
					debugFreezeOnFailure: debugFreeze,
					hardwareVersion,
					locoType,
					auxConverter,
					dbrType,
					locoSelection,
				});
				if (res && res.success === false) {
					appendSeqLog(`[ERROR] ${res.error || "Failed to start sequence"}`);
					if (activeSeqTimer) clearInterval(activeSeqTimer);
					isSeqRunning = false;
					isSeqPaused = false;
					setPauseButtonState("idle");
					updateSessionLockState();
					hidePauseBanner();
					btnStartSeq.style.display = "inline-flex";
					if (btnImportCustomSeq) btnImportCustomSeq.disabled = false;
					if (btnStopSeq) btnStopSeq.style.display = "none";
					if (seqActiveBadge) seqActiveBadge.style.display = "none";
				}
			} catch (err) {
				appendSeqLog(`[ERROR] ${err.message}`);
				if (activeSeqTimer) clearInterval(activeSeqTimer);
				isSeqRunning = false;
				isSeqPaused = false;
				setPauseButtonState("idle");
				hidePauseBanner();
				btnStartSeq.style.display = "inline-flex";
				if (btnImportCustomSeq) btnImportCustomSeq.disabled = false;
				if (btnStopSeq) btnStopSeq.style.display = "none";
				if (seqActiveBadge) seqActiveBadge.style.display = "none";
			}
		}
	}

	if (btnPauseResumeSeq) {
		btnPauseResumeSeq.addEventListener("click", async () => {
			if (!isSeqRunning || !window.api) return;
			if (isSeqPaused) {
				if (window.api.resumeSequence) {
					btnPauseResumeSeq.disabled = true;
					try {
						const res = await window.api.resumeSequence();
						if (res && res.success === false && isSeqPaused) {
							btnPauseResumeSeq.disabled = false;
						}
					} catch (err) {
						appendSeqLog(`[ERROR] Failed to resume sequence: ${err.message}`);
						if (isSeqPaused) {
							btnPauseResumeSeq.disabled = false;
						}
					}
				}
			} else if (window.api.pauseSequence) {
				appendSeqLog(">>> OPERATOR REQUESTED PAUSE <<<");
				try {
					await window.api.pauseSequence("Paused by operator");
				} catch (err) {
					appendSeqLog(`[ERROR] Failed to pause sequence: ${err.message}`);
				}
			}
		});
	}

	if (btnStopSeq) {
		btnStopSeq.addEventListener("click", async () => {
			appendSeqLog(">>> OPERATOR PRESSED EMERGENCY STOP / ABORT <<<");
			await window.api.stopSequence();
		});
	}

	if (btnClearSeqLog) {
		btnClearSeqLog.addEventListener("click", () => {
			if (seqLogBox) seqLogBox.innerHTML = "";
		});
	}

	if (btnRefreshHistory) {
		btnRefreshHistory.addEventListener("click", loadSequenceHistory);
	}

	// Interlocking UI controller: toolbar, Rules Editor, startup config sync (plan §7)
	initInterlockUi();

	// Engine → Renderer: silent setpoint sync from interlock writes (plan §7.3)
	if (window.api && window.api.onManualSetpointsUpdated) {
		window.api.onManualSetpointsUpdated((payload) => {
			if (!payload || !Array.isArray(payload.updates)) return;
			for (const item of payload.updates) {
				const el = document.getElementById(item.guiId);
				if (el) setSwitchElementValue(el, item.value ? 1 : 0);
				const dot = document.getElementById(getFeedbackDotId(item.guiId));
				if (dot && dot !== el) {
					dot.className = "v2-feedback-dot pending";
					dot.title = "State: PENDING";
				}
			}
			syncAllMacroSwitchStates();
		});
	}

	// Engine → Renderer: Main-side config changes (e.g. Debug Freeze auto-disables O→I)
	if (window.api && window.api.onInterlockConfigUpdated) {
		window.api.onInterlockConfigUpdated((cfg) => {
			applyInterlockConfigToUi(cfg);
		});
	}

	// Register IPC Event Listeners
	if (window.api && window.api.onSequenceStarted) {
		window.api.onSequenceStarted((data) => {
			setManualLockout(true);
			if (isInterlockModalOpen()) closeInterlockModal();
			isSeqRunning = true;
			isSeqPaused = false;
			setPauseButtonState("running");
			hidePauseBanner();
			if (btnStartSeq) btnStartSeq.style.display = "none";
			if (btnImportCustomSeq) btnImportCustomSeq.disabled = true;
			if (btnStopSeq) {
				btnStopSeq.style.display = "inline-flex";
				btnStopSeq.disabled = false;
			}
			setSeqVerdictBadge("RUNNING", "running");
			if (seqStatusText) {
				seqStatusText.textContent = `Running ${data.sequenceName}...`;
			}
		});
	}

	if (window.api && window.api.onSequencePauseState) {
		window.api.onSequencePauseState((data) => {
			const paused = Boolean(data && data.paused);
			if (paused) {
				isSeqRunning = true;
				isSeqPaused = true;
				const msg =
					(data && data.message) ||
					"Paused for inspection. Click Resume to continue.";
				setPauseButtonState("paused");
				updateSessionLockState();
				showPauseBanner(msg);
				if (btnStopSeq) {
					btnStopSeq.style.display = "inline-flex";
					btnStopSeq.disabled = false;
				}
				setSeqVerdictBadge("PAUSED", "paused");
				if (seqStatusText) {
					seqStatusText.textContent = `Paused: ${msg}`;
				}
			} else {
				isSeqPaused = false;
				updateSessionLockState();
				hidePauseBanner();
				if (isSeqRunning) {
					setPauseButtonState("running");
					setSeqVerdictBadge("RUNNING", "running");
					if (seqStatusText) {
						seqStatusText.textContent = "Resumed execution...";
					}
				}
			}
		});
	}

	if (window.api && window.api.onSequencePaused) {
		window.api.onSequencePaused((data) => {
			isSeqRunning = true;
			isSeqPaused = true;
			const msg = (data && data.message) || "Paused for inspection";
			setPauseButtonState("paused");
			updateSessionLockState();
			showPauseBanner(msg);
			if (btnStopSeq) {
				btnStopSeq.style.display = "inline-flex";
				btnStopSeq.disabled = false;
			}
			setSeqVerdictBadge("PAUSED", "paused");
			if (seqStatusText) {
				seqStatusText.textContent = `Paused: ${msg}`;
			}
			appendSeqLog(`=== SEQUENCE PAUSED: ${msg} ===`);
		});
	}

	if (window.api && window.api.onSequenceResumed) {
		window.api.onSequenceResumed((data) => {
			isSeqPaused = false;
			updateSessionLockState();
			if (isSeqRunning) {
				setPauseButtonState("running");
			}
			hidePauseBanner();
			setSeqVerdictBadge("RUNNING", "running");
			if (seqStatusText) {
				const stepLabel = data && data.stepName ? ` — ${data.stepName}` : "";
				seqStatusText.textContent = `Resumed execution${stepLabel}...`;
			}
			appendSeqLog("=== SEQUENCE RESUMED ===");
		});
	}

	if (window.api && window.api.onSequenceStepUpdate) {
		window.api.onSequenceStepUpdate((data) => {
			const { stepIndex, totalSteps, stepName, status, durationMs, error } =
				data;
			if (seqStepCountLbl) {
				seqStepCountLbl.textContent = `Step: ${stepIndex + 1} / ${totalSteps}`;
			}
			if (seqProgressBar && totalSteps > 0) {
				const pct = Math.round(
					((stepIndex + (status === "PASS" ? 1 : 0.5)) / totalSteps) * 100,
				);
				seqProgressBar.style.width = `${pct}%`;
			}

			const badgeEl = document.getElementById(`seq-step-badge-${stepIndex}`);
			const timeEl = document.getElementById(`seq-step-time-${stepIndex}`);
			const rowEl = document.getElementById(`seq-step-row-${stepIndex}`);

			if (rowEl) {
				rowEl.classList.remove(
					"seq-step-row--running",
					"seq-step-row--pass",
					"seq-step-row--fail",
				);
				if (status === "RUNNING") {
					rowEl.classList.add("seq-step-row--running");
				} else if (status === "PASS") {
					rowEl.classList.add("seq-step-row--pass");
				} else if (status === "FAIL") {
					rowEl.classList.add("seq-step-row--fail");
				}
			}

			if (timeEl && durationMs != null) {
				timeEl.textContent = `${durationMs}ms`;
			}

			if (badgeEl) {
				if (status === "RUNNING") {
					badgeEl.innerHTML =
						'<span class="seq-badge seq-badge--running">RUNNING</span>';
				} else if (status === "PASS") {
					badgeEl.innerHTML =
						'<span class="seq-badge seq-badge--pass">PASS</span>';
				} else if (status === "FAIL") {
					badgeEl.innerHTML = `<span class="seq-badge seq-badge--fail" title="${error || ""}">FAIL</span>`;
				}
			}
		});
	}

	if (window.api && window.api.onSequenceStepProgress) {
		window.api.onSequenceStepProgress((data) => {
			if (seqWatchdogInd && seqWatchdogText) {
				seqWatchdogInd.style.display = "inline";
				const remaining = Math.max(0, data.timeoutMs - data.elapsed);
				seqWatchdogText.textContent = `${data.signalTag} == ${data.expectedValue} (${(remaining / 1000).toFixed(1)}s left)`;
			}
		});
	}

	if (window.api && window.api.onSequenceLog) {
		window.api.onSequenceLog((data) => {
			appendSeqLog(data.message);
		});
	}

	if (window.api && window.api.onSequenceFinished) {
		window.api.onSequenceFinished((data) => {
			if (activeSeqTimer) clearInterval(activeSeqTimer);
			setManualLockout(false);
			// Resync Manual Dashboard widgets from SQLite after resetAllDesiredStates() teardown (plan §3.4)
			initDesiredStates().then(syncAllMacroSwitchStates);
			isSeqRunning = false;
			isSeqPaused = false;
			setPauseButtonState("idle");
			updateSessionLockState();
			hidePauseBanner();
			if (btnStartSeq) btnStartSeq.style.display = "inline-flex";
			if (btnImportCustomSeq) btnImportCustomSeq.disabled = false;
			if (btnStopSeq) btnStopSeq.style.display = "none";
			if (seqActiveBadge) seqActiveBadge.style.display = "none";
			if (seqWatchdogInd) seqWatchdogInd.style.display = "none";

			lastFinishedRunId = data.runId;

			setSeqVerdictBadge(
				data.status,
				data.status === "PASS"
					? "pass"
					: data.status === "FAIL"
						? "fail"
						: "aborted",
			);

			if (seqStatusText) {
				if (data.status === "PASS") {
					seqStatusText.textContent = `Completed Successfully! All ${data.passedSteps}/${data.totalSteps} steps passed (${(data.durationMs / 1000).toFixed(1)}s).`;
				} else if (data.status === "FAIL") {
					seqStatusText.textContent = `Test FAILED: ${data.failureReason || "Assertion failure"} (${(data.durationMs / 1000).toFixed(1)}s).`;
				} else {
					seqStatusText.textContent = `Test Aborted by Operator (${(data.durationMs / 1000).toFixed(1)}s).`;
				}
			}

			if (btnExportSeqExcel) {
				btnExportSeqExcel.style.display = "inline-flex";
			}

			loadSequenceHistory();
		});
	}

	if (btnExportSeqExcel) {
		btnExportSeqExcel.addEventListener("click", async () => {
			if (!lastFinishedRunId) {
				window.showStatus("No test run available to export.", { type: "warning" });
				return;
			}
			btnExportSeqExcel.disabled = true;
			btnExportSeqExcel.textContent = "Generating Certificate...";
			try {
				const res =
					await window.api.exportSequenceCertificate(lastFinishedRunId);
				if (res && res.success) {
					window.showStatus(`Test certificate exported: ${res.filePath}`, { type: "success" });
				} else if (res && !res.canceled) {
					window.showStatus(`Export failed: ${res.error}`, { type: "error" });
				}
			} catch (err) {
				window.showStatus(`Export error: ${err.message}`, { type: "error" });
			} finally {
				btnExportSeqExcel.disabled = false;
				btnExportSeqExcel.innerHTML = `${window.UiIcons.iconHtml("file-spreadsheet", { size: 14 })}<span>Export Test Certificate (.xlsx)</span>`;
			}
		});
	}

	// Trigger initial sequence dropdown & history load
	loadSequencesDropdown();
	loadSequenceHistory();

	// --- Raw Registers Explorer Logic ---
	let currentRawDevIp = "";
	let currentRawDevPort = 0;

	window.selectDeviceForRaw = async (id, name, ip, port) => {
		document.getElementById("raw-dev-id").value = id;
		document.getElementById("raw-active-dev").textContent =
			`${name} (${ip}:${port})`;
		currentRawDevIp = ip;
		currentRawDevPort = port;
		await loadRawRegisters(id);
	};

	const loadRawRegisters = async (deviceId) => {
		const regs = await window.api.getDeviceRegisters(deviceId);
		const tbody = document.getElementById("raw-reg-list");
		tbody.innerHTML = "";

		regs.forEach((r) => {
			const tr = document.createElement("tr");
			tr.innerHTML = `
				<td>${r.type}</td>
				<td>${r.address}</td>
				<td>${r.description}</td>
				<td id="raw-val-${r.id}">--</td>
				<td>
					${r.type === "coil" || r.type === "holding" ? `<input type="text" id="raw-input-${r.id}" class="form-control raw-write-input" placeholder="val"/> <button type="button" class="btn btn-sm btn-primary" onclick="writeRawRegister(${r.id}, '${r.type}', ${r.address})">${window.UiIcons.iconHtml("upload", { size: 12 })}<span>Write</span></button>` : "ReadOnly"}
				</td>
				<td>
					<button type="button" class="btn btn-sm btn-secondary" onclick="readRawRegister(${r.id}, '${r.type}', ${r.address})">Read</button>
					<button type="button" class="btn btn-sm btn-secondary" onclick="editRawRegister(${r.id}, '${r.type}', ${r.address}, '${r.description}')">Edit</button>
					<button type="button" class="btn btn-sm btn-danger-outline" onclick="deleteRawRegister(${r.id})">Del</button>
				</td>
			`;
			tr.addEventListener("click", () => {
				for (const el of document.querySelectorAll(
					"#raw-reg-list tr.selected",
				)) {
					el.classList.remove("selected");
				}
				tr.classList.add("selected");
			});
			tbody.appendChild(tr);
		});
	};

	window.readRawRegister = async (regId, type, address) => {
		if (!currentRawDevIp) return window.showStatus("Select device first", { type: "warning" });
		const res = await window.api.readRawRegister({
			deviceIp: currentRawDevIp,
			port: currentRawDevPort,
			address,
			type,
		});
		if (res.success) {
			document.getElementById(`raw-val-${regId}`).textContent = res.value;
		} else {
			window.showStatus("Read Error: " + res.error, { type: "error" });
		}
	};

	window.writeRawRegister = async (regId, type, address) => {
		if (!currentRawDevIp) return window.showStatus("Select device first", { type: "warning" });
		const valStr = document.getElementById(`raw-input-${regId}`).value;
		if (!valStr) return window.showStatus("Enter value to write", { type: "warning" });

		const res = await window.api.writeRegister({
			deviceIp: currentRawDevIp,
			port: currentRawDevPort,
			address,
			value: parseFloat(valStr),
			type,
		});
		if (res.success) window.showStatus("Write successful", { type: "success" });
		else window.showStatus("Write Error: " + res.error, { type: "error" });
	};

	window.editRawRegister = (id, type, address, desc) => {
		document.getElementById("raw-reg-id").value = id;
		document.getElementById("raw-reg-type").value = type;
		document.getElementById("raw-reg-addr").value = address;
		document.getElementById("raw-reg-desc").value = desc;
	};

	window.deleteRawRegister = async (id) => {
		const ok = await window.UiPrimitives.confirm({
			title: "Delete Raw Register",
			message: "Delete this raw Modbus register definition?",
			confirmText: "Delete",
			variant: "danger",
		});
		if (ok) {
			const devId = parseInt(document.getElementById("raw-dev-id").value, 10);
			await window.api.deleteDeviceRegister(id);
			if (devId) loadRawRegisters(devId);
		}
	};

	document
		.getElementById("btn-save-raw-reg")
		.addEventListener("click", async () => {
			const devId = parseInt(document.getElementById("raw-dev-id").value, 10);
			if (!devId)
				return window.showStatus("Select a device from the left panel first.", { type: "warning" });

			const id = document.getElementById("raw-reg-id").value;
			const address = parseInt(
				document.getElementById("raw-reg-addr").value,
				10,
			);

			if (isNaN(address) || address < 0 || address > 49999)
				return window.showStatus(
					"Protocol Address must be between 0 and 49999.",
					{ type: "error" },
				);

			const reg = {
				device_id: devId,
				type: document.getElementById("raw-reg-type").value,
				address,
				description: document.getElementById("raw-reg-desc").value,
			};

			let res = id
				? await window.api.updateDeviceRegister({ ...reg, id })
				: await window.api.addDeviceRegister(reg);

			if (res.success) {
				document.getElementById("btn-clear-raw-reg").click();
				loadRawRegisters(devId);
			} else {
				window.showStatus("Error saving: " + res.error, { type: "error" });
			}
		});

	document.getElementById("btn-clear-raw-reg").addEventListener("click", () => {
		document.getElementById("raw-reg-id").value = "";
		document.getElementById("raw-reg-addr").value = "";
		document.getElementById("raw-reg-desc").value = "";
	});

	// --- Device Registry Logic ---
	const loadDevices = async () => {
		const devices = await window.api.getDevices();

		const tbody = document.getElementById("device-list");
		tbody.innerHTML = "";

		const ulRaw = document.getElementById("raw-dev-list");
		ulRaw.innerHTML = "";

		const sigDeviceSelect = document.getElementById("cal-sig-device");
		sigDeviceSelect.innerHTML = '<option value="">Select Device...</option>';

		devices.forEach((dev) => {
			// Main device table
			const tr = document.createElement("tr");
			tr.innerHTML = `
				<td>${dev.id}</td>
				<td>${dev.display_name}</td>
				<td>${dev.ip}</td>
				<td>${dev.port}</td>
				<td>
					<button type="button" class="btn btn-sm btn-secondary" onclick="editDevice(${dev.id}, '${dev.display_name}', '${dev.ip}', ${dev.port}, ${dev.key1}, ${dev.key2})">Edit</button>
					<button type="button" class="btn btn-sm btn-danger-outline" onclick="deleteDevice(${dev.id})">Delete</button>
				</td>
			`;
			tr.addEventListener("click", () => {
				for (const el of document.querySelectorAll(
					"#device-list tr.selected",
				)) {
					el.classList.remove("selected");
				}
				tr.classList.add("selected");
			});
			tbody.appendChild(tr);

			// Raw Registers Selection List
			const li = document.createElement("li");
			li.className = "raw-dev-item";
			li.innerHTML = `
				<span>${dev.display_name}</span>
				<button type="button" class="btn btn-sm btn-primary" onclick="selectDeviceForRaw(${dev.id}, '${dev.display_name}', '${dev.ip}', ${dev.port})">Select</button>
			`;
			ulRaw.appendChild(li);

			// Populate Signal Mapping Device Dropdown
			const opt = document.createElement("option");
			opt.value = dev.id;
			opt.textContent = `${dev.display_name} (${dev.ip})`;
			document.getElementById("cal-sig-device").appendChild(opt);
		});
	};

	window.editDevice = (id, name, ip, port, key1, key2) => {
		document.getElementById("dev-id").value = id;
		document.getElementById("dev-name").value = name;
		document.getElementById("dev-ip").value = ip;
		document.getElementById("dev-port").value = port;
		document.getElementById("dev-key1").value =
			key1 != null ? "0x" + key1.toString(16).toUpperCase() : "";
		document.getElementById("dev-key2").value =
			key2 != null ? "0x" + key2.toString(16).toUpperCase() : "";
		document.getElementById("device-registry").style.display = "block";
	};

	window.deleteDevice = async (id) => {
		const ok = await window.UiPrimitives.confirm({
			title: "Delete Device",
			message: "Delete this device and all cascaded signal mappings?",
			confirmText: "Delete Device",
			variant: "danger",
		});
		if (ok) {
			const res = await window.api.deleteDevice(id);
			if (res.success) loadDevices();
			else window.showStatus("Error deleting device: " + res.error, { type: "error" });
		}
	};

	document
		.getElementById("btn-save-device")
		.addEventListener("click", async () => {
			const id = document.getElementById("dev-id").value;
			const name = document.getElementById("dev-name").value;
			const ip = document.getElementById("dev-ip").value;
			const port = parseInt(document.getElementById("dev-port").value, 10);
			const key1Val = document.getElementById("dev-key1").value;
			const key2Val = document.getElementById("dev-key2").value;
			const key1 = key1Val ? parseInt(key1Val, 16) : NaN;
			const key2 = key2Val ? parseInt(key2Val, 16) : NaN;

			if (!isNaN(key1) && (key1 < 0 || key1 > 65535))
				return window.showStatus(
					"Key 1 Value must be a valid 16-bit hex value.",
					{ type: "error" },
				);
			if (!isNaN(key2) && (key2 < 0 || key2 > 65535))
				return window.showStatus(
					"Key 2 Value must be a valid 16-bit hex value.",
					{ type: "error" },
				);

			const device = {
				display_name: name,
				ip,
				port,
				key1: isNaN(key1) ? null : key1,
				key2: isNaN(key2) ? null : key2,
			};

			let res = id
				? await window.api.updateDevice({ ...device, id })
				: await window.api.addDevice(device);
			if (res.success) {
				document.getElementById("btn-clear-form").click();
				loadDevices();
			} else {
				window.showStatus("Error saving device: " + res.error, { type: "error" });
			}
		});

	document.getElementById("btn-clear-form").addEventListener("click", () => {
		document.getElementById("dev-id").value = "";
		document.getElementById("dev-name").value = "";
		document.getElementById("dev-ip").value = "";
		document.getElementById("dev-port").value = "502";
		document.getElementById("dev-key1").value = "";
		document.getElementById("dev-key2").value = "";
	});

	loadDevices();

	document
		.getElementById("cal-sig-device")
		.addEventListener("change", async (e) => {
			const devId = parseInt(e.target.value, 10);
			const readSelect = document.getElementById("cal-sig-read");
			const scaleSelect = document.getElementById("cal-sig-scale");
			const offsetSelect = document.getElementById("cal-sig-offset");
			const dzSelect = document.getElementById("cal-sig-deadzone");

			readSelect.innerHTML = '<option value="">Read Reg...</option>';
			scaleSelect.innerHTML = '<option value="">Scale Reg...</option>';
			offsetSelect.innerHTML = '<option value="">Offset Reg...</option>';
			dzSelect.innerHTML = '<option value="">Deadzone Reg...</option>';

			if (!devId) return;

			const regs = await window.api.getDeviceRegisters(devId);
			regs.forEach((r) => {
				const optLabel = `${r.description} (${r.type} ${r.address})`;

				const opt1 = document.createElement("option");
				opt1.value = r.address;
				opt1.textContent = optLabel;
				const opt2 = document.createElement("option");
				opt2.value = r.address;
				opt2.textContent = optLabel;
				const opt3 = document.createElement("option");
				opt3.value = r.address;
				opt3.textContent = optLabel;
				const opt4 = document.createElement("option");
				opt4.value = r.address;
				opt4.textContent = optLabel;

				readSelect.appendChild(opt1);
				scaleSelect.appendChild(opt2);
				offsetSelect.appendChild(opt3);
				dzSelect.appendChild(opt4);
			});
		});

	// --- Calibration Logic ---

	let currentActiveSignal = null;

	const loadMappedSignalsForCal = async () => {
		const signals = await window.api.getMappedSignals();
		const tbodyMap = document.getElementById("signal-list");
		const tbodyCal = document.getElementById("cal-target-list");

		tbodyMap.innerHTML = "";
		tbodyCal.innerHTML = "";

		signals.forEach((sig) => {
			// Populate Signal Mapping Management Table
			const trMap = document.createElement("tr");
			trMap.innerHTML = `
				<td>${sig.label}</td>
				<td>${sig.type}</td>
				<td>${sig.device_id}</td>
				<td>${sig.encoding}</td>
				<td>R:${sig.read_register}, S:${sig.cal_scale_reg}, O:${sig.cal_offset_reg}, D:${sig.cal_deadzone_reg}</td>
				<td>
					<button type="button" class="btn btn-sm btn-secondary" onclick="editSignal(${sig.id}, '${sig.label}', '${sig.type}', ${sig.device_id}, ${sig.read_reg_id}, '${sig.encoding}', ${sig.cal_scale_reg_id}, ${sig.cal_offset_reg_id}, ${sig.cal_deadzone_reg_id})">Edit</button>
					<button type="button" class="btn btn-sm btn-danger-outline" onclick="deleteSignal(${sig.id})">Del</button>
				</td>
			`;
			trMap.addEventListener("click", () => {
				for (const el of document.querySelectorAll(
					"#signal-list tr.selected",
				)) {
					el.classList.remove("selected");
				}
				trMap.classList.add("selected");
			});
			tbodyMap.appendChild(trMap);

			// Populate Calibration Target Selection Table (analog-in only)
			if (sig.type !== "analog-in") return;
			const trCal = document.createElement("tr");
			trCal.innerHTML = `
				<td>${sig.label}</td>
				<td>${sig.device_id}</td>
				<td>
					<button type="button" class="btn btn-sm btn-primary" onclick="selectForCal(${sig.id}, '${sig.label}', '${sig.encoding}')">Select</button>
				</td>
			`;
			trCal.addEventListener("click", () => {
				for (const el of document.querySelectorAll(
					"#cal-target-list tr.selected",
				)) {
					el.classList.remove("selected");
				}
				trCal.classList.add("selected");
			});
			tbodyCal.appendChild(trCal);
		});
	};

	window.editSignal = async (
		id,
		label,
		type,
		deviceId,
		readReg,
		enc,
		scaleReg,
		offsetReg,
		dzReg,
	) => {
		document.getElementById("cal-sig-id").value = id;
		document.getElementById("cal-sig-label").value = label;
		document.getElementById("cal-sig-type").value = type;

		const deviceSelect = document.getElementById("cal-sig-device");
		deviceSelect.value = deviceId;

		// Manually trigger the change event to populate the register dropdowns
		deviceSelect.dispatchEvent(new Event("change"));

		// Wait a tiny bit for the dropdowns to populate from SQLite
		await new Promise((r) => setTimeout(r, 100));

		document.getElementById("cal-sig-read").value = readReg || "";
		document.getElementById("cal-sig-enc").value = enc || "ABCD";
		document.getElementById("cal-sig-scale").value = scaleReg || "";
		document.getElementById("cal-sig-offset").value = offsetReg || "";
		document.getElementById("cal-sig-deadzone").value = dzReg || "";
		updateCalSigFormState();
	};

	window.deleteSignal = async (id) => {
		const ok = await window.UiPrimitives.confirm({
			title: "Delete Mapped Signal",
			message: "Delete this mapped signal?",
			confirmText: "Delete",
			variant: "danger",
		});
		if (ok) {
			const res = await window.api.deleteMappedSignal(id);
			if (res.success) {
				loadMappedSignalsForCal();
				renderManualDashboard();
			}
		}
	};

	window.selectForCal = async (id, label, encoding) => {
		currentActiveSignal = { id, label, encoding };
		document.getElementById("active-cal-target").textContent =
			`${label} (${encoding})`;

		document.getElementById("cal-active-m").textContent = "reading...";
		document.getElementById("cal-active-c").textContent = "reading...";
		document.getElementById("cal-active-dz").textContent = "reading...";

		loadCalibrationHistoryForSignal(label);

		const res = await window.api.calibrationReadCurrent({ id });
		if (res && res.success) {
			document.getElementById("cal-active-m").textContent =
				res.scale.toFixed(4);
			document.getElementById("cal-active-c").textContent =
				res.offset.toFixed(4);
			document.getElementById("cal-active-dz").textContent =
				res.deadzone.toFixed(4);
		} else {
			document.getElementById("cal-active-m").textContent = "--";
			document.getElementById("cal-active-c").textContent = "--";
			document.getElementById("cal-active-dz").textContent = "--";
		}
	};

	document
		.getElementById("btn-save-signal")
		.addEventListener("click", async () => {
			const id = document.getElementById("cal-sig-id").value;
			const type = document.getElementById("cal-sig-type").value;
			const isAnalog = type.startsWith("analog");

			const read_register = parseInt(
				document.getElementById("cal-sig-read").value,
				10,
			);
			if (isNaN(read_register) || read_register < 0 || read_register > 49999)
				return window.showStatus("Read Register must be between 0 and 49999.", { type: "error" });

			let cal_scale_reg = null;
			let cal_offset_reg = null;
			let cal_deadzone_reg = null;
			let encoding = null;

			if (isAnalog) {
				cal_scale_reg = parseInt(
					document.getElementById("cal-sig-scale").value,
					10,
				);
				cal_offset_reg = parseInt(
					document.getElementById("cal-sig-offset").value,
					10,
				);
				cal_deadzone_reg = parseInt(
					document.getElementById("cal-sig-deadzone").value,
					10,
				);
				encoding = document.getElementById("cal-sig-enc").value;

				if (isNaN(cal_scale_reg) || cal_scale_reg < 0 || cal_scale_reg > 49999)
					return window.showStatus(
						"Scale Register must be between 0 and 49999.",
						{ type: "error" },
					);
				if (
					isNaN(cal_offset_reg) ||
					cal_offset_reg < 0 ||
					cal_offset_reg > 49999
				)
					return window.showStatus(
						"Offset Register must be between 0 and 49999.",
						{ type: "error" },
					);
				if (
					isNaN(cal_deadzone_reg) ||
					cal_deadzone_reg < 0 ||
					cal_deadzone_reg > 49999
				)
					return window.showStatus(
						"Deadzone Register must be between 0 and 49999.",
						{ type: "error" },
					);
			}

			const signal = {
				label: document.getElementById("cal-sig-label").value,
				type: type,
				device_id: parseInt(
					document.getElementById("cal-sig-device").value,
					10,
				),
				read_reg_id: read_register,
				encoding: encoding,
				cal_scale_reg_id: cal_scale_reg,
				cal_offset_reg_id: cal_offset_reg,
				cal_deadzone_reg_id: cal_deadzone_reg,
			};

			if (isNaN(signal.device_id))
				return window.showStatus("Please select a valid device.", { type: "error" });

			let res = id
				? await window.api.updateMappedSignal({ ...signal, id })
				: await window.api.addMappedSignal(signal);
			if (res.success) {
				document.getElementById("btn-clear-signal").click();
				loadMappedSignalsForCal();
				renderManualDashboard();
			} else {
				window.showStatus("Error: " + res.error, { type: "error" });
			}
		});

	document.getElementById("btn-clear-signal").addEventListener("click", () => {
		document.getElementById("cal-sig-id").value = "";
		document.getElementById("cal-sig-label").value = "";
		document.getElementById("cal-sig-device").value = "";
		document.getElementById("cal-sig-read").innerHTML =
			'<option value="">Read Reg...</option>';
		document.getElementById("cal-sig-scale").innerHTML =
			'<option value="">Scale Reg...</option>';
		document.getElementById("cal-sig-offset").innerHTML =
			'<option value="">Offset Reg...</option>';
		document.getElementById("cal-sig-deadzone").innerHTML =
			'<option value="">Deadzone Reg...</option>';
		updateCalSigFormState();
	});

	const updateCalSigFormState = () => {
		const type = document.getElementById("cal-sig-type").value;
		const isAnalog = type.startsWith("analog");

		const controls = [
			document.getElementById("cal-sig-enc"),
			document.getElementById("cal-sig-scale"),
			document.getElementById("cal-sig-offset"),
			document.getElementById("cal-sig-deadzone"),
		];

		controls.forEach((ctrl) => {
			if (ctrl) {
				ctrl.disabled = !isAnalog;
				if (!isAnalog) {
					ctrl.value = ""; // Clear values if not analog
				}
			}
		});
	};

	document
		.getElementById("cal-sig-type")
		.addEventListener("change", updateCalSigFormState);
	updateCalSigFormState(); // Initialize state

	// --- Calibration Process Data Points ---
	const ptsContainer = document.getElementById("data-points-container");
	let pointsCount = 0;

	const addPointRow = (xVal = "", yVal = "") => {
		const div = document.createElement("div");
		div.className = "cal-point-row";
		div.innerHTML = `
			<input type="number" step="any" class="form-control cal-point-input pt-x" placeholder="Expected (X)" value="${xVal}">
			<input type="number" step="any" class="form-control cal-point-input pt-y" placeholder="Actual (Y)" value="${yVal}">
			<button type="button" class="btn btn-icon btn-danger-outline" aria-label="Remove data point" title="Remove data point" onclick="this.parentElement.remove()">${window.UiIcons.iconHtml("x", { size: 12 })}</button>
		`;
		ptsContainer.appendChild(div);
		pointsCount++;
	};

	document
		.getElementById("btn-add-point")
		.addEventListener("click", () => addPointRow());
	addPointRow();
	addPointRow(); // Init 2 points

	/**
	 * Shared helper that validates all visible calibration point inputs and
	 * highlights invalid ones with .input-invalid.
	 * Returns { xs, ys } on success, or null when validation fails so callers
	 * can bail out early.
	 */
	const validateCalibrationPoints = () => {
		const xInputs = Array.from(document.getElementsByClassName("pt-x"));
		const yInputs = Array.from(document.getElementsByClassName("pt-y"));

		let hasError = false;

		// Reset previous error styling
		[...xInputs, ...yInputs].forEach((el) => {
			el.classList.remove("input-invalid");
		});

		const xs = xInputs.map((el) => {
			const v = parseFloat(el.value);
			if (el.value.trim() === "" || isNaN(v)) {
				el.classList.add("input-invalid");
				hasError = true;
			}
			return v;
		});

		const ys = yInputs.map((el) => {
			const v = parseFloat(el.value);
			if (el.value.trim() === "" || isNaN(v)) {
				el.classList.add("input-invalid");
				hasError = true;
			}
			return v;
		});

		if (hasError || xs.length < 2) {
			window.showStatus(
				"Please fill in at least 2 valid numeric data points (highlighted in red).",
				{ type: "error" },
			);
			return null;
		}

		return { xs, ys };
	};

	document
		.getElementById("btn-cal-calculate")
		.addEventListener("click", async () => {
			/* Use shared validator so invalid inputs are highlighted before calculating. */
			const points = validateCalibrationPoints();
			if (!points) return;
			const { xs, ys } = points;

			// Linear Regression y = mx + c using simple-statistics
			const res = await window.api.linearRegression(
				xs.map((x, i) => ({ x, y: ys[i] })),
			);
			if (!res || !res.success) {
				window.showStatus(
					`Line calculation failed: ${res && res.error ? res.error : "unknown error"}`,
					{ type: "error" },
				);
				return;
			}

			document.getElementById("cal-calc-m").value = res.m.toFixed(4);
			document.getElementById("cal-calc-c").value = res.c.toFixed(4);
		});

	document
		.getElementById("btn-cal-zero")
		.addEventListener("click", async () => {
			if (!currentActiveSignal)
				return window.showStatus("Select a signal first.", { type: "warning" });
			const res = await window.api.performCalibration({
				id: currentActiveSignal.id,
				scale: 1.0,
				offset: 0.0,
				deadzone: 0.0,
			});
			if (res.success) window.showStatus("Device Zeroed!", { type: "success" });
		});

	document
		.getElementById("btn-cal-program")
		.addEventListener("click", async () => {
			if (!currentActiveSignal)
				return window.showStatus("Select a signal first.", { type: "warning" });

			const m = parseFloat(document.getElementById("cal-calc-m").value);
			const c = parseFloat(document.getElementById("cal-calc-c").value);
			const dz = parseFloat(document.getElementById("cal-input-dz").value);

			if (isNaN(m) || isNaN(c) || isNaN(dz))
				return window.showStatus("Invalid m, c, or deadzone values.", { type: "error" });

			/*
			 * Validate data points before sending to main process.
			 * Without this check, empty inputs produce NaN arrays that get written
			 * as corrupted coefficients to the hardware EEPROM.
			 */
			const points = validateCalibrationPoints();
			if (!points) return;
			const { xs, ys } = points;
			const dataPoints = xs.map((x, i) => ({ expected: x, actual: ys[i] }));

			// 1. Program
			const res = await window.api.performCalibration({
				id: currentActiveSignal.id,
				scale: m,
				offset: c,
				deadzone: dz,
			});

			if (res.success) {
				window.showStatus("Successfully programmed and handshaked!", { type: "success" });
				// 2. Audit Log
				await window.api.saveCalibrationHistory({
					signal_label: currentActiveSignal.label,
					m_value: m,
					c_value: c,
					deadzone: dz,
					data_points: dataPoints,
				});
				loadCalibrationHistoryForSignal(currentActiveSignal.label);
			} else {
				window.showStatus("Error programming: " + res.error, { type: "error" });
			}
		});

	// --- Calibration History ---
	const loadCalibrationHistoryForSignal = async (label) => {
		const history = await window.api.getCalibrationHistory(label);
		const ul = document.getElementById("cal-history-list");
		ul.innerHTML = "";
		history.forEach((h) => {
			const li = document.createElement("li");
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "cal-history-item tabular-nums";
			btn.textContent = `[${h.timestamp}] m:${h.m_value.toFixed(4)}, c:${h.c_value.toFixed(4)}, dz:${h.deadzone.toFixed(4)}`;
			btn.addEventListener("click", () => {
				document.getElementById("cal-calc-m").value = h.m_value;
				document.getElementById("cal-calc-c").value = h.c_value;
				document.getElementById("cal-input-dz").value = h.deadzone;
				// Load points
				ptsContainer.innerHTML = "";
				if (h.data_points && Array.isArray(h.data_points)) {
					for (const pt of h.data_points) {
						addPointRow(pt.expected, pt.actual);
					}
				}
			});
			li.appendChild(btn);
			ul.appendChild(li);
		});
	};

	// Init Dashboard: session gate drives V2/V3 labels (plans §3.3, §6.1)
	applySignalLabelVersion(
		sessionReady() ? sessionState.active.hardware_version : "v3",
	);
	initSessionGate();

	loadMappedSignalsForCal();
	document.getElementById("tab-manual-v2").click();
});
