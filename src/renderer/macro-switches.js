// WAG-5 Latched Macro Switches — isomorphic module (zero DOM/Node runtime deps)
// "Switches that press other switches" for the Manual Dashboard v2.
//
// Exposed as:
//   - CommonJS: module.exports
//   - Browser:  window.MacroSwitches
//

/* ------------------------------------------------------------------ */
(() => {
	/* Pin helpers                                                        */
	/* ------------------------------------------------------------------ */

	/** Parse an "I-N" pin tag (accepts "I-7" and "I-07"), validate 0 <= N <= 127. */
	function parsePinNumber(pinTag) {
		const match = String(pinTag).match(/^I-(\d+)$/i);
		if (!match) {
			throw new Error(
				`Invalid pin tag: "${pinTag}". Expected format "I-N" where N is 0–127.`,
			);
		}
		const n = parseInt(match[1], 10);
		if (Number.isNaN(n) || n < 0 || n > 127) {
			throw new Error(
				`Pin number out of range: ${n}. Must be between 0 and 127.`,
			);
		}
		return n;
	}

	/** Convert an "I-N" pin tag to a GUI id: `do-${devId}-${address}`. */
	function pinToGuiId(pinTag) {
		const n = parsePinNumber(pinTag);
		const devId = Math.floor(n / 16) + 1;
		const address = n % 16;
		return `do-${devId}-${address}`;
	}

	/** Fully resolve a pin tag to { pin, canonicalTag, pinNumber, devId, address, guiId }. */
	function resolvePinTarget(pinTag) {
		const n = parsePinNumber(pinTag);
		const devId = Math.floor(n / 16) + 1;
		const address = n % 16;
		const guiId = `do-${devId}-${address}`;
		return {
			pin: `I-${n}`,
			canonicalTag: `I-${String(n).padStart(2, "0")}`,
			pinNumber: n,
			devId,
			address,
			guiId,
		};
	}

	/* ------------------------------------------------------------------ */
	/* Fixed V2 pin definitions                                           */
	/* ------------------------------------------------------------------ */

	// --- Section A children (composed into all-initial-healthy) ---

	const locoWag5 = {
		id: "loco-wag5",
		label: "Loco Type (WAG-5)",
		section: "initial-healthy",
		ferrules: "SEL-1 to 4 (Card-6)",
		description: "Mandatory for WAG-5 Loco Selection.",
		onPins: { "I-80": 1, "I-81": 0, "I-82": 0, "I-83": 0 },
		offPins: { "I-80": 0, "I-81": 0, "I-82": 0, "I-83": 0 },
		exclusiveGroup: null,
	};

	const grHealth = {
		id: "gr-health",
		label: "GR & Control Health",
		section: "initial-healthy",
		ferrules: "072, 076, 077, 082, 128, 120",
		description: "GR properly seated at Notch 0.",
		onPins: {
			"I-16": 1,
			"I-19": 1,
			"I-20": 1,
			"I-24": 1,
			"I-57": 1,
			"I-58": 1,
		},
		offPins: {
			"I-16": 0,
			"I-19": 0,
			"I-20": 0,
			"I-24": 0,
			"I-57": 0,
			"I-58": 0,
		},
		exclusiveGroup: null,
	};

	const isolatingSwitches = {
		id: "isolating-switches",
		label: "Isolating Switches (Pos 1)",
		section: "initial-healthy",
		ferrules: "036, 038, 040, 042, 043, 078, 079, 080, 058",
		description:
			"All blowers, pumps & TM groups in service (with Card-7 redundant twins).",
		onPins: {
			"I-7": 1,
			"I-9": 1,
			"I-11": 1,
			"I-13": 1,
			"I-96": 1,
			"I-14": 1,
			"I-21": 1,
			"I-97": 1,
			"I-22": 1,
			"I-98": 1,
			"I-25": 1,
			"I-99": 1,
			"I-60": 1,
		},
		offPins: {
			"I-7": 0,
			"I-9": 0,
			"I-11": 0,
			"I-13": 0,
			"I-96": 0,
			"I-14": 0,
			"I-21": 0,
			"I-97": 0,
			"I-22": 0,
			"I-98": 0,
			"I-25": 0,
			"I-99": 0,
			"I-60": 0,
		},
		exclusiveGroup: null,
	};

	const protectionRelays = {
		id: "protection-relays",
		label: "Protection Relays (Healthy)",
		section: "initial-healthy",
		ferrules: "045-051, 019",
		description:
			"QOA, QOP1/2, QRSI1/2, QLM, QLA Normal (with Card-7 redundant twins).",
		onPins: {
			"I-49": 1,
			"I-100": 1,
			"I-50": 1,
			"I-101": 1,
			"I-51": 1,
			"I-102": 1,
			"I-52": 1,
			"I-103": 1,
			"I-53": 1,
			"I-104": 1,
			"I-54": 1,
			"I-105": 1,
			"I-64": 1,
			"I-106": 1,
		},
		offPins: {
			"I-49": 0,
			"I-100": 0,
			"I-50": 0,
			"I-101": 0,
			"I-51": 0,
			"I-102": 0,
			"I-52": 0,
			"I-103": 0,
			"I-53": 0,
			"I-104": 0,
			"I-54": 0,
			"I-105": 0,
			"I-64": 0,
			"I-106": 0,
		},
		exclusiveGroup: null,
	};

	const c118Pressure = {
		id: "c118-pressure",
		label: "C118 & Pressure Switches",
		section: "initial-healthy",
		ferrules: "018/059, 052, 155",
		description:
			"C118 Open, QPDJ >= 6.5, RGEB > 3.5 kg/cm2 (with Card-7 redundant twins).",
		onPins: { "I-63": 1, "I-107": 1, "I-65": 1, "I-111": 1, "I-45": 1 },
		offPins: { "I-63": 0, "I-107": 0, "I-65": 0, "I-111": 0, "I-45": 0 },
		exclusiveGroup: null,
	};

	const emergencyLow = {
		id: "emergency-low",
		label: "Emergency & No-Volt (LOW)",
		section: "initial-healthy",
		ferrules: "067, 122",
		description: "Keep ES_DJ (I-85) and BV (I-55) at 0 (LOW).",
		enforceOnly: true,
		onPins: { "I-85": 0, "I-55": 0 },
		offPins: {},
		exclusiveGroup: null,
	};

	// Compose all-initial-healthy onPins/offPins programmatically from the 6 children.
	const sectionAChildren = [
		locoWag5,
		grHealth,
		isolatingSwitches,
		protectionRelays,
		c118Pressure,
		emergencyLow,
	];

	const allOnPins = {};
	const allOffPins = {};
	for (const child of sectionAChildren) {
		for (const [pinTag, value] of Object.entries(child.onPins)) {
			allOnPins[pinTag] = value;
		}
		for (const [pinTag, value] of Object.entries(child.offPins)) {
			if (!(pinTag in allOffPins)) {
				allOffPins[pinTag] = value;
			}
		}
	}

	const allInitialHealthy = {
		id: "all-initial-healthy",
		label: "All Initial Healthy",
		section: "initial-healthy",
		isMaster: true,
		childIds: [
			"loco-wag5",
			"gr-health",
			"isolating-switches",
			"protection-relays",
			"c118-pressure",
			"emergency-low",
		],
		ferrules: "All Section A Groups",
		description:
			"Latches all 6 Initial Healthy Input groups (39 HIGH, 5 LOW) for WAG-5 commissioning.",
		onPins: allOnPins,
		offPins: allOffPins,
		exclusiveGroup: null,
	};

	// --- Section B ---

	const blKey = {
		id: "bl-key",
		label: "BL Key ON",
		section: "multi-di-control",
		ferrules: "142, 149, 142 (RDT)",
		description:
			"BL (I-48) + BL1 Cab-1 (I-72) + Card-7 Redundant (I-108) = 1 simultaneously.",
		onPins: { "I-48": 1, "I-72": 1, "I-108": 1 },
		offPins: { "I-48": 0, "I-72": 0, "I-108": 0 },
		exclusiveGroup: null,
	};

	const blVmt = {
		id: "blvmt",
		label: "BLVMT (Blower)",
		section: "multi-di-control",
		ferrules: "070 (Card-1 + Card-7 RDT)",
		description:
			"BLVMT Card-1 (I-15) + Card-7 Redundant (I-109) = 1 simultaneously.",
		onPins: { "I-15": 1, "I-109": 1 },
		offPins: { "I-15": 0, "I-109": 0 },
		exclusiveGroup: null,
	};

	const blCp = {
		id: "blcp",
		label: "BLCP / BLCPD (Compressor)",
		section: "multi-di-control",
		ferrules: "074 (Card-2 + Card-7 RDT)",
		description:
			"BLCP/BLCPD Card-2 (I-17) + Card-7 Redundant (I-110) = 1 simultaneously.",
		onPins: { "I-17": 1, "I-110": 1 },
		offPins: { "I-17": 0, "I-110": 0 },
		exclusiveGroup: null,
	};

	const mpUp = {
		id: "mp-up",
		label: "MP Handle +",
		section: "multi-di-control",
		ferrules: "097, 093",
		description: "Notch Up: MP_RUN (I-30) + MP+ (I-26) = 1, MP- (I-29) = 0.",
		onPins: { "I-30": 1, "I-26": 1, "I-29": 0 },
		offPins: { "I-30": 0, "I-26": 0, "I-29": 0 },
		exclusiveGroup: "mp-handle",
		subgroup: "MP Handle",
	};

	const mpDown = {
		id: "mp-down",
		label: "MP Handle -",
		section: "multi-di-control",
		ferrules: "097, 096",
		description: "Notch Down: MP_RUN (I-30) + MP- (I-29) = 1, MP+ (I-26) = 0.",
		onPins: { "I-30": 1, "I-29": 1, "I-26": 0 },
		offPins: { "I-30": 0, "I-26": 0, "I-29": 0 },
		exclusiveGroup: "mp-handle",
		subgroup: "MP Handle",
	};

	const mps1 = {
		id: "mps-1",
		label: "MPS Shunt 1",
		section: "multi-di-control",
		ferrules: "Shunt Notch 1",
		description: "Shunt-1: I-38 = 1 (I-39..I-41 = 0).",
		onPins: { "I-38": 1, "I-39": 0, "I-40": 0, "I-41": 0 },
		offPins: { "I-38": 0, "I-39": 0, "I-40": 0, "I-41": 0 },
		exclusiveGroup: "mps-shunt",
		subgroup: "MPS Shunting",
	};

	const mps2 = {
		id: "mps-2",
		label: "MPS Shunt 2",
		section: "multi-di-control",
		ferrules: "Shunt Notch 2",
		description: "Shunt-2: I-38 + I-39 = 1 (I-40..I-41 = 0).",
		onPins: { "I-38": 1, "I-39": 1, "I-40": 0, "I-41": 0 },
		offPins: { "I-38": 0, "I-39": 0, "I-40": 0, "I-41": 0 },
		exclusiveGroup: "mps-shunt",
		subgroup: "MPS Shunting",
	};

	const mps3 = {
		id: "mps-3",
		label: "MPS Shunt 3",
		section: "multi-di-control",
		ferrules: "Shunt Notch 3",
		description: "Shunt-3: I-38 + I-39 + I-40 = 1 (I-41 = 0).",
		onPins: { "I-38": 1, "I-39": 1, "I-40": 1, "I-41": 0 },
		offPins: { "I-38": 0, "I-39": 0, "I-40": 0, "I-41": 0 },
		exclusiveGroup: "mps-shunt",
		subgroup: "MPS Shunting",
	};

	const mps4 = {
		id: "mps-4",
		label: "MPS Shunt 4",
		section: "multi-di-control",
		ferrules: "Shunt Notch 4",
		description: "Shunt-4: I-38..I-41 = 1 simultaneously.",
		onPins: { "I-38": 1, "I-39": 1, "I-40": 1, "I-41": 1 },
		offPins: { "I-38": 0, "I-39": 0, "I-40": 0, "I-41": 0 },
		exclusiveGroup: "mps-shunt",
		subgroup: "MPS Shunting",
	};

	const MACRO_DEFINITIONS = [
		allInitialHealthy,
		locoWag5,
		grHealth,
		isolatingSwitches,
		protectionRelays,
		c118Pressure,
		emergencyLow,
		blKey,
		blVmt,
		blCp,
		mpUp,
		mpDown,
		mps1,
		mps2,
		mps3,
		mps4,
	];

	/* ------------------------------------------------------------------ */
	/* Pure functions                                                     */
	/* ------------------------------------------------------------------ */

	/** Look up a macro definition by id. Throws on unknown id. */
	function getMacroDefinition(macroId) {
		const macro = MACRO_DEFINITIONS.find((m) => m.id === macroId);
		if (!macro) {
			throw new Error(`Unknown macro id: "${macroId}"`);
		}
		return macro;
	}

	/**
	 * Compute the write plan for toggling a macro to nextState.
	 * Resolves + deduplicates pins, sorts by (devId ASC, address ASC),
	 * partitions into byDevice.
	 */
	function computeMacroWritePlan(macroId, nextState) {
		const macro = getMacroDefinition(macroId);
		const state = Boolean(nextState);

		// EnforceOnly no-op: trying to turn OFF an enforceOnly macro (emergency-low)
		if (!state && macro.enforceOnly) {
			return {
				macroId,
				label: macro.label,
				nextState: false,
				noop: true,
				reason:
					"Emergency (I-85) & No-Volt (I-55) are already safely LOW (0). Toggle I-85 or I-55 individually to inject a fault.",
				pins: [],
				byDevice: {},
			};
		}

		const pinMap = state ? macro.onPins : macro.offPins;

		// Resolve + deduplicate pins
		const resolved = [];
		const seen = new Set();
		for (const [pinTag, value] of Object.entries(pinMap)) {
			if (seen.has(pinTag)) continue;
			seen.add(pinTag);
			const target = resolvePinTarget(pinTag);
			resolved.push({
				guiId: target.guiId,
				devId: target.devId,
				address: target.address,
				value,
				pin: target.pin,
			});
		}

		// Sort by (devId ASC, address ASC)
		resolved.sort((a, b) => {
			if (a.devId !== b.devId) return a.devId - b.devId;
			return a.address - b.address;
		});

		// Partition into byDevice
		const byDevice = {};
		for (const entry of resolved) {
			if (!byDevice[entry.devId]) byDevice[entry.devId] = [];
			byDevice[entry.devId].push(entry);
		}

		return {
			macroId,
			label: macro.label,
			nextState: state,
			noop: false,
			reason: null,
			pins: resolved,
			byDevice,
		};
	}

	/**
	 * Evaluate the state of a single macro: "on" | "partial" | "off".
	 * Reads each pin via currentStates[guiId] ?? currentStates[pin] ?? currentStates[canonicalTag] ?? 0.
	 */
	function evaluateMacroState(macroId, currentStates) {
		const macro = getMacroDefinition(macroId);
		const onPins = macro.onPins;

		// Read current value for each pin in onPins
		const pinValues = {};
		for (const pinTag of Object.keys(onPins)) {
			const target = resolvePinTarget(pinTag);
			const raw =
				currentStates[target.guiId] ??
				currentStates[target.pin] ??
				currentStates[target.canonicalTag] ??
				0;
			pinValues[pinTag] = raw ? 1 : 0;
		}

		const allMatch = Object.entries(onPins).every(
			([pinTag, val]) => pinValues[pinTag] === val,
		);
		const someMatch = Object.entries(onPins).some(
			([pinTag, val]) => pinValues[pinTag] === val,
		);

		const activeHighPins = Object.entries(onPins)
			.filter(([, val]) => val === 1)
			.map(([pinTag]) => pinTag);

		// Mutually exclusive group
		if (macro.exclusiveGroup != null) {
			if (allMatch) return "on";
			// If any OTHER sibling in the same exclusiveGroup is fully on -> "off"
			const siblings = MACRO_DEFINITIONS.filter(
				(m) => m.exclusiveGroup === macro.exclusiveGroup && m.id !== macroId,
			);
			for (const sibling of siblings) {
				const siblingAllMatch = Object.entries(sibling.onPins).every(
					([pinTag, val]) => {
						const target = resolvePinTarget(pinTag);
						const raw =
							currentStates[target.guiId] ??
							currentStates[target.pin] ??
							currentStates[target.canonicalTag] ??
							0;
						return (raw ? 1 : 0) === val;
					},
				);
				if (siblingAllMatch) return "off";
			}
			// If any active-high pin is currently 1 -> "partial"
			for (const pinTag of activeHighPins) {
				if (pinValues[pinTag] === 1) return "partial";
			}
			return "off";
		}

		// All-LOW safety guard (emergency-low: no active-high pins)
		if (activeHighPins.length === 0) {
			if (allMatch) return "on";
			if (someMatch) return "partial";
			return "off";
		}

		// Standard / Master
		if (allMatch) return "on";
		const anyActiveHigh = activeHighPins.some(
			(pinTag) => pinValues[pinTag] === 1,
		);
		if (!anyActiveHigh) return "off";
		return "partial";
	}

	/** Evaluate all 16 macro states. Returns { [macroId]: state }. */
	function evaluateAllMacroStates(currentStates) {
		const result = {};
		for (const macro of MACRO_DEFINITIONS) {
			result[macro.id] = evaluateMacroState(macro.id, currentStates);
		}
		return result;
	}

	/** Get the next toggle state for a macro. */
	function getNextMacroToggleState(macroId, currentState) {
		return currentState !== "on";
	}

	/** Format a detailed English tooltip for a macro. */
	function formatMacroTooltip(macroId) {
		const macro = getMacroDefinition(macroId);

		const highPins = [];
		const lowPins = [];
		for (const [pinTag, value] of Object.entries(macro.onPins)) {
			const target = resolvePinTarget(pinTag);
			const entry = `${target.pin} (${target.guiId})`;
			if (value === 1) highPins.push(entry);
			else lowPins.push(entry);
		}

		const lines = [];
		lines.push(`Macro: ${macro.label}`);
		lines.push(`Section: ${macro.section}`);
		if (macro.description) lines.push(`Description: ${macro.description}`);
		if (macro.ferrules) lines.push(`Ferrules: ${macro.ferrules}`);
		if (highPins.length > 0) {
			lines.push(`HIGH (1): ${highPins.join(", ")}`);
		}
		if (lowPins.length > 0) {
			lines.push(`LOW (0): ${lowPins.join(", ")}`);
		}
		if (macro.isMaster) {
			lines.push(
				`Type: Master switch (latches ${macro.childIds.length} child groups)`,
			);
			lines.push(`Children: ${macro.childIds.join(", ")}`);
		}
		if (macro.enforceOnly) {
			lines.push(`Safety: Enforce-only — keeps I-85 and I-55 at LOW (0).`);
		}
		if (macro.exclusiveGroup) {
			lines.push(`Mutual exclusion: ${macro.exclusiveGroup}`);
			if (macro.subgroup) lines.push(`Subgroup: ${macro.subgroup}`);
		}
		if (macro.offPins && Object.keys(macro.offPins).length > 0) {
			const offPins = [];
			for (const pinTag of Object.keys(macro.offPins)) {
				const target = resolvePinTarget(pinTag);
				offPins.push(`${target.pin} (${target.guiId})`);
			}
			lines.push(`Off pins: ${offPins.join(", ")}`);
		}

		return lines.join("\n");
	}

	/**
	 * Execute a macro write plan against the hardware via dependency injection.
	 * `deps` must provide: getDevices, getCurrentPinValue, setDesiredStatesBatch
	 * (or setDesiredState fallback), setFeedbackDotPending (optional),
	 * setSwitchValue, clearFeedbackDot (optional), directWrite, showStatus.
	 */
	async function executeMacroPlan(plan, deps) {
		// --- No-op path ---
		if (plan.noop) {
			deps.showStatus(plan.reason, false);
			return {
				ok: true,
				noop: true,
				succeeded: [],
				failed: [],
				offlineDevices: [],
			};
		}

		// --- Index devices ---
		const devices = deps.getDevices ? deps.getDevices() : [];
		const deviceById = {};
		for (const dev of devices) {
			deviceById[dev.id] = dev;
		}

		// --- Partition byDevice into configured vs offline ---
		const offlineFailed = [];
		const eligible = []; // { guiId, value, pin, devId, prevVal }

		for (const [devIdStr, entries] of Object.entries(plan.byDevice)) {
			const devId = parseInt(devIdStr, 10);
			const dev = deviceById[devId];
			if (!dev || !dev.ip) {
				for (const entry of entries) {
					offlineFailed.push({
						guiId: entry.guiId,
						devId,
						address: entry.address,
						value: entry.value,
						reason: "Device offline or not configured",
					});
				}
				continue;
			}
			for (const entry of entries) {
				eligible.push({
					guiId: entry.guiId,
					value: entry.value,
					pin: entry,
					devId,
				});
			}
		}

		// --- Capture prevVal for eligible pins ---
		for (const e of eligible) {
			e.prevVal = deps.getCurrentPinValue(e.guiId) ? 1 : 0;
		}

		// --- Persist all eligible setpoints BEFORE Modbus writes ---
		const batchEntries = eligible.map((e) => ({
			guiId: e.guiId,
			value: e.value,
		}));
		if (batchEntries.length > 0) {
			if (deps.setDesiredStatesBatch) {
				await deps.setDesiredStatesBatch(batchEntries);
			} else if (deps.setDesiredState) {
				for (const entry of batchEntries) {
					await deps.setDesiredState(entry.guiId, entry.value);
				}
			}
			// Set feedback dots to pending
			for (const e of eligible) {
				if (deps.setFeedbackDotPending) {
					deps.setFeedbackDotPending(e.guiId);
				}
			}
		}

		// --- Partition eligible writes by device for sequential execution ---
		const writesByDevice = {};
		const offlineDevIds = new Set();
		for (const e of eligible) {
			if (!writesByDevice[e.devId]) writesByDevice[e.devId] = [];
			writesByDevice[e.devId].push(e);
		}
		// Collect offline device ids from plan.byDevice that had no configured dev
		for (const devIdStr of Object.keys(plan.byDevice)) {
			const devId = parseInt(devIdStr, 10);
			const dev = deviceById[devId];
			if (!dev || !dev.ip) {
				offlineDevIds.add(devId);
			}
		}

		const succeeded = [];
		const writeFailed = [];

		// --- Run Promise.all across configured devices; sequential within each ---
		const deviceWritePromises = Object.keys(writesByDevice).map((devIdStr) => {
			const devId = parseInt(devIdStr, 10);
			const dev = deviceById[devId];
			const entries = writesByDevice[devId];
			return (async () => {
				for (const e of entries) {
					try {
						const res = await deps.directWrite({
							ip: dev.ip,
							port: dev.port || 502,
							fc: "writeCoil",
							address: e.pin.address,
							value: !!e.pin.value,
							unitId: dev.id,
						});
						if (res && res.success) {
							deps.setSwitchValue(e.guiId, e.pin.value);
							succeeded.push(e);
						} else {
							writeFailed.push({
								...e,
								reason: res && res.error ? res.error : "Write failed",
							});
						}
					} catch (err) {
						writeFailed.push({ ...e, reason: err.message });
					}
				}
			})();
		});

		await Promise.all(deviceWritePromises);

		// --- Rollback on failure ---
		if (writeFailed.length > 0) {
			const rollbackEntries = writeFailed.map((p) => ({
				guiId: p.guiId,
				value: p.prevVal,
			}));
			if (rollbackEntries.length > 0) {
				if (deps.setDesiredStatesBatch) {
					await deps.setDesiredStatesBatch(rollbackEntries);
				} else if (deps.setDesiredState) {
					for (const entry of rollbackEntries) {
						await deps.setDesiredState(entry.guiId, entry.value);
					}
				}
			}
			for (const p of writeFailed) {
				deps.setSwitchValue(p.guiId, p.prevVal);
				if (deps.clearFeedbackDot) {
					deps.clearFeedbackDot(p.guiId);
				}
			}
		}

		// --- Status summary ---
		const totalFailed = writeFailed.length;
		const failed = [...offlineFailed, ...writeFailed];
		const offlineDevices = Array.from(offlineDevIds);

		if (totalFailed === 0 && offlineFailed.length === 0) {
			deps.showStatus(`Macro "${plan.label}" applied successfully.`, false);
		} else if (totalFailed > 0) {
			const failedDevIds = [...new Set(writeFailed.map((f) => f.devId))].join(
				", ",
			);
			deps.showStatus(
				`Macro "${plan.label}" failed on device(s): ${failedDevIds}`,
				true,
			);
		} else {
			// Only offline failures
			deps.showStatus(
				`Macro "${plan.label}" — some devices offline, no writes attempted.`,
				{ type: "warning" },
			);
		}

		return {
			ok: totalFailed === 0 && offlineFailed.length === 0,
			noop: false,
			succeeded,
			failed,
			offlineDevices,
		};
	}

	/* ------------------------------------------------------------------ */
	/* API surface                                                        */
	/* ------------------------------------------------------------------ */

	const MacroSwitchesApi = {
		// Pin helpers
		parsePinNumber,
		pinToGuiId,
		resolvePinTarget,

		// Definitions
		MACRO_DEFINITIONS,
		getMacroDefinition,

		// Pure functions
		computeMacroWritePlan,
		evaluateMacroState,
		evaluateAllMacroStates,
		getNextMacroToggleState,
		formatMacroTooltip,

		// Execution
		executeMacroPlan,
	};

	// CommonJS export
	if (typeof module !== "undefined" && module.exports) {
		module.exports = MacroSwitchesApi;
	}

	// Browser global
	if (typeof window !== "undefined") {
		window.MacroSwitches = MacroSwitchesApi;
	}
})();
