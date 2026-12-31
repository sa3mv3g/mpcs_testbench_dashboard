const {
	app,
	BrowserWindow,
	Menu,
	ipcMain,
	powerMonitor,
	dialog,
	shell,
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const log = require("electron-log");
const winston = require("winston");
const db = require("./db");
const {
	floatToRegisters,
	registersToFloat,
	toProtocolAddress,
} = require("./utils");
const {
	getDefaultSignalLabel,
	formatLocalDate,
	formatDashboardAsExcel,
} = require("./renderer/dashboard-exporter");
const modbusManager = require("./jerry-device");
const ModbusDiscovery = require("./discovery");
const ss = require("simple-statistics");
const { SequenceRegistry } = require("./sequence-engine/registry");
const { SequenceRunner } = require("./sequence-engine/runner");
const {
	assertHardwareVersion,
	extractLocoSelectionInput,
	resolveLocoSelection,
	getRedundantPartners,
	getManualDefaultHighSignals,
	getManualDefaultHighGuiIds,
} = require("./sequence-engine/signal-map");
const {
	generateSequenceCertificateWorkbook,
} = require("./sequence-engine/exporter");
const { InterlockEngine } = require("./interlock-engine");

// Set Application User Model ID for Windows taskbar grouping and icon display
if (app.setAppUserModelId) {
	app.setAppUserModelId("com.mpcs.testbench.dashboard");
}

require("winston-syslog").Syslog;

const isFactory = process.env.APP_ENV === "factory";

// Configure electron-log
log.transports.file.level = "info";
log.transports.file.maxSize = 100 * 1024 * 1024; // 100MB
log.transports.console.level = "debug"; // Disable console printing
// Disable console in production
log.transports.console.level = isFactory ? "debug" : false;

if (isFactory) {
	const syslogger = winston.createLogger({
		transports: [
			new winston.transports.Syslog({
				host: "192.168.0.1", // or your syslog server IP
				port: 514,
				protocol: "udp4",
				facility: "local0",
				app_name: "mpcs-testbench-dashboard",
			}),
		],
	});

	// Hook electron-log into syslog
	log.hooks.push((message, transport) => {
		if (transport && transport.name !== "file") return message; // prevent double logging
		const text = message.data.join(" ");
		switch (message.level) {
			case "error":
				syslogger.error(text);
				break;
			case "warn":
				syslogger.warn(text);
				break;
			default:
				syslogger.info(text);
				break;
		}
		return message; // must return message to continue the chain
	});
}

log.info("Application starting...");

let lastUnhandledLogTime = 0;
// modbus-serial often throws unhandled promise rejections during socket cleanup (ECONNABORTED, ECONNRESET)
// Catch them here to prevent console spam and potential Node crashes.
process.on("unhandledRejection", (reason, promise) => {
	if (
		reason &&
		reason.message &&
		(reason.message.includes("ECONNABORTED") ||
			reason.message.includes("ECONNRESET") ||
			reason.message.includes("Timed Out") ||
			reason.message.includes("Port Not Open"))
	) {
		// Rate-limit this log to avoid floods during a massive outage
		const now = Date.now();
		if (now - lastUnhandledLogTime > 1000) {
			log.warn(
				`[BackgroundNetworkError] Swallowed known unhandled rejection: ${reason.message}`,
			);
			lastUnhandledLogTime = now;
		}
		return;
	}
	log.error("Unhandled Promise Rejection:", reason);
});

let mainWindow;
let isSequenceActive = false;
let isNetworkEnabled = false;
let activeInterfaceIp = null;
let pollingTimer = null; // setTimeout handle for the self-scheduling polling loop
let isPollingActive = false; // true while the self-scheduling loop is running
let activeDashboard = "";
let outputStateCache = {}; // Replaces desiredStateCache
let latestIndicatorState = {}; // Real-time cache for 1 Hz recording snapshots
let activeRecordingSession = null; // Holds active 1 Hz recording session state
let isShuttingDown = false; // Guards shutdown sequences

// Startup session runtime state (see plans/startup-session-setup-ux.md)
const SESSION_MODES = {
	UNCONFIGURED: "unconfigured",
	CONFIGURED: "configured",
	BENCH: "bench-mode",
};
let sessionMode = SESSION_MODES.UNCONFIGURED;
let activeSession = null; // Confirmed SessionConfig (only when sessionMode === CONFIGURED)
// Deterministic in-memory session for E2E specs (MPCS_TEST_AUTO_SESSION=1). Never persisted.
const AUTO_SESSION_SEED = {
	hardware_version: "v3",
	loco_type: "WAG-5",
	aux_converter: "ARNO",
	dbr_type: "Roof-Mounted",
	mpcs_serial_number: "TEST-MPCS-001",
	loco_number: "TEST-LOCO-001",
	tested_by: "E2E Operator",
	tester_id: "E2E-01",
	updated_at: null,
};

// --- Generic Interlocking Engine runtime state (plan §6.1) ---
const interlockEngine = new InterlockEngine();
// Runtime toggle state (Manual Dashboard ONLY)
const interlockConfig = {
	iToIEnabled: true, // Defaults ON for E2E backward compatibility (#btn-manual-interlock)
	oToIEnabled: false, // Defaults OFF for operator safety until explicitly enabled
};
let _interlockRulesCache = null; // Invalidated on any interlock:* mutation IPC
let lastRunDebugFreeze = false; // Debug Freeze flag of the most recent sequence run
const SEQUENCE_TEARDOWN_SETTLE_MS = 500; // post-teardown holdoff before O->I resumes
const FAST_POLL_MS = 150; // O->I cadence (manual dashboard only)
const NORMAL_POLL_MS = 500; // idle cadence
const SEQUENCE_POLL_MS = 100; // sequence cadence

function sendToRenderer(channel, data) {
	if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
		mainWindow.webContents.send(channel, data);
	}
}

/** Shared SEQUENCE_ACTIVE guard for manual write / interlock IPC handlers (plan §6.5). */
function rejectIfSequenceActive(channel) {
	if (!isSequenceActive) return null;
	log.warn(`[IPC] ${channel} rejected — automated sequence is active`);
	return {
		success: false,
		code: "SEQUENCE_ACTIVE",
		error: "Manual controls are locked while an automated sequence is running.",
	};
}

/** Plan §6.1: matches renderer getActiveManualHardwareVersion(). */
function getActiveHardwareVersion() {
	if (
		sessionMode === SESSION_MODES.CONFIGURED &&
		activeSession &&
		(activeSession.hardware_version === "v2" ||
			activeSession.hardware_version === "v3")
	) {
		return activeSession.hardware_version;
	}
	return "v3";
}

function invalidateInterlockRulesCache() {
	_interlockRulesCache = null;
}

async function getCachedInterlockRules() {
	if (!_interlockRulesCache) {
		_interlockRulesCache = await db.listInterlockRules();
	}
	return _interlockRulesCache;
}

// Sequence Engine Initialization
const sequenceRegistry = new SequenceRegistry(
	path.join(__dirname, "sequences"),
);
sequenceRegistry.loadAll();

const sequenceRunner = new SequenceRunner({
	directWrite: async ({ ip, port, fc, address, value, unitId, encoding }) => {
		try {
			await modbusManager.enqueueHighPriority(ip, port, async (client) => {
				if (unitId) client.setID(unitId);
				if (fc === "writeCoil") {
					await client.writeCoil(address, !!value);
				} else if (fc === "writeRegister") {
					await client.writeRegister(address, parseInt(value));
				} else if (fc === "writeRegisters") {
					const regs = floatToRegisters(parseFloat(value), encoding || "CDAB");
					await client.writeRegisters(address, regs);
				} else {
					throw new Error(`Unknown fc: "${fc}"`);
				}
			});
			return { success: true };
		} catch (err) {
			log.error(`[SequenceRunner DirectWrite] ${err.message}`);
			return { success: false, error: err.message };
		}
	},
	getDeviceIp: async (devId) => {
		try {
			const devices = await db.getDevices();
			const dev = devices.find(
				(d) => d.id === devId || d.display_name === `Device ${devId}`,
			);
			return dev ? { ...dev, port: dev.port || 502 } : null;
		} catch (e) {
			return null;
		}
	},
	latestIndicatorState,
	emitToRenderer: (channel, data) => {
		// Debug Freeze on failure: auto-disable O->I so frozen hardware state is never mutated (plan §6.2)
		if (
			channel === "sequence:finished" &&
			data &&
			data.status === "FAIL" &&
			lastRunDebugFreeze &&
			interlockConfig.oToIEnabled
		) {
			interlockConfig.oToIEnabled = false;
			log.warn(
				"[Interlock] O->I auto-disabled: sequence ended in Debug Freeze failure.",
			);
			sendToRenderer("interlock:config-updated", {
				iToIEnabled: interlockConfig.iToIEnabled,
				oToIEnabled: false,
				reason: "DEBUG_FREEZE_FAILURE",
			});
		}
		sendToRenderer(channel, data);
	},
	onSequenceStateChange: (isActive) => {
		const wasActive = isSequenceActive;
		isSequenceActive = isActive;
		log.info(`[Main] isSequenceActive updated to: ${isActive}`);
		if (!wasActive && isActive) {
			log.info("[Interlock] O->I hard-suspended for automated sequence.");
		} else if (wasActive && !isActive) {
			// true -> false: discard pre-teardown baseline + 500 ms settle holdoff (plan §6.2)
			interlockEngine.resetBaseline(SEQUENCE_TEARDOWN_SETTLE_MS);
		}
	},
	resetAllDesiredStates: async () => {
		await db.resetAllDesiredStates();
		for (const guiId of Object.keys(outputStateCache)) {
			outputStateCache[guiId] = {
				setpoint: 0,
				confirmationState: "SYNCED",
			};
		}
	},
});

async function performGracefulShutdown(reason) {
	if (isShuttingDown) return;
	isShuttingDown = true;
	log.info(`[Main] Performing graceful shutdown (${reason})...`);
	if (activeRecordingSession) {
		clearInterval(activeRecordingSession.timer);
		activeRecordingSession = null;
	}
	stopPollingLoop();
	await modbusManager.shutdownAll(reason);
	log.info(`[Main] Graceful shutdown complete.`);
}

// Handle configuration writes ONLY after connection is proven LIVE
modbusManager.on("live", async ({ ip, port }) => {
	try {
		const devices = await db.getDevices();
		const dev = devices.find((d) => d.ip === ip && d.port === port);
		if (!dev) return;
		// Fresh board: first poll after reconnect re-establishes O->I baseline (plan §6.2)
		interlockEngine.clearDeviceBaseline(dev.id);

		if (activeInterfaceIp) {
			const parts = activeInterfaceIp.split(".").map(Number);
			if (parts.length === 4 && !parts.some(isNaN)) {
				await modbusManager.enqueueHighPriority(ip, port, async (client) => {
					client.setID(dev.id); // FIX: Ensure writes go to correct Unit ID
					const reg1 = (parts[2] << 8) | parts[3];
					const reg2 = (parts[0] << 8) | parts[1];
					await client.writeRegisters(305, [reg1, reg2]);
					await client.writeCoil(31, true);
				});
				log.info(
					`[Main] Wrote SNTP server IP (${activeInterfaceIp}) to device ${dev.id} [Unit ${dev.id}]`,
				);
			}
		}

		if (dev.id === 3 || dev.id === 4) {
			log.info(
				`[Main] Device ${dev.id} (${ip}:${port}) is LIVE. Writing configuration data...`,
			);
			await modbusManager.enqueueHighPriority(ip, port, async (client) => {
				client.setID(dev.id); // FIX: Ensure writes go to correct Unit ID
				await client.writeRegister(1, 65535);
			});
			log.info(
				`[Main] Configuration data written successfully to device ${dev.id}`,
			);
		}
	} catch (err) {
		log.error(
			`[Main] Failed to write configuration data to device at ${ip}:${port}: ${err.message}`,
		);
	}
});

const CONFIRMATION_GRACE_MS = 1500; // 3 polls

/* ── Generic Interlocking Engine: ADR 0001 3-way sync helper (plan §6.4) ── */
async function applyInterlockWrites(writes, meta = {}) {
	const source = meta.source || "UNKNOWN";
	if (isSequenceActive) {
		return {
			success: false,
			code: "SEQUENCE_ACTIVE",
			applied: [],
			failed: [],
			offline: [],
		};
	}
	if (!Array.isArray(writes) || writes.length === 0) {
		return { success: true, applied: [], failed: [], offline: [] };
	}

	// 1. Device filtering: offline boards are never written, cached, or persisted.
	const devices = await db.getDevices();
	const devById = new Map(devices.map((d) => [d.id, d]));
	const eligible = [];
	const offline = [];
	for (const w of writes) {
		const dev = devById.get(w.devId);
		const conn =
			dev && dev.ip && dev.port
				? modbusManager.connections.get(`${dev.ip}:${dev.port}`)
				: null;
		if (dev && conn && conn.isConnected && conn.client && conn.client.isOpen) {
			eligible.push({ ...w, dev });
		} else {
			offline.push({ tag: w.tag, guiId: w.guiId, devId: w.devId });
		}
	}
	if (offline.length > 0) {
		log.warn(
			`[Interlock] ${source} skipped offline target(s): ${offline.map((o) => `${o.tag} (Device ${o.devId})`).join(", ")}`,
		);
	}
	if (eligible.length === 0) {
		return { success: true, applied: [], failed: [], offline };
	}

	// 2. Capture prior setpoints and mark PENDING BEFORE any hardware write (ADR 0001).
	const prevSetpoints = new Map();
	for (const w of eligible) {
		if (!outputStateCache[w.guiId]) outputStateCache[w.guiId] = {};
		const st = outputStateCache[w.guiId];
		prevSetpoints.set(w.guiId, st.setpoint ?? 0);
		st.setpoint = w.value;
		st.confirmationState = "PENDING";
		st.pendingUntil = Date.now() + CONFIRMATION_GRACE_MS;
		st.consecutiveFails = 0;
	}

	let applied = [];
	let failed = [];
	try {
		const dbRes = await db.setDesiredStatesBatch(
			eligible.map((w) => ({ guiId: w.guiId, value: w.value })),
		);
		if (dbRes && dbRes.success === false) {
			throw new Error(dbRes.error || "SQLite persistence failed");
		}
	} catch (err) {
		log.error(`[Interlock] ${source} persistence failed: ${err.message}`);
		failed = eligible.map((w) => ({ ...w, error: err.message }));
	}

	// 3. Hardware writes: parallel across boards, sequential within a board.
	if (failed.length === 0) {
		const byDevice = new Map();
		for (const w of eligible) {
			if (!byDevice.has(w.devId)) byDevice.set(w.devId, []);
			byDevice.get(w.devId).push(w);
		}
		await Promise.all(
			[...byDevice.values()].map(async (list) => {
				for (const w of list) {
					try {
						await modbusManager.enqueueHighPriority(
							w.dev.ip,
							w.dev.port,
							async (client) => {
								client.setID(w.dev.id);
								await client.writeCoil(w.addr, !!w.value);
							},
						);
						applied.push(w);
					} catch (err) {
						failed.push({ ...w, error: err.message });
					}
				}
			}),
		);
	}

	// 4. Rollback failed pins in outputStateCache and SQLite.
	if (failed.length > 0) {
		for (const f of failed) {
			const st = outputStateCache[f.guiId];
			if (st) {
				st.setpoint = prevSetpoints.get(f.guiId) ?? 0;
				st.pendingUntil = Date.now() + CONFIRMATION_GRACE_MS;
			}
		}
		try {
			await db.setDesiredStatesBatch(
				failed.map((f) => ({
					guiId: f.guiId,
					value: prevSetpoints.get(f.guiId) ?? 0,
				})),
			);
		} catch (err) {
			log.error(`[Interlock] ${source} rollback persistence failed: ${err.message}`);
		}
		log.warn(
			`[Interlock] ${source} rolled back ${failed.length} pin(s): ${failed.map((f) => `${f.tag} (${f.error})`).join(", ")}`,
		);
	}

	// 5. Broadcast applied writes to the renderer.
	if (applied.length > 0) {
		sendToRenderer("manual:setpoints-updated", {
			source,
			updates: applied.map((w) => ({
				guiId: w.guiId,
				tag: w.tag,
				value: w.value,
				triggeredByRuleIds: w.triggeredByRuleIds,
			})),
		});
		log.info(
			`[Interlock] ${source} applied ${applied.length} write(s): ${applied.map((w) => `${w.tag}=${w.value}`).join(", ")}`,
		);
	}

	return {
		success: failed.length === 0,
		applied: applied.map((w) => ({
			guiId: w.guiId,
			tag: w.tag,
			value: w.value,
			triggeredByRuleIds: w.triggeredByRuleIds,
		})),
		failed: failed.map((f) => ({
			guiId: f.guiId,
			tag: f.tag,
			value: f.value,
			error: f.error,
		})),
		offline,
	};
}

/** O_TO_I evaluation over the di-* snapshot of one poll tick (plan §6.3). */
async function runOutputInterlocks(updates) {
	const diSnapshot = {};
	for (const u of updates) {
		if (typeof u.guiId === "string" && u.guiId.startsWith("di-")) {
			diSnapshot[u.guiId] = u.processValue ? 1 : 0;
		}
	}
	if (Object.keys(diSnapshot).length === 0) return;

	const rules = await getCachedInterlockRules();
	const evalRes = interlockEngine.evaluateOutputEdges(
		diSnapshot,
		rules,
		getActiveHardwareVersion(),
		{ expandIToI: interlockConfig.iToIEnabled },
	);
	for (const c of evalRes.conflicts) {
		log.warn(
			`[Interlock] conflict on ${c.tag}: kept ${c.keptValue}, dropped ${c.droppedValue} (rules ${c.winningRuleIds.join(",")} over ${c.droppedRuleIds.join(",")})`,
		);
	}
	if (evalRes.writes.length === 0) return;
	// Re-check: sequence may have started while rules were loading.
	if (isSequenceActive) return;
	await applyInterlockWrites(evalRes.writes, {
		source: "O_TO_I",
		edges: evalRes.edges,
	});
}

/** I_TO_I evaluation for one manual switch toggle (plan §6.6 interlock:triggerInput). */
async function triggerInputInterlockEvaluation(payload) {
	const { guiId, tag, value, hardwareVersion } = payload || {};
	const empty = { success: true, applied: [], failed: [], offline: [] };
	if (!interlockConfig.iToIEnabled) return empty;
	try {
		const rules = await getCachedInterlockRules();
		const hw =
			hardwareVersion === "v2" || hardwareVersion === "v3"
				? hardwareVersion
				: getActiveHardwareVersion();
		const evalRes = interlockEngine.evaluateInputChange(
			guiId || tag,
			value ? 1 : 0,
			rules,
			hw,
		);
		for (const c of evalRes.conflicts) {
			log.warn(
				`[Interlock] I->I conflict on ${c.tag}: kept ${c.keptValue}, dropped ${c.droppedValue}`,
			);
		}
		if (evalRes.writes.length === 0) return empty;
		return await applyInterlockWrites(evalRes.writes, { source: "I_TO_I" });
	} catch (err) {
		log.error(`[Interlock] triggerInput failed: ${err.message}`);
		return { success: false, error: err.message, applied: [], failed: [], offline: [] };
	}
}

async function buildInterlockConfigPayload() {
	const rules = await getCachedInterlockRules();
	const hw = getActiveHardwareVersion();
	const active = rules.filter(
		(r) =>
			r.enabled && (r.hardware_version === "all" || r.hardware_version === hw),
	);
	return {
		iToIEnabled: interlockConfig.iToIEnabled,
		oToIEnabled: interlockConfig.oToIEnabled,
		activeHardwareVersion: hw,
		activeRuleCounts: {
			iToI: active.filter((r) => r.rule_type === "I_TO_I").length,
			oToI: active.filter((r) => r.rule_type === "O_TO_I").length,
		},
	};
}
const MAX_CONSECUTIVE_FAILS = 3;

ipcMain.on("app:setActiveDashboard", (event, tabName) => {
	log.info(`[IPC Main] Active dashboard set to: ${tabName}`);
	activeDashboard = tabName;
});

/*
 * In-memory cache for mapped signals.
 * Invalidated whenever a signal mapping mutation IPC is handled.
 */
let _signalCache = null;
let _signalCacheTime = 0;
const SIGNAL_CACHE_TTL_MS = 2000; // re-fetch from DB at most every 2 s

function invalidateSignalCache() {
	_signalCache = null;
	_signalCacheTime = 0;
	log.info("[Cache] signal cache invalidated");
}

async function getCachedSignals() {
	const now = Date.now();
	if (_signalCache && now - _signalCacheTime < SIGNAL_CACHE_TTL_MS) {
		return _signalCache;
	}
	_signalCache = await db.getMappedSignals();
	_signalCacheTime = now;
	log.info(`[Cache] signal cache refreshed — ${_signalCache.length} signal(s)`);
	return _signalCache;
}

/*
 * Self-scheduling polling loop — replaces setInterval.
 *
 * The next tick is only scheduled AFTER the current tick's Promise.all resolves,
 * making it structurally impossible for two ticks to overlap.  This eliminates
 * the isTickRunning guard and the UI-blackout problem it caused.
 *
 * Cadence: next tick fires max(0, 500 - tickDuration) ms after the current tick
 * completes, maintaining a ~500 ms wall-clock cadence under normal conditions.
 * Under slow/timing-out devices the cadence degrades gracefully (no blackout).
 */
function startPollingLoop() {
	if (isPollingActive) {
		log.warn(
			"[Polling] startPollingLoop called but already active — ignoring duplicate start",
		);
		return;
	}
	isPollingActive = true;
	log.info("[Polling] startPollingLoop: starting self-scheduling loop");
	scheduleTick();
}

function stopPollingLoop() {
	isPollingActive = false;
	if (pollingTimer) {
		clearTimeout(pollingTimer);
		pollingTimer = null;
	}
	log.info("[Polling] stopPollingLoop: loop stopped");
}

async function scheduleTick() {
	if (!isPollingActive) return;

	// Skip conditions — reschedule immediately rather than returning
	if (!isNetworkEnabled) {
		pollingTimer = setTimeout(scheduleTick, 500);
		return;
	}

	const tickStart = Date.now();
	/*
	 * Fresh updates array per tick — never shared between ticks since the next
	 * tick cannot start until this one's await Promise.all resolves.
	 */
	const updates = [];

	try {
		/*
		 * Static polling plan — Manual Dashboard v2.
		 *
		 * Per device (all 8):
		 *   readCoils(0, 24)
		 *     offsets  0–15 → digital outputs  do-{d}-0  .. do-{d}-15
		 *     offsets 16–23 → digital inputs   di-{d}-16 .. di-{d}-23
		 *
		 * Devices 1–4:
		 *   readHoldingRegisters(0, 1)
		 *     offset 0 → ao-{d}-0  (PWM0 duty, uint16)
		 *
		 * Devices 1–4:
		 *   readInputRegisters(4, 4)
		 *     offsets 0+1 → ai-{d}-4   (ADC0 calibrated, float32 CDAB)
		 *     offsets 2+3 → ai-{d}-6   (ADC1 calibrated, float32 CDAB)
		 */
		const activeDevices = await db.getDevices();
		const promises = activeDevices
			.filter((d) => d.ip && d.port)
			.map((dev) =>
				(async () => {
					const key = `${dev.ip}:${dev.port}`;
					const conn = modbusManager.connections.get(key);
					if (
						!conn ||
						!conn.isConnected ||
						!conn.client ||
						!conn.client.isOpen
					) {
						// Defense-in-depth: drop stale O->I baseline for an offline board (plan §6.2)
						interlockEngine.clearDeviceBaseline(dev.id);
						log.warn(`[Polling] ${key}: skipping — not connected`);
						return;
					}

					const unitId = dev.id;

					// ---- HEARTBEAT LOGIC ----
					// When not on the manual dashboard or sequence dashboard, just send a minimal read to keep the socket alive
					if (
						activeDashboard !== "manual-dashboard-v2" &&
						activeDashboard !== "sequence-dashboard" &&
						!isSequenceActive
					) {
						try {
							await modbusManager.enqueue(dev.ip, dev.port, async (client) => {
								client.setID(unitId);
								// Read Input Register 100 (Major Version) as a heartbeat
								await client.readInputRegisters(100, 1);
							});
						} catch (err) {
							log.error(`[Heartbeat] ${key}: Failed - ${err.message}`);
						}
						return; // Exit this device's tick early
					}
					// -------------------------

					/* ── Coils (0–23): digital outputs + digital input mirrors ── */
					let pendingCorrections = [];
					try {
						await modbusManager.enqueue(dev.ip, dev.port, async (client) => {
							client.setID(unitId);
							const t0 = Date.now();
							const res = await client.readCoils(0, 24);
							log.info(
								`[Polling] ${key}: readCoils(0,24) OK in ${Date.now() - t0} ms ${res.data}`,
							);
							for (let i = 0; i < 16; i++) {
								const guiId = `do-${dev.id}-${i}`;
								const processValue = res.data[i] ? 1 : 0;

								const state = outputStateCache[guiId] || {
									setpoint: 0,
									confirmationState: "SYNCED",
									consecutiveFails: 0,
								};

								if (processValue === state.setpoint) {
									state.confirmationState = "SYNCED";
									state.pendingUntil = null;
									state.consecutiveFails = 0;
								} else {
									if (state.confirmationState === "FAULT") {
										// Do nothing, already in terminal fault state
									} else if (
										state.confirmationState !== "PENDING" ||
										(state.pendingUntil && Date.now() > state.pendingUntil)
									) {
										state.confirmationState = "MISMATCH";
										if (!isSequenceActive) {
											log.warn(
												`[Polling] MISMATCH on ${guiId}: PV=${processValue} but Setpoint=${state.setpoint}. Re-enforcing.`,
											);
											pendingCorrections.push({
												type: "coil",
												address: i,
												value: !!state.setpoint,
												guiId,
											});
										}
									}
								}
								outputStateCache[guiId] = state;
								updates.push({
									guiId,
									processValue,
									confirmationState: state.confirmationState,
								});
							}
							for (let i = 16; i < 24; i++) {
								updates.push({
									guiId: `di-${dev.id}-${i}`,
									processValue: res.data[i] ? 1 : 0,
								});
							}
						});
					} catch (e) {
						log.error(`[Polling] ${key}: readCoils FAILED — ${e.message}`);
					}

					/* ── PWM duty cycles — devices 1–4 ── */
					if (dev.id >= 1 && dev.id <= 4) {
						try {
							await modbusManager.enqueue(dev.ip, dev.port, async (client) => {
								client.setID(unitId);
								const t0 = Date.now();
								const res = await client.readHoldingRegisters(0, 1);
								log.info(
									`[Polling] ${key}: readHoldingRegisters(0,1) OK in ${Date.now() - t0} ms`,
								);
								const guiId = `ao-${dev.id}-0`;
								const processValue = res.data[0];
								const state = outputStateCache[guiId] || {
									setpoint: 0,
									confirmationState: "SYNCED",
									consecutiveFails: 0,
								};

								if (processValue === state.setpoint) {
									state.confirmationState = "SYNCED";
									state.pendingUntil = null;
									state.consecutiveFails = 0;
								} else {
									if (state.confirmationState === "FAULT") {
										// Do nothing
									} else if (
										state.confirmationState !== "PENDING" ||
										(state.pendingUntil && Date.now() > state.pendingUntil)
									) {
										state.confirmationState = "MISMATCH";
										if (!isSequenceActive) {
											log.warn(
												`[Polling] MISMATCH on ${guiId}: PV=${processValue} but Setpoint=${state.setpoint}. Re-enforcing.`,
											);
											pendingCorrections.push({
												type: "register",
												address: 0,
												value: parseInt(state.setpoint),
												guiId,
											});
										}
									}
								}
								outputStateCache[guiId] = state;
								updates.push({
									guiId,
									processValue,
									confirmationState: state.confirmationState,
								});
							});
						} catch (e) {
							log.error(
								`[Polling] ${key}: readHoldingRegisters FAILED — ${e.message}`,
							);
						}
					}

					// Enqueue all corrections sequentially AFTER the reads have fully completed
					for (const c of pendingCorrections) {
						try {
							await modbusManager.enqueueHighPriority(
								dev.ip,
								dev.port,
								async (client) => {
									client.setID(unitId);
									if (c.type === "coil") {
										await client.writeCoil(c.address, c.value);
									} else {
										await client.writeRegister(c.address, c.value);
									}
								},
							);
						} catch (e) {
							log.error(
								`[Polling] Mismatch correction failed for ${c.guiId}:`,
								e,
							);
							const state = outputStateCache[c.guiId];
							if (state) {
								state.consecutiveFails = (state.consecutiveFails || 0) + 1;
								if (state.consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
									state.confirmationState = "FAULT";
									log.error(
										`[Polling] FAULT on ${c.guiId}: write failed ${state.consecutiveFails} times. Disabling further writes.`,
									);
								}
							}
						}
					}

					/* ── Input registers (4–7): ADC calibrated floats — devices 1 to 4 ── */
					if (dev.id >= 1 && dev.id <= 4) {
						try {
							await modbusManager.enqueue(dev.ip, dev.port, async (client) => {
								client.setID(unitId);
								const t0 = Date.now();
								const res = await client.readInputRegisters(4, 8);
								log.info(
									`[Polling] ${key}: readInputRegisters(4,4) OK in ${Date.now() - t0} ms`,
								);
								updates.push({
									guiId: `ai-${dev.id}-4`,
									processValue: registersToFloat(
										[res.data[0], res.data[1]],
										"CDAB",
									),
								});
								updates.push({
									guiId: `ai-${dev.id}-6`,
									processValue: registersToFloat(
										[res.data[4], res.data[5]],
										"CDAB",
									),
								});
							});
						} catch (e) {
							log.error(
								`[Polling] ${key}: readInputRegisters FAILED — ${e.message}`,
							);
						}
					}
				})(),
			);

		await Promise.all(promises);
		log.info(
			`[Polling] tick complete — ${updates.length} update(s) in ${Date.now() - tickStart} ms`,
		);

		// Cache updates for 1 Hz recording snapshots
		updates.forEach((u) => {
			latestIndicatorState[u.guiId] = {
				processValue: u.processValue,
				confirmationState: u.confirmationState,
				updatedAt: Date.now(),
			};
		});

		// O->I evaluation (plan §6.3): hard-suspended during sequences; manual dashboard only
		if (
			!isSequenceActive &&
			interlockConfig.oToIEnabled &&
			activeDashboard === "manual-dashboard-v2" &&
			updates.length > 0
		) {
			try {
				await runOutputInterlocks(updates);
			} catch (err) {
				log.error(`[Interlock] O_TO_I evaluation failed: ${err.message}`);
			}
		}

		if (
			mainWindow &&
			!mainWindow.isDestroyed() &&
			mainWindow.webContents &&
			updates.length > 0
		) {
			mainWindow.webContents.send("state-update", updates);
		}
	} catch (e) {
		log.error(
			`[Polling] unhandled error in tick after ${Date.now() - tickStart} ms:`,
			e,
		);
	} finally {
		/*
		 * Schedule the next tick only after this one fully completes.
		 * Maintain dynamic cadence: 100 ms during active sequence runs, 500 ms idle.
		 */
		if (isPollingActive) {
			const elapsed = Date.now() - tickStart;
			const targetCadence = isSequenceActive
				? SEQUENCE_POLL_MS
				: interlockConfig.oToIEnabled &&
						activeDashboard === "manual-dashboard-v2"
					? FAST_POLL_MS
					: NORMAL_POLL_MS;
			const delay = Math.max(0, targetCadence - elapsed);
			pollingTimer = setTimeout(scheduleTick, delay);
		}
	}
}

function createWindow() {
	const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
	let iconPath = path.join(__dirname, "..", "assets", iconFile);
	if (!fs.existsSync(iconPath)) {
		iconPath = path.join(__dirname, "..", "assets", "icon.png");
	}
	mainWindow = new BrowserWindow({
		title: "MPCS Testbench Dashboard",
		width: 1200,
		height: 800,
		minWidth: 800,
		minHeight: 600,
		icon: iconPath,
		autoHideMenuBar: true,
		webPreferences: {
			preload: path.join(__dirname, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
		},
	});

	Menu.setApplicationMenu(null);
	mainWindow.setMenuBarVisibility(false);

	mainWindow.webContents.on("render-process-gone", async (event, details) => {
		log.error(
			`[Main] Render process gone! Reason: ${details.reason}. Performing safety shutdown of sockets.`,
		);
		await performGracefulShutdown(`render-gone-${details.reason}`);
		// Optionally relaunch or leave dead depending on factory vs dev needs.
	});

	mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
}

/*
 * Event-driven network status broadcast (C6).
 * ModbusManager emits 'statusChanged' whenever a device connects, disconnects,
 * or completes a reconnect attempt.  We push the update to the renderer
 * immediately — no polling, no 1 Hz setInterval, no log spam.
 */
modbusManager.on("statusChanged", (statuses) => {
	if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
		mainWindow.webContents.send("network-update", statuses);
	}
	// Drop stale O->I baseline for any board that is no longer LIVE (plan §6.2)
	for (const s of statuses || []) {
		if (s && s.state !== "LIVE" && s.unitId !== undefined) {
			interlockEngine.clearDeviceBaseline(s.unitId);
		}
	}
});

// Test-only isolation: when MPCS_TEST_USER_DATA is set, redirect userData to that
// directory (must be called before app ready) and skip seed-DB copying so E2E specs
// start from a deterministic, empty session state. Never set in production.
const TEST_USER_DATA_DIR = process.env.MPCS_TEST_USER_DATA || null;
if (TEST_USER_DATA_DIR) {
	fs.mkdirSync(TEST_USER_DATA_DIR, { recursive: true });
	app.setPath("userData", TEST_USER_DATA_DIR);
}

app.whenReady().then(async () => {
	const dbPath = path.join(app.getPath("userData"), "database.sqlite");
	// Copy seed database on fresh install (skipped for isolated test userData)
	if (!TEST_USER_DATA_DIR && !fs.existsSync(dbPath)) {
		const seedDbPath = app.isPackaged
			? path.join(process.resourcesPath, "assets", "seed.db")
			: path.join(__dirname, "..", "assets", "seed.db");

		try {
			if (fs.existsSync(seedDbPath)) {
				fs.copyFileSync(seedDbPath, dbPath);
				log.info("Seed database copied successfully to " + dbPath);
			} else {
				log.warn("Seed database not found at " + seedDbPath);
			}
		} catch (err) {
			log.error("Failed to copy seed database", err);
		}
	}

	try {
		await db.initDatabase(dbPath);
	} catch (error) {
		log.error("Database initialization failed", error);
	}

	if (process.env.MPCS_TEST_AUTO_SESSION === "1") {
		activeSession = { ...AUTO_SESSION_SEED };
		sessionMode = SESSION_MODES.CONFIGURED;
		log.info("[Session] MPCS_TEST_AUTO_SESSION=1 — seeded in-memory test session");
	}

	// Initialize the setpoints from the database
	try {
		const initialSetpoints = await db.getDesiredStates();
		for (const [guiId, setpoint] of Object.entries(initialSetpoints)) {
			outputStateCache[guiId] = {
				setpoint,
				confirmationState: "SYNCED",
				pendingUntil: null,
			};
		}
		log.info(
			`[App] Initialized outputStateCache with ${Object.keys(outputStateCache).length} items`,
		);
	} catch (e) {
		log.error("Failed to fetch initial setpoints", e);
	}

	createWindow();
	startPollingLoop();

	app.on("activate", function () {
		if (BrowserWindow.getAllWindows().length === 0) createWindow();
	});
});

app.on("before-quit", async (event) => {
	if (!isShuttingDown) {
		event.preventDefault();
		log.info("[Main] before-quit event caught, beginning shutdown sequence...");
		await performGracefulShutdown("before-quit");
		db.closeDatabase();
		app.quit();
	}
});

app.on("window-all-closed", async function () {
	log.info("[Main] window-all-closed event caught.");
	if (!isShuttingDown) {
		await performGracefulShutdown("window-all-closed");
		db.closeDatabase();
		if (process.platform !== "darwin") app.quit();
	}
});

process.on("SIGINT", async () => {
	log.info("[Main] SIGINT received.");
	await performGracefulShutdown("SIGINT");
	db.closeDatabase();
	process.exit(0);
});

process.on("SIGTERM", async () => {
	log.info("[Main] SIGTERM received.");
	await performGracefulShutdown("SIGTERM");
	db.closeDatabase();
	process.exit(0);
});

powerMonitor.on("suspend", async () => {
	log.info("[Main] System suspending. Closing all Modbus connections.");
	await performGracefulShutdown("suspend");
});

powerMonitor.on("resume", async () => {
	log.info("[Main] System resumed. Re-initializing Modbus connections.");
	isShuttingDown = false; // Reset the flag so we can connect again
	if (isNetworkEnabled) {
		// Wait 2s for NICs to settle before trying to connect
		setTimeout(async () => {
			const devices = await db.getDevices();
			modbusManager
				.initDevices(devices)
				.catch((e) => log.error("[Main] Resume initDevices failed:", e));
			startPollingLoop();
		}, 2000);
	}
});

// --- High Level IPC Handlers ---

ipcMain.handle("system:getAppVersion", () => {
	return app.getVersion();
});

ipcMain.handle("system:openExternal", async (event, url) => {
	log.info(`[IPC] system:openExternal — requested url: ${url}`);
	try {
		if (!url || typeof url !== "string") {
			return { success: false, error: "Invalid URL" };
		}
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			log.warn(
				`[IPC] system:openExternal — blocked non-HTTP protocol: ${parsed.protocol}`,
			);
			return { success: false, error: `Invalid protocol: ${parsed.protocol}` };
		}
		await shell.openExternal(url);
		return { success: true };
	} catch (err) {
		log.error(`[IPC] system:openExternal — failed to open URL: ${err.message}`);
		return { success: false, error: err.message };
	}
});

ipcMain.handle("system:getNetworkInterfaces", () => {
	const interfaces = os.networkInterfaces();
	const result = [];
	for (const name of Object.keys(interfaces)) {
		for (const iface of interfaces[name]) {
			if (iface.family === "IPv4" && !iface.internal) {
				result.push({ name, address: iface.address });
			}
		}
	}
	return result;
});

// Modbus interactions
ipcMain.handle(
	"modbus:connectAll",
	async (event, interfaceIp, options = {}) => {
		const isCustomIp = Boolean(options && options.isCustom);
		log.info(
			`[IPC] modbus:connectAll — user requested connect all using interface ${interfaceIp} (isCustom=${isCustomIp})`,
		);

		if (!interfaceIp) {
			log.error("[IPC] modbus:connectAll — No interface IP provided");
			return { success: false, error: "No network interface selected." };
		}

		activeInterfaceIp = interfaceIp;

		try {
			const dbDevices = await db.getDevices();
			const candidatePorts = dbDevices
				.filter((d) => d.ip === interfaceIp && d.port)
				.map((d) => ({
					id: d.id - 1,
					port: parseInt(d.port, 10),
					name: d.display_name,
				}));

			const discovery = new ModbusDiscovery(interfaceIp, {
				isCustomIp,
				candidatePorts,
			});

			// Forward found devices to the renderer so the UI updates live
			discovery.on("device-found", (device) => {
				if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
					mainWindow.webContents.send("discovery:device-found", device);
				}
			});

			// Run discovery for 3 seconds (or direct TCP port probe for loopback/custom IPs)
			const discoveredDevices = await discovery.startDiscovery(3000);
			log.info(
				`[IPC] modbus:connectAll — Discovery finished, found ${discoveredDevices.length} devices.`,
			);

			if (discoveredDevices.length === 0) {
				return {
					success: false,
					error: "No Modbus devices found on the selected network.",
				};
			}

			// Update database with discovery results
			for (const dev of dbDevices) {
				// Match DB id (1-8) with extracted Modbus id (0-7) + 1
				const found = discoveredDevices.find((d) => d.id + 1 === dev.id);
				if (found) {
					// Cleanly disconnect old endpoint if IP or port changed
					if (
						dev.ip &&
						dev.port &&
						(dev.ip !== found.ip || Number(dev.port) !== Number(found.port))
					) {
						await modbusManager
							.disconnect(dev.ip, dev.port)
							.catch((e) =>
								log.error(
									`[IPC] modbus:connectAll — error disconnecting previous endpoint ${dev.ip}:${dev.port} for device ${dev.id}: ${e.message}`,
								),
							);
					}
					// Device discovered, update its IP and port
					dev.ip = found.ip;
					dev.port = found.port;
					await db.updateDevice(dev);
					log.info(
						`[IPC] modbus:connectAll — Updated device ${dev.id} with discovered IP ${dev.ip}:${dev.port}`,
					);
				} else {
					// Device not discovered, clear its IP to prevent zombie retries
					if (dev.ip || dev.port) {
						log.warn(
							`[IPC] modbus:connectAll — Device ${dev.id} not found in discovery. Clearing its IP and disconnecting.`,
						);
						// First disconnect the old IP cleanly if it exists
						if (dev.ip && dev.port) {
							await modbusManager
								.disconnect(dev.ip, dev.port)
								.catch((e) =>
									log.error(
										`[IPC] modbus:connectAll — error disconnecting offline device ${dev.id}: ${e.message}`,
									),
								);
						}
						dev.ip = null;
						dev.port = null;
						await db.updateDevice(dev);
					}
				}
			}

			// Ensure any discovered device ID missing from device_registry is added
			for (const found of discoveredDevices) {
				const targetId = found.id + 1;
				if (!dbDevices.some((dev) => dev.id === targetId)) {
					await db.addDevice({
						id: targetId,
						display_name: `Controller ${targetId}`,
						ip: found.ip,
						port: found.port,
						key1: 0x5555,
						key2: 0xdddd,
					});
					log.info(
						`[IPC] modbus:connectAll — Registered newly discovered device ${targetId} at ${found.ip}:${found.port}`,
					);
				}
			}

			// Get the updated list of devices
			const updatedDevices = await db.getDevices();

			// Kick off connection initialization asynchronously in the background.
			modbusManager
				.initDevices(updatedDevices)
				.catch((e) =>
					log.error("[IPC] modbus:connectAll — initDevices failed:", e),
				);

			isNetworkEnabled = true;
			log.info(
				"[IPC] modbus:connectAll — isNetworkEnabled set to true, polling loop will now execute ticks",
			);

			return { success: true };
		} catch (e) {
			log.error("[IPC] modbus:connectAll — Discovery or Connection failed:", e);
			return { success: false, error: `Discovery failed: ${e.message}` };
		}
	},
);

ipcMain.handle("modbus:disconnectAll", async () => {
	log.info("[IPC] modbus:disconnectAll — user requested disconnect all");
	isNetworkEnabled = false;
	log.info(
		"[IPC] modbus:disconnectAll — isNetworkEnabled set to false, polling ticks will be skipped",
	);
	const devices = await db.getDevices();

	/*
	 * Disconnect all devices in parallel so a single slow or unresponsive device
	 * does not block the teardown of all others.  Each disconnect is wrapped in
	 * its own catch so one failure cannot prevent the remaining devices from
	 * being disconnected.
	 */
	await Promise.all(
		devices
			.filter((dev) => dev.ip && dev.port)
			.map((dev) => {
				log.info(
					`[IPC] modbus:disconnectAll — disconnecting ${dev.ip}:${dev.port}`,
				);
				return modbusManager
					.disconnect(dev.ip, dev.port)
					.catch((e) =>
						log.error(
							`[IPC] modbus:disconnectAll — error disconnecting ${dev.ip}:${dev.port}: ${e.message}`,
						),
					);
			}),
	);

	log.info("[IPC] modbus:disconnectAll — done");
	return { success: true };
});

ipcMain.handle("modbus:refreshConnections", async () => {
	log.info("[IPC] modbus:refreshConnections — user requested refresh");
	const devices = await db.getDevices();

	// Find devices that are currently disconnected and force an immediate reconnect attempt
	const offlineDevices = devices.filter((d) => {
		const key = `${d.ip}:${d.port}`;
		const obj = modbusManager.connections.get(key);
		return !obj || !obj.isConnected || !obj.client || !obj.client.isOpen;
	});

	log.info(
		`[IPC] modbus:refreshConnections — ${offlineDevices.length} offline device(s) found: [${offlineDevices.map((d) => `${d.ip}:${d.port}`).join(", ")}]`,
	);
	if (offlineDevices.length > 0) {
		modbusManager
			.initDevices(offlineDevices)
			.catch((e) =>
				log.error("[IPC] modbus:refreshConnections — initDevices failed:", e),
			);
	}

	return { success: true };
});

ipcMain.handle(
	"modbus:readRegisters",
	async (event, { deviceIp, port, startAddress, length }) => {
		log.info(
			`[IPC] modbus:readRegisters — ${deviceIp}:${port} startAddress=${startAddress} length=${length}`,
		);
		try {
			const t0 = Date.now();
			const res = await modbusManager.enqueue(
				deviceIp,
				port,
				async (client) => {
					const rawAddr = toProtocolAddress(startAddress, "holding");
					log.info(
						`[IPC] modbus:readRegisters — readHoldingRegisters(rawAddr=${rawAddr}, length=${length})`,
					);
					return await client.readHoldingRegisters(rawAddr, parseInt(length));
				},
			);
			log.info(
				`[IPC] modbus:readRegisters — success in ${Date.now() - t0} ms, data=[${res.data.join(",")}]`,
			);
			return { success: true, data: res.data };
		} catch (e) {
			log.error(`[IPC] modbus:readRegisters — FAILED: ${e.message}`);
			return { success: false, error: e.message };
		}
	},
);

ipcMain.handle(
	"modbus:writeRegister",
	async (event, { deviceIp, port, address, value, type }) => {
		log.info(
			`[IPC] modbus:writeRegister — ${deviceIp}:${port} address=${address} type=${type} value=${value}`,
		);
		try {
			const t0 = Date.now();
			/* Use enqueueHighPriority so this write skips the 50 ms pace delay. */
			await modbusManager.enqueueHighPriority(
				deviceIp,
				port,
				async (client) => {
					const rawAddr = toProtocolAddress(address, type);
					log.info(
						`[IPC] modbus:writeRegister — rawAddr=${rawAddr} type=${type}`,
					);
					if (type.includes("coil")) {
						await client.writeCoil(rawAddr, !!value);
						log.info(
							`[IPC] modbus:writeRegister — writeCoil(${rawAddr}, ${!!value}) sent`,
						);
					} else {
						await client.writeRegister(rawAddr, parseInt(value));
						log.info(
							`[IPC] modbus:writeRegister — writeRegister(${rawAddr}, ${parseInt(value)}) sent`,
						);
					}
				},
			);
			log.info(`[IPC] modbus:writeRegister — success in ${Date.now() - t0} ms`);
			return { success: true };
		} catch (e) {
			log.error(`[IPC] modbus:writeRegister — FAILED: ${e.message}`);
			return { success: false, error: e.message };
		}
	},
);

ipcMain.handle(
	"modbus:readRawRegister",
	async (event, { deviceIp, port, address, type }) => {
		log.info(
			`[IPC] modbus:readRawRegister — ${deviceIp}:${port} address=${address} type=${type}`,
		);
		try {
			let val;
			const t0 = Date.now();
			await modbusManager.enqueue(deviceIp, port, async (client) => {
				const rawAddr = toProtocolAddress(address, type);
				log.info(
					`[IPC] modbus:readRawRegister — rawAddr=${rawAddr} type=${type} (data-model address ${address} translated)`,
				);
				if (type.includes("coil")) {
					const res = await client.readCoils(rawAddr, 1);
					val = res.data[0] ? 1 : 0;
					log.info(
						`[IPC] modbus:readRawRegister — readCoils(${rawAddr}) => ${val}`,
					);
				} else if (type.includes("discrete")) {
					const res = await client.readDiscreteInputs(rawAddr, 1);
					val = res.data[0] ? 1 : 0;
					log.info(
						`[IPC] modbus:readRawRegister — readDiscreteInputs(${rawAddr}) => ${val}`,
					);
				} else if (type.includes("input")) {
					const res = await client.readInputRegisters(rawAddr, 1);
					val = res.data[0];
					log.info(
						`[IPC] modbus:readRawRegister — readInputRegisters(${rawAddr}) => ${val}`,
					);
				} else {
					// holding register
					const res = await client.readHoldingRegisters(rawAddr, 1);
					val = res.data[0];
					log.info(
						`[IPC] modbus:readRawRegister — readHoldingRegisters(${rawAddr}) => ${val}`,
					);
				}
			});
			log.info(
				`[IPC] modbus:readRawRegister — success in ${Date.now() - t0} ms, value=${val}`,
			);
			return { success: true, value: val };
		} catch (e) {
			log.error(`[IPC] modbus:readRawRegister — FAILED: ${e.message}`);
			return { success: false, error: e.message };
		}
	},
);

ipcMain.handle("modbus:preemptWrite", async (event, { signal_id, value }) => {
	log.info(`[IPC] modbus:preemptWrite — signal_id=${signal_id} value=${value}`);

	try {
		/* Use cached signals instead of hitting DB on every write. */
		const signals = await getCachedSignals();
		const sig = signals.find((s) => s.id === signal_id);

		if (!sig) {
			log.warn(
				`[IPC] modbus:preemptWrite — signal_id=${signal_id} not found in mapped signals`,
			);
		} else if (!sig.ip || !sig.port || sig.read_register == null) {
			log.warn(
				`[IPC] modbus:preemptWrite — signal "${sig.label}" missing ip/port/read_register — skipping write`,
			);
		} else {
			log.info(
				`[IPC] modbus:preemptWrite — writing ${value} to signal "${sig.label}" at ${sig.ip}:${sig.port} register=${sig.read_register} type=${sig.type} encoding=${sig.encoding}`,
			);
			const t0 = Date.now();
			/* Use enqueueHighPriority so this write skips the 50 ms pace delay. */
			await modbusManager.enqueueHighPriority(
				sig.ip,
				sig.port,
				async (client) => {
					const rawAddr = toProtocolAddress(sig.read_register, sig.type);
					const origAddr = parseInt(sig.read_register);
					const isAnalog = sig.type.startsWith("analog");
					log.info(
						`[IPC] modbus:preemptWrite — rawAddr=${rawAddr} origAddr=${origAddr} isAnalog=${isAnalog}`,
					);

					if (isAnalog) {
						/*
						 * Analog writes always target holding registers regardless of whether
						 * the address is a 5-digit data-model address or a raw protocol address.
						 * Use sig.type to decide, not origAddr numerical thresholds.
						 */
						if (sig.type === "analog-out" || sig.type.includes("holding")) {
							const regs = floatToRegisters(parseFloat(value), sig.encoding);
							log.info(
								`[IPC] modbus:preemptWrite — floatToRegisters(${value}, ${sig.encoding}) => [${regs.join(",")}]`,
							);
							await client.writeRegisters(rawAddr, regs);
							log.info(
								`[IPC] modbus:preemptWrite — writeRegisters(${rawAddr}, [${regs.join(",")}]) sent`,
							);
						} else {
							throw new Error(
								`Cannot write analog value to non-holding register type "${sig.type}"`,
							);
						}
					} else {
						/*
						 * Use sig.type to select writeCoil vs writeRegister.
						 * The old origAddr < 10000 check incorrectly triggered writeCoil for
						 * holding registers configured with raw protocol addresses (e.g. 15).
						 */
						if (sig.type === "digital-out" || sig.type.includes("coil")) {
							await client.writeCoil(rawAddr, !!value);
							log.info(
								`[IPC] modbus:preemptWrite — writeCoil(${rawAddr}, ${!!value}) sent`,
							);
						} else if (
							sig.type.includes("holding") ||
							sig.type === "analog-out"
						) {
							await client.writeRegister(rawAddr, parseInt(value));
							log.info(
								`[IPC] modbus:preemptWrite — writeRegister(${rawAddr}, ${parseInt(value)}) sent`,
							);
						} else {
							throw new Error(
								`Cannot write to read-only signal type "${sig.type}"`,
							);
						}
					}
				},
			);
			log.info(`[IPC] modbus:preemptWrite — success in ${Date.now() - t0} ms`);
		}
		return { success: true };
	} catch (e) {
		log.error(`[IPC] modbus:preemptWrite — FAILED: ${e.message}`);
		return { success: false, error: e.message };
	}
});

/*
 * Direct Modbus write for Manual Dashboard v2.
 * Accepts an explicit { ip, port, fc, address, value, encoding? } payload so
 * the renderer does not need to look up signal metadata from the DB.
 *
 * Supported fc values:
 *   'writeCoil'      → client.writeCoil(address, !!value)
 *   'writeRegister'  → client.writeRegister(address, parseInt(value))
 *   'writeRegisters' → client.writeRegisters(address, floatToRegisters(value, encoding))
 */
ipcMain.handle(
	"modbus:directWrite",
	async (event, { ip, port, fc, address, value, encoding, unitId }) => {
		const rejected = rejectIfSequenceActive("modbus:directWrite");
		if (rejected) return rejected;
		log.info(
			`[IPC] modbus:directWrite — ${ip}:${port} fc=${fc} addr=${address} value=${value} encoding=${encoding || "n/a"} unitId=${unitId || 1}`,
		);
		try {
			const t0 = Date.now();
			await modbusManager.enqueueHighPriority(ip, port, async (client) => {
				if (unitId) client.setID(unitId);
				if (fc === "writeCoil") {
					await client.writeCoil(address, !!value);
					log.info(
						`[IPC] modbus:directWrite — writeCoil(${address}, ${!!value}) sent`,
					);
				} else if (fc === "writeRegister") {
					await client.writeRegister(address, parseInt(value));
					log.info(
						`[IPC] modbus:directWrite — writeRegister(${address}, ${parseInt(value)}) sent`,
					);
				} else if (fc === "writeRegisters") {
					const regs = floatToRegisters(parseFloat(value), encoding || "CDAB");
					await client.writeRegisters(address, regs);
					log.info(
						`[IPC] modbus:directWrite — writeRegisters(${address}, [${regs.join(",")}]) sent`,
					);
				} else {
					throw new Error(`Unknown fc: "${fc}"`);
				}
			});
			log.info(`[IPC] modbus:directWrite — success in ${Date.now() - t0} ms`);
			return { success: true };
		} catch (e) {
			log.error(`[IPC] modbus:directWrite — FAILED: ${e.message}`);
			return { success: false, error: e.message };
		}
	},
);

// SQLite Database interactions
ipcMain.handle("db:getMappedSignals", async (event) => {
	return await db.getMappedSignals();
});

ipcMain.handle("db:addMappedSignal", async (event, signal) => {
	/* Invalidate signal cache on any mutation */
	invalidateSignalCache();
	return await db.addMappedSignal(signal);
});

ipcMain.handle("db:updateMappedSignal", async (event, signal) => {
	/* Invalidate signal cache on any mutation */
	invalidateSignalCache();
	return await db.updateMappedSignal(signal);
});

ipcMain.handle("db:deleteMappedSignal", async (event, id) => {
	/* Invalidate signal cache on any mutation */
	invalidateSignalCache();
	return await db.deleteMappedSignal(id);
});

ipcMain.handle("db:getLayout", async (event) => {
	return await db.getLayout();
});

ipcMain.handle(
	"db:saveLayoutPosition",
	async (event, { signal_id, pos_x, pos_y }) => {
		return await db.saveLayoutPosition(signal_id, pos_x, pos_y);
	},
);

ipcMain.handle("db:clearLayout", async (event) => {
	return await db.clearLayout();
});

ipcMain.handle("db:getDesiredStates", async (event) => {
	return await db.getDesiredStates();
});

ipcMain.handle("db:setDesiredState", async (event, { guiId, value }) => {
	const rejected = rejectIfSequenceActive("db:setDesiredState");
	if (rejected) return rejected;
	if (!outputStateCache[guiId]) {
		outputStateCache[guiId] = {};
	}
	// If we're in a FAULT state, a new user interaction should re-enable writes.
	if (outputStateCache[guiId].confirmationState === "FAULT") {
		outputStateCache[guiId].consecutiveFails = 0;
	}
	outputStateCache[guiId].setpoint = value;
	outputStateCache[guiId].confirmationState = "PENDING";
	outputStateCache[guiId].pendingUntil = Date.now() + CONFIRMATION_GRACE_MS;

	return await db.setDesiredState(guiId, value);
});

ipcMain.handle("db:setDesiredStatesBatch", async (event, entries) => {
	const rejected = rejectIfSequenceActive("db:setDesiredStatesBatch");
	if (rejected) return rejected;
	if (!Array.isArray(entries)) {
		return { success: false, error: "entries must be an array" };
	}
	const validEntries = [];
	for (const entry of entries) {
		if (!entry || typeof entry.guiId === "undefined") continue;
		const value = Number(entry.value);
		if (!outputStateCache[entry.guiId]) {
			outputStateCache[entry.guiId] = {};
		}
		// If we're in a FAULT state, a new user interaction should re-enable writes.
		if (outputStateCache[entry.guiId].confirmationState === "FAULT") {
			outputStateCache[entry.guiId].consecutiveFails = 0;
		}
		outputStateCache[entry.guiId].setpoint = value;
		outputStateCache[entry.guiId].confirmationState = "PENDING";
		outputStateCache[entry.guiId].pendingUntil =
			Date.now() + CONFIRMATION_GRACE_MS;
		validEntries.push({ guiId: entry.guiId, value });
	}
	return await db.setDesiredStatesBatch(validEntries);
});

ipcMain.handle("db:resetAllDesiredStates", async (event) => {
	const rejected = rejectIfSequenceActive("db:resetAllDesiredStates");
	if (rejected) return rejected;
	const res = await db.resetAllDesiredStates();
	if (res.success) {
		const now = Date.now();
		const guiIds = new Set([
			...db.ALL_OUTPUT_GUI_IDS,
			...Object.keys(outputStateCache),
		]);
		for (const guiId of guiIds) {
			if (!outputStateCache[guiId]) {
				outputStateCache[guiId] = {};
			}
			outputStateCache[guiId].setpoint = 0;
			outputStateCache[guiId].confirmationState = "PENDING";
			outputStateCache[guiId].pendingUntil = now - 1;
			outputStateCache[guiId].consecutiveFails = 0;
		}
		log.info(
			`[IPC] resetAllDesiredStates: set ${guiIds.size} outputs to 0 and marked as PENDING.`,
		);
	}
	return res;
});

// --- Session runtime helpers ---
function getSessionLockState() {
	const runnerState = sequenceRunner.state;
	if (
		runnerState === "RUNNING" ||
		runnerState === "PAUSED" ||
		sequenceRunner.isPaused
	) {
		return {
			locked: true,
			lockReason: "Cannot edit session while a sequence is running or paused.",
		};
	}
	if (activeRecordingSession) {
		return {
			locked: true,
			lockReason:
				"Cannot edit session while manual telemetry recording is active.",
		};
	}
	return { locked: false, lockReason: null };
}

async function buildSessionPayload(includeLastSaved) {
	const lock = getSessionLockState();
	const payload = {
		configured: sessionMode === SESSION_MODES.CONFIGURED,
		benchOnly: sessionMode === SESSION_MODES.BENCH,
		active: sessionMode === SESSION_MODES.CONFIGURED ? activeSession : null,
		isLocked: lock.locked,
		lockReason: lock.lockReason,
	};
	if (includeLastSaved) {
		try {
			payload.lastSaved = await db.getSessionConfig();
		} catch (e) {
			log.warn("[Session] Failed to read last saved session", e);
			payload.lastSaved = null;
		}
	}
	return payload;
}

async function broadcastSessionUpdate() {
	const payload = await buildSessionPayload(false);
	if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
		mainWindow.webContents.send("session:updated", payload);
	}
	return payload;
}

function getActiveProvenance() {
	if (!activeSession) return null;
	return {
		mpcs_serial_number: activeSession.mpcs_serial_number || "",
		loco_number: activeSession.loco_number || "",
		tested_by: activeSession.tested_by || "",
		tester_id: activeSession.tester_id || "",
	};
}

/** Persists provenance (db sync) and mirrors it into the in-memory confirmed session. */
async function syncProvenance(meta) {
	const m = meta || {};
	const res = await db.saveTestMetadata(m);
	if (activeSession) {
		const pick = (k) => (m[k] ? String(m[k]).trim() : "");
		activeSession = {
			...activeSession,
			mpcs_serial_number: pick("mpcs_serial_number"),
			loco_number: pick("loco_number"),
			tested_by: pick("tested_by"),
			tester_id: pick("tester_id"),
		};
	}
	return res;
}

/** Provenance used by Excel exports when the caller did not pass metadata. */
async function resolveProvenanceFallback() {
	if (activeSession) return getActiveProvenance();
	try {
		return await db.getTestMetadata();
	} catch (e) {
		return {};
	}
}

ipcMain.handle("db:resetManualDefaults", async (event, override) => {
	const rejected = rejectIfSequenceActive("db:resetManualDefaults");
	if (rejected) return rejected;
	// Accepts a legacy hardwareVersion string or { hardwareVersion, locoType, auxConverter, dbrType }.
	// Unspecified fields come from the active session (or last saved session in bench mode).
	const opt =
		typeof override === "string"
			? { hardwareVersion: override }
			: override && typeof override === "object"
				? override
				: {};
	let base = activeSession;
	if (!base) {
		try {
			base = await db.getSessionConfig();
		} catch (e) {
			base = null;
		}
	}
	base = base || {};

	let version;
	let highSignals;
	let highGuiIds;
	try {
		version = assertHardwareVersion(
			opt.hardwareVersion !== undefined
				? opt.hardwareVersion
				: base.hardware_version,
		);
		const locoOption = {
			loco_type: opt.locoType ?? base.loco_type,
			aux_converter: opt.auxConverter ?? base.aux_converter,
			dbr_type: opt.dbrType ?? base.dbr_type,
		};
		highSignals = getManualDefaultHighSignals(version, locoOption);
		highGuiIds = getManualDefaultHighGuiIds(version, locoOption);
	} catch (err) {
		return { success: false, error: err.message };
	}
	const overrides = {};
	for (const guiId of highGuiIds) {
		overrides[guiId] = 1;
	}

	const res = await db.resetAllDesiredStates(overrides);
	// Re-seed O->I baseline from physical state after manual defaults reset (plan §6.2)
	if (res.success) interlockEngine.reseedBaseline(latestIndicatorState);
	if (res.success) {
		const now = Date.now();
		const guiIds = new Set([
			...db.ALL_OUTPUT_GUI_IDS,
			...Object.keys(outputStateCache),
		]);
		for (const guiId of guiIds) {
			if (!outputStateCache[guiId]) {
				outputStateCache[guiId] = {};
			}
			outputStateCache[guiId].setpoint = overrides[guiId] || 0;
			outputStateCache[guiId].confirmationState = "PENDING";
			outputStateCache[guiId].pendingUntil = now - 1;
			outputStateCache[guiId].consecutiveFails = 0;
		}
		log.info(
			`[IPC] resetManualDefaults (${version.toUpperCase()}): set ${highGuiIds.length} outputs to HIGH (${highSignals.join(", ")}) and remaining outputs to 0.`,
		);
		return {
			success: true,
			hardwareVersion: version,
			highSignals,
			highGuiIds,
		};
	}
	return res;
});

// Device Registry interactions
ipcMain.handle("db:getDevices", async () => {
	return await db.getDevices();
});

ipcMain.handle("db:addDevice", async (event, device) => {
	const res = await db.addDevice(device);
	if (res.success && device.ip && device.port) {
		isNetworkEnabled = true;
		modbusManager
			.connect(device.ip, device.port, device.id)
			.catch((e) => log.error("Auto-connect failed", e));
	}
	return res;
});

ipcMain.handle("db:updateDevice", async (event, device) => {
	/*
	 * Fetch the old device record BEFORE updating so we can disconnect the old
	 * IP/Port if it changed, preventing a connection and socket leak.
	 */
	const oldDevices = await db.getDevices();
	const oldDev = oldDevices.find((d) => d.id === device.id);

	const res = await db.updateDevice(device);
	if (res.success) {
		// Disconnect the old IP/Port if it differs from the new one
		if (oldDev && oldDev.ip && oldDev.port) {
			const oldKey = `${oldDev.ip}:${oldDev.port}`;
			const newKey = `${device.ip}:${device.port}`;
			if (oldKey !== newKey) {
				log.info(
					`[IPC] db:updateDevice — IP/Port changed from ${oldKey} to ${newKey}, disconnecting old connection`,
				);
				await modbusManager
					.disconnect(oldDev.ip, oldDev.port)
					.catch((e) =>
						log.error(
							`[IPC] db:updateDevice — failed to disconnect old ${oldKey}: ${e.message}`,
						),
					);
			}
		}
		// Connect to the new IP/Port
		if (device.ip && device.port) {
			isNetworkEnabled = true;
			modbusManager
				.connect(device.ip, device.port, device.id)
				.catch((e) => log.error("Auto-connect failed", e));
		}
	}
	return res;
});

ipcMain.handle("db:deleteDevice", async (event, id) => {
	// Find device to get IP/port before deletion
	const devices = await db.getDevices();
	const dev = devices.find((d) => d.id === id);

	const res = await db.deleteDevice(id);
	/*
	 * Await the disconnect so the socket is fully closed and the queue is drained
	 * before returning success to the UI.  Errors are caught and logged so they
	 * don't crash the IPC handler or block the DB deletion response.
	 */
	if (res.success && dev && dev.ip && dev.port) {
		try {
			await modbusManager.disconnect(dev.ip, dev.port);
			log.info(
				`[IPC] db:deleteDevice — socket for ${dev.ip}:${dev.port} closed cleanly`,
			);
		} catch (e) {
			log.error(
				`[IPC] db:deleteDevice — error disconnecting ${dev.ip}:${dev.port}: ${e.message}`,
			);
		}
	}
	return res;
});

// Device Registers interactions
ipcMain.handle("db:getDeviceRegisters", async (event, device_id) => {
	return await db.getDeviceRegisters(device_id);
});

ipcMain.handle("db:addDeviceRegister", async (event, reg) => {
	return await db.addDeviceRegister(reg);
});

ipcMain.handle("db:updateDeviceRegister", async (event, reg) => {
	return await db.updateDeviceRegister(reg);
});

ipcMain.handle("db:deleteDeviceRegister", async (event, id) => {
	return await db.deleteDeviceRegister(id);
});

// Test Sequence Execution IPC
ipcMain.handle("sequence:list", async () => {
	sequenceRegistry.loadAll();
	return sequenceRegistry.list();
});

ipcMain.handle("sequence:get", async (event, id) => {
	return sequenceRegistry.getSerializable(id);
});

ipcMain.handle("sequence:loadCustom", async (event, filePath) => {
	log.info(`[IPC] sequence:loadCustom — filePath=${filePath || "<dialog>"}`);
	try {
		let targetPath = filePath;
		if (!targetPath) {
			const openRes = await dialog.showOpenDialog(mainWindow, {
				title: "Import Custom Sequence File",
				defaultPath: app.getPath("documents"),
				properties: ["openFile"],
				filters: [{ name: "JavaScript Sequence Files", extensions: ["js"] }],
			});

			if (
				openRes.canceled ||
				!openRes.filePaths ||
				openRes.filePaths.length === 0
			) {
				return { success: false, canceled: true };
			}
			targetPath = openRes.filePaths[0];
		}

		const loaded = sequenceRegistry.loadCustomFile(targetPath);
		log.info(
			`[IPC] sequence:loadCustom — loaded custom sequence "${loaded.id}" (${loaded.name}) from ${loaded.customFilePath}`,
		);
		return {
			success: true,
			sequence: loaded,
			sequences: sequenceRegistry.list(),
		};
	} catch (err) {
		log.error(`[IPC] sequence:loadCustom — failed: ${err.message}`);
		return { success: false, error: err.message };
	}
});

ipcMain.handle("sequence:start", async (event, sequenceId, runOptions = {}) => {
	log.info(`[IPC] sequence:start — sequenceId=${sequenceId}`);
	const seq = sequenceRegistry.get(sequenceId);
	if (!seq) {
		log.error(`[IPC] sequence:start — sequence "${sequenceId}" not found`);
		return {
			success: false,
			error: `Sequence "${sequenceId}" not found in registry`,
		};
	}

	// Session is the default source. An explicit runOptions.hardwareVersion (IPC contract
	// tests) bypasses the confirmed-session requirement but is still strictly validated.
	const hasExplicitHardware =
		runOptions.hardwareVersion !== undefined &&
		runOptions.hardwareVersion !== null &&
		runOptions.hardwareVersion !== "";
	const session = activeSession;
	if (!session && !hasExplicitHardware) {
		log.warn("[IPC] sequence:start — no confirmed session configured");
		return {
			success: false,
			code: "SESSION_REQUIRED",
			error: "Session setup is required before running tests.",
		};
	}

	let hardwareVersion;
	try {
		hardwareVersion = assertHardwareVersion(
			hasExplicitHardware ? runOptions.hardwareVersion : session.hardware_version,
		);
	} catch (verErr) {
		log.error(`[IPC] sequence:start — ${verErr.message}`);
		return { success: false, error: verErr.message };
	}

	const hasLocoOverride =
		runOptions.locoSelection !== undefined ||
		runOptions.locoType !== undefined ||
		runOptions.auxConverter !== undefined ||
		runOptions.dbrType !== undefined ||
		runOptions.locoSel3 !== undefined ||
		runOptions.locoSel4 !== undefined;
	const locoInput =
		hasLocoOverride || !session
			? extractLocoSelectionInput(runOptions)
			: {
					locoType: session.loco_type,
					auxConverter: session.aux_converter,
					dbrType: session.dbr_type,
				};

	let locoSelection;
	try {
		locoSelection = resolveLocoSelection(locoInput);
	} catch (locoErr) {
		log.error(`[IPC] sequence:start — ${locoErr.message}`);
		return { success: false, error: locoErr.message };
	}

	const hasExplicitMetadata =
		runOptions.metadata &&
		typeof runOptions.metadata === "object" &&
		Object.keys(runOptions.metadata).length > 0;
	let metadata;
	if (hasExplicitMetadata) {
		metadata = { ...runOptions.metadata };
	} else if (session) {
		metadata = getActiveProvenance();
	} else {
		try {
			metadata = await db.getTestMetadata();
		} catch (e) {
			log.warn("[IPC] sequence:start — failed to read test metadata from DB", e);
			metadata = {};
		}
	}

	try {
		lastRunDebugFreeze = !!runOptions.debugFreezeOnFailure;
		const result = await sequenceRunner.start(seq, {
			...runOptions,
			hardwareVersion,
			locoType: locoSelection.id,
			auxConverter: locoSelection.auxConverter,
			dbrType: locoSelection.dbrType,
			locoSelection,
			metadata,
		});
		return { success: true, result };
	} catch (err) {
		log.error(`[IPC] sequence:start — sequence error: ${err.message}`);
		return { success: false, error: err.message };
	}
});

ipcMain.handle("sequence:stop", async () => {
	log.info("[IPC] sequence:stop — user requested abort");
	return await sequenceRunner.stop();
});

ipcMain.handle("sequence:pause", async (event, message) => {
	log.info(
		`[IPC] sequence:pause — user requested pause${message ? ` (${message})` : ""}`,
	);
	return sequenceRunner.pause(message);
});

ipcMain.handle("sequence:resume", async () => {
	log.info("[IPC] sequence:resume — user requested resume");
	return sequenceRunner.resume();
});

ipcMain.handle("sequence:status", async () => {
	return sequenceRunner.getStatus();
});

ipcMain.handle(
	"signalMap:getRedundantPartners",
	async (event, signalOrGuiId, hardwareVersion) => {
		return getRedundantPartners(signalOrGuiId, hardwareVersion);
	},
);

// --- Generic Interlocking Engine IPC (plan §6.6) ---
ipcMain.handle("interlock:listRules", async (event, filter) => {
	return await db.listInterlockRules(filter || undefined);
});

ipcMain.handle("interlock:saveRule", async (event, rule) => {
	const res = await db.saveInterlockRule(rule);
	invalidateInterlockRulesCache();
	return res;
});

ipcMain.handle("interlock:deleteRule", async (event, id) => {
	const ruleId = id && typeof id === "object" ? id.id : id;
	const res = await db.deleteInterlockRule(ruleId);
	invalidateInterlockRulesCache();
	return res;
});

ipcMain.handle("interlock:toggleRule", async (event, payload) => {
	const { id, enabled } = payload || {};
	const res = await db.toggleInterlockRule(id, !!enabled);
	invalidateInterlockRulesCache();
	return res;
});

ipcMain.handle("interlock:resetDefaults", async () => {
	const res = await db.resetInterlockRulesToDefaults();
	invalidateInterlockRulesCache();
	return res;
});

ipcMain.handle("interlock:exportRules", async () => {
	try {
		const exp = await db.exportInterlockRules();
		const saveRes = await dialog.showSaveDialog(mainWindow, {
			title: "Export Interlock Rules",
			defaultPath: path.join(
				app.getPath("documents"),
				`MPCS_Interlock_Rules_${Date.now()}.json`,
			),
			filters: [{ name: "JSON Files", extensions: ["json"] }],
		});
		if (saveRes.canceled || !saveRes.filePath) {
			return { success: false, canceled: true };
		}
		await fs.promises.writeFile(
			saveRes.filePath,
			JSON.stringify(exp.payload, null, 2),
			"utf8",
		);
		log.info(
			`[IPC] interlock:exportRules — ${exp.count} rule(s) written to ${saveRes.filePath}`,
		);
		return { success: true, filePath: saveRes.filePath, count: exp.count };
	} catch (err) {
		log.error(`[IPC] interlock:exportRules — FAILED: ${err.message}`);
		return { success: false, error: err.message };
	}
});

ipcMain.handle("interlock:importRules", async (event, options) => {
	const opts = options && typeof options === "object" ? options : {};
	const mode = opts.mode === "replace" ? "replace" : "merge";
	try {
		let payload = opts.jsonData;
		if (payload === undefined || payload === null) {
			let filePath = opts.filePath;
			if (!filePath) {
				const openRes = await dialog.showOpenDialog(mainWindow, {
					title: "Import Interlock Rules",
					defaultPath: app.getPath("documents"),
					properties: ["openFile"],
					filters: [{ name: "JSON Files", extensions: ["json"] }],
				});
				if (
					openRes.canceled ||
					!openRes.filePaths ||
					openRes.filePaths.length === 0
				) {
					return { success: false, canceled: true };
				}
				filePath = openRes.filePaths[0];
			}
			payload = await fs.promises.readFile(filePath, "utf8");
		}
		const res = await db.importInterlockRules(payload, mode);
		invalidateInterlockRulesCache();
		return res;
	} catch (err) {
		log.error(`[IPC] interlock:importRules — FAILED: ${err.message}`);
		return { success: false, error: err.message };
	}
});

ipcMain.handle("interlock:getConfig", async () => {
	return await buildInterlockConfigPayload();
});

ipcMain.handle("interlock:setConfig", async (event, patch) => {
	const p = patch && typeof patch === "object" ? patch : {};
	const wasO2I = interlockConfig.oToIEnabled;
	if (typeof p.iToIEnabled === "boolean") {
		interlockConfig.iToIEnabled = p.iToIEnabled;
	}
	if (typeof p.oToIEnabled === "boolean") {
		interlockConfig.oToIEnabled = p.oToIEnabled;
	}
	// false -> true: seed baseline from physical state so enabling never fires a false edge (plan §6.2)
	if (!wasO2I && interlockConfig.oToIEnabled) {
		interlockEngine.reseedBaseline(latestIndicatorState);
	}
	log.info(
		`[Interlock] config: iToI=${interlockConfig.iToIEnabled} oToI=${interlockConfig.oToIEnabled}`,
	);
	return { success: true, config: await buildInterlockConfigPayload() };
});

ipcMain.handle("interlock:triggerInput", async (event, payload) => {
	const rejected = rejectIfSequenceActive("interlock:triggerInput");
	if (rejected) return { ...rejected, applied: [], failed: [], offline: [] };
	return await triggerInputInterlockEvaluation(payload);
});

ipcMain.handle("sequence:history", async (event, limit) => {
	return await db.getSequenceRunHistory(limit || 50);
});

ipcMain.handle("sequence:getRun", async (event, id) => {
	return await db.getSequenceRunById(id);
});

ipcMain.handle("sequence:exportCertificate", async (event, runId) => {
	log.info(`[IPC] sequence:exportCertificate — runId=${runId}`);
	try {
		const run = await db.getSequenceRunById(runId);
		if (!run) {
			return { success: false, error: `Run #${runId} not found` };
		}

		const defaultFilename = `MPCS_Certificate_${run.sequence_id}_Run${run.id}_${Date.now()}.xlsx`;
		const saveRes = await dialog.showSaveDialog(mainWindow, {
			title: "Save Sequence Test Certificate",
			defaultPath: path.join(app.getPath("documents"), defaultFilename),
			filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
		});

		if (saveRes.canceled || !saveRes.filePath) {
			return { success: false, canceled: true };
		}

		const workbook = await generateSequenceCertificateWorkbook(run);
		await workbook.xlsx.writeFile(saveRes.filePath);
		log.info(`[IPC] Sequence certificate written to: ${saveRes.filePath}`);
		return { success: true, filePath: saveRes.filePath };
	} catch (err) {
		log.error("[IPC] Failed to export sequence certificate:", err);
		return { success: false, error: err.message };
	}
});

// Hardware Calibration
ipcMain.handle(
	"calibration:perform",
	async (event, { id, scale, offset, deadzone }) => {
		log.info(
			`[IPC] calibration:perform — id=${id} scale=${scale} offset=${offset} deadzone=${deadzone}`,
		);

		try {
			/* Use cached signals instead of hitting DB on every calibration request. */
			const signals = await getCachedSignals();
			const sig = signals.find((s) => s.id === id);
			if (!sig) {
				log.error(
					`[IPC] calibration:perform — signal id=${id} not found in mapped signals`,
				);
				throw new Error("Signal mapping not found");
			}
			log.info(
				`[IPC] calibration:perform — found signal id=${sig.id} at ${sig.ip}:${sig.port} type=${sig.type} encoding=${sig.encoding}`,
			);
			log.info(
				`[IPC] calibration:perform — cal registers: scale=${sig.cal_scale_reg} offset=${sig.cal_offset_reg} deadzone=${sig.cal_deadzone_reg}`,
			);

			log.info(
				`[IPC] calibration:perform — cal registers BEFORE db join fetch: scale=${sig.cal_scale_reg} offset=${sig.cal_offset_reg} deadzone=${sig.cal_deadzone_reg}`,
			);
			log.info(
				`[IPC] calibration:perform — sig object: ${JSON.stringify(sig)}`,
			);
			if (
				sig.cal_scale_reg == null ||
				sig.cal_offset_reg == null ||
				sig.cal_deadzone_reg == null
			) {
				log.error(
					`[IPC] calibration:perform — missing calibration registers for signal ${label}`,
				);
				throw new Error(
					`Signal mapping for "${label}" is missing calibration registers (scale, offset, or deadzone).`,
				);
			}

			const devices = await db.getDevices();
			const dev = devices.find((d) => d.ip === sig.ip && d.port === sig.port);
			if (!dev) {
				log.error(
					`[IPC] calibration:perform — no device in registry for ${sig.ip}:${sig.port}`,
				);
				throw new Error(
					"Device not found in registry for this signal's IP/Port",
				);
			}
			log.info(
				`[IPC] calibration:perform — device found: id=${dev.id} key1=${dev.key1} key2=${dev.key2}`,
			);

			const scaleRegs = floatToRegisters(scale, sig.encoding);
			const offsetRegs = floatToRegisters(offset, sig.encoding);
			const deadzoneRegs = floatToRegisters(deadzone, sig.encoding);
			log.info(
				`[IPC] calibration:perform — encoded regs: scale=[${scaleRegs.join(",")}] offset=[${offsetRegs.join(",")}] deadzone=[${deadzoneRegs.join(",")}]`,
			);

			const t0 = Date.now();
			/* Calibration writes are user-initiated — use high priority to skip the pace delay. */
			await modbusManager.enqueueHighPriority(
				sig.ip,
				sig.port,
				async (client) => {
					const rawScale = toProtocolAddress(sig.cal_scale_reg, "holding");
					log.debug(
						`[IPC] calibration:perform — writeRegisters scale: reg=${sig.cal_scale_reg} rawAddr=${rawScale} regs=[${scaleRegs.join(",")}]`,
					);
					log.debug(
						`[DEBUG] Writing scale. Raw address: ${rawScale}, Values: [${scaleRegs.join(", ")}]`,
					);
					await client.writeRegisters(rawScale, scaleRegs);

					const rawOffset = toProtocolAddress(sig.cal_offset_reg, "holding");
					log.debug(
						`[IPC] calibration:perform — writeRegisters offset: reg=${sig.cal_offset_reg} rawAddr=${rawOffset} regs=[${offsetRegs.join(",")}]`,
					);
					log.debug(
						`[DEBUG] Writing offset. Raw address: ${rawOffset}, Values: [${offsetRegs.join(", ")}]`,
					);
					await client.writeRegisters(rawOffset, offsetRegs);

					const rawDz = toProtocolAddress(sig.cal_deadzone_reg, "holding");
					log.debug(
						`[IPC] calibration:perform — writeRegisters deadzone: reg=${sig.cal_deadzone_reg} rawAddr=${rawDz} regs=[${deadzoneRegs.join(",")}]`,
					);
					log.debug(
						`[DEBUG] Writing deadzone. Raw address: ${rawDz}, Values: [${deadzoneRegs.join(", ")}]`,
					);
					await client.writeRegisters(rawDz, deadzoneRegs);

					// Handshake
					if (dev.key1 !== null && dev.key2 !== null) {
						const rawKey1 = 128; // Hardcoded handshake key 1 register address
						const rawKey2 = 129; // Hardcoded handshake key 2 register address
						log.debug(
							`[IPC] calibration:perform — handshake: writing 0x${dev.key1.toString(16).toUpperCase()} to key1 rawAddr=${rawKey1}`,
						);
						log.debug(
							`[DEBUG] Writing handshake key1. Raw address: ${rawKey1}, Value: 0x${dev.key1.toString(16).toUpperCase()}`,
						);
						await client.writeRegister(rawKey1, dev.key1);
						log.debug(
							`[IPC] calibration:perform — handshake: writing 0x${dev.key2.toString(16).toUpperCase()} to key2 rawAddr=${rawKey2}`,
						);
						log.debug(
							`[DEBUG] Writing handshake key2. Raw address: ${rawKey2}, Value: 0x${dev.key2.toString(16).toUpperCase()}`,
						);
						await client.writeRegister(rawKey2, dev.key2);
						log.info(`[IPC] calibration:perform — handshake complete`);
					} else {
						log.warn(
							`[IPC] calibration:perform — handshake SKIPPED: device key1=${dev.key1} key2=${dev.key2} not configured`,
						);
					}
				},
			);
			log.info(
				`[IPC] calibration:perform — all writes complete in ${Date.now() - t0} ms`,
			);

			return { success: true };
		} catch (error) {
			log.error(`[IPC] calibration:perform — FAILED: ${error.message}`);
			return { success: false, error: error.message };
		}
	},
);

ipcMain.handle("calibration:readCurrent", async (event, { id }) => {
	log.info(`[IPC] calibration:readCurrent — id=${id}`);
	try {
		const signals = await getCachedSignals();
		const sig = signals.find((s) => s.id === id);
		if (!sig) {
			throw new Error(`Signal id=${id} not found in mapped signals`);
		}

		if (
			sig.cal_scale_reg == null ||
			sig.cal_offset_reg == null ||
			sig.cal_deadzone_reg == null
		) {
			throw new Error(
				`Signal mapping for "${sig.label}" is missing calibration registers.`,
			);
		}

		let scale = null,
			offset = null,
			deadzone = null;

		await modbusManager.enqueueHighPriority(
			sig.ip,
			sig.port,
			async (client) => {
				const rawScale = toProtocolAddress(sig.cal_scale_reg, "holding");
				const resScale = await client.readHoldingRegisters(rawScale, 2);
				scale = registersToFloat(resScale.data, sig.encoding);

				const rawOffset = toProtocolAddress(sig.cal_offset_reg, "holding");
				const resOffset = await client.readHoldingRegisters(rawOffset, 2);
				offset = registersToFloat(resOffset.data, sig.encoding);

				const rawDz = toProtocolAddress(sig.cal_deadzone_reg, "holding");
				const resDz = await client.readHoldingRegisters(rawDz, 2);
				deadzone = registersToFloat(resDz.data, sig.encoding);
			},
		);

		return { success: true, scale, offset, deadzone };
	} catch (error) {
		log.error(`[IPC] calibration:readCurrent — FAILED: ${error.message}`);
		return { success: false, error: error.message };
	}
});

ipcMain.handle("db:saveCalibrationHistory", async (event, history) => {
	return await db.saveCalibrationHistory(history);
});

ipcMain.handle("db:getCalibrationHistory", async (event, signal_label) => {
	return await db.getCalibrationHistory(signal_label);
});

ipcMain.handle("calibration:linearRegression", async (event, points) => {
	log.info(
		`[IPC] calibration:linearRegression — calculating linear regression for ${points.length} points`,
	);
	try {
		// simple-statistics.linearRegression expects data in format [[x1, y1], [x2, y2], ...]
		const regressionData = points.map((p) => [p.x, p.y]);
		const result = ss.linearRegression(regressionData);
		return { success: true, m: result.m, c: result.b };
	} catch (error) {
		log.error(`[IPC] calibration:linearRegression — FAILED: ${error.message}`);
		return { success: false, error: error.message };
	}
});

// --- 1 Hz Snapshot Capture Helper ---
async function captureAllIndicatorsSnapshot() {
	const devices = await db.getDevices();
	const timestamp = new Date().toISOString();
	const localTime = formatLocalDate(timestamp);

	const digitalOutputs = [];
	const digitalInputs = [];
	const analogOutputs = [];
	const analogInputs = [];
	const controls = [];
	const labels = {};

	// Enable switch (Controller 1)
	const dev1 = devices.find((d) => d.id === 1);
	const key1 = dev1 && dev1.ip && dev1.port ? `${dev1.ip}:${dev1.port}` : null;
	const conn1 = key1 ? modbusManager.connections.get(key1) : null;
	const isConn1 = !!(
		conn1 &&
		conn1.isConnected &&
		conn1.client &&
		conn1.client.isOpen
	);
	const enState =
		latestIndicatorState["en_amp-1"] || outputStateCache["en_amp-1"];
	const enVal = isConn1
		? enState &&
			(enState.processValue != null
				? enState.processValue
				: enState.setpoint) != null
			? enState.processValue != null
				? enState.processValue
				: enState.setpoint
			: 0
		: "--";
	const enLabel = getDefaultSignalLabel("en_amp-1");
	const enHuman = enVal === "--" ? "--" : enVal ? "ON" : "OFF";
	controls.push({
		guiId: "en_amp-1",
		label: enLabel,
		value: enVal,
		state: enHuman,
	});
	labels[enLabel] = enHuman;

	// 128 MPCS Digital Inputs (I-00 to I-127, 16 per controller)
	for (let devId = 1; devId <= 8; devId++) {
		const dev = devices.find((d) => d.id === devId);
		const key = dev && dev.ip && dev.port ? `${dev.ip}:${dev.port}` : null;
		const conn = key ? modbusManager.connections.get(key) : null;
		const isConnected = !!(
			conn &&
			conn.isConnected &&
			conn.client &&
			conn.client.isOpen
		);

		for (let i = 0; i < 16; i++) {
			const guiId = `do-${devId}-${i}`;
			const state = latestIndicatorState[guiId] || outputStateCache[guiId];
			const label = getDefaultSignalLabel(guiId);
			const val = isConnected
				? state &&
					(state.processValue != null ? state.processValue : state.setpoint) !=
						null
					? state.processValue != null
						? state.processValue
						: state.setpoint
					: 0
				: "--";
			const humanState = val === "--" ? "--" : val ? "ON" : "OFF";
			const confState = isConnected
				? state && state.confirmationState
					? state.confirmationState
					: "SYNCED"
				: "OFFLINE";

			digitalInputs.push({
				guiId,
				label,
				value: val,
				state: humanState,
				confirmationState: confState,
			});
			labels[label] = humanState;
		}
	}

	// 64 MPCS Digital Outputs (O-00 to O-63, 8 per controller)
	const diAddresses = [23, 17, 22, 16, 21, 20, 19, 18];
	for (let devId = 1; devId <= 8; devId++) {
		const dev = devices.find((d) => d.id === devId);
		const key = dev && dev.ip && dev.port ? `${dev.ip}:${dev.port}` : null;
		const conn = key ? modbusManager.connections.get(key) : null;
		const isConnected = !!(
			conn &&
			conn.isConnected &&
			conn.client &&
			conn.client.isOpen
		);

		for (const addr of diAddresses) {
			const guiId = `di-${devId}-${addr}`;
			const state = latestIndicatorState[guiId];
			const label = getDefaultSignalLabel(guiId);
			const val = isConnected
				? state && state.processValue != null
					? state.processValue
					: 0
				: "--";
			const humanState = val === "--" ? "--" : val ? "HIGH" : "LOW";

			digitalOutputs.push({
				guiId,
				label,
				value: val,
				state: humanState,
			});
			labels[label] = humanState;
		}
	}

	// 4 Analog Outputs (Controllers 1-4)
	for (let devId = 1; devId <= 4; devId++) {
		const dev = devices.find((d) => d.id === devId);
		const key = dev && dev.ip && dev.port ? `${dev.ip}:${dev.port}` : null;
		const conn = key ? modbusManager.connections.get(key) : null;
		const isConnected = !!(
			conn &&
			conn.isConnected &&
			conn.client &&
			conn.client.isOpen
		);

		const guiId = `ao-${devId}-0`;
		const state = latestIndicatorState[guiId] || outputStateCache[guiId];
		const label = getDefaultSignalLabel(guiId);
		const val = isConnected
			? state &&
				(state.processValue != null ? state.processValue : state.setpoint) !=
					null
				? state.processValue != null
					? state.processValue
					: state.setpoint
				: 0
			: "--";
		const percentage = val === "--" ? "--" : (val / 100).toFixed(1) + "%";
		const formatted = val === "--" ? "--" : `${val} (${percentage})`;
		const confState = isConnected
			? state && state.confirmationState
				? state.confirmationState
				: "SYNCED"
			: "OFFLINE";

		analogOutputs.push({
			guiId,
			label,
			value: val,
			percentage,
			formatted,
			confirmationState: confState,
		});
		labels[label] = percentage;
	}

	// 8 Analog Inputs (Controllers 1-4)
	for (let devId = 1; devId <= 4; devId++) {
		const dev = devices.find((d) => d.id === devId);
		const key = dev && dev.ip && dev.port ? `${dev.ip}:${dev.port}` : null;
		const conn = key ? modbusManager.connections.get(key) : null;
		const isConnected = !!(
			conn &&
			conn.isConnected &&
			conn.client &&
			conn.client.isOpen
		);

		const stateAi1 = latestIndicatorState[`ai-${devId}-4`];
		const stateAi2 = latestIndicatorState[`ai-${devId}-6`];
		const label1 = getDefaultSignalLabel(`ai-${devId}-4`);
		const label2 = getDefaultSignalLabel(`ai-${devId}-6`);

		const val1 = isConnected
			? stateAi1 && stateAi1.processValue != null
				? typeof stateAi1.processValue === "number"
					? Number(stateAi1.processValue.toFixed(2))
					: stateAi1.processValue
				: 0.0
			: "--";
		const val2 = isConnected
			? stateAi2 && stateAi2.processValue != null
				? typeof stateAi2.processValue === "number"
					? Number(stateAi2.processValue.toFixed(2))
					: stateAi2.processValue
				: 0.0
			: "--";

		analogInputs.push({
			guiId: `ai-${devId}-4`,
			label: label1,
			value: val1,
			formatted:
				val1 === "--"
					? "--"
					: typeof val1 === "number"
						? val1.toFixed(2)
						: String(val1),
		});
		labels[label1] =
			val1 === "--"
				? "--"
				: typeof val1 === "number"
					? val1.toFixed(2)
					: String(val1);

		analogInputs.push({
			guiId: `ai-${devId}-6`,
			label: label2,
			value: val2,
			formatted:
				val2 === "--"
					? "--"
					: typeof val2 === "number"
						? val2.toFixed(2)
						: String(val2),
		});
		labels[label2] =
			val2 === "--"
				? "--"
				: typeof val2 === "number"
					? val2.toFixed(2)
					: String(val2);
	}

	return {
		timestamp,
		localTime,
		digitalOutputs,
		digitalInputs,
		analogOutputs,
		analogInputs,
		controls,
		labels,
		signals: {
			digitalOutputs,
			digitalInputs,
			analogOutputs,
			analogInputs,
			controls,
		},
	};
}

// --- Manual Test Metadata IPC ---
ipcMain.handle("db:getTestMetadata", async () => {
	return await db.getTestMetadata();
});

ipcMain.handle("db:saveTestMetadata", async (event, metadata) => {
	return await syncProvenance(metadata);
});

// --- Startup Session IPC (see plans/startup-session-setup-ux.md) ---
ipcMain.handle("session:get", async () => {
	return await buildSessionPayload(true);
});

ipcMain.handle("session:save", async (event, payload) => {
	const lock = getSessionLockState();
	if (lock.locked) {
		return { success: false, code: "SESSION_LOCKED", error: lock.lockReason };
	}
	const res = await db.saveSessionConfig(payload);
	if (!res || !res.success) {
		return {
			...(res || {}),
			success: false,
			code: (res && res.code) || "SAVE_FAILED",
			error: (res && res.error) || "Failed to save session",
		};
	}
	activeSession = res.session;
	sessionMode = SESSION_MODES.CONFIGURED;
	interlockEngine.reseedBaseline(latestIndicatorState); // V2<->V3 switch never fires edges (plan §6.2)
	log.info("[Session] Session configured and persisted");
	await broadcastSessionUpdate();
	return { success: true, session: res.session };
});

ipcMain.handle("session:enter-bench-mode", async () => {
	const lock = getSessionLockState();
	if (lock.locked) {
		return { success: false, code: "SESSION_LOCKED", error: lock.lockReason };
	}
	sessionMode = SESSION_MODES.BENCH;
	activeSession = null;
	interlockEngine.reseedBaseline(latestIndicatorState);
	log.info("[Session] Entered bench/calibration mode (no confirmed session)");
	await broadcastSessionUpdate();
	return { success: true, benchOnly: true };
});

ipcMain.handle(
	"recording:update-metadata",
	async (event, { sessionId, metadata } = {}) => {
		const m = metadata || {};
		const required = [
			"mpcs_serial_number",
			"loco_number",
			"tested_by",
			"tester_id",
		];
		for (const key of required) {
			if (typeof m[key] !== "string" || !m[key].trim()) {
				return {
					success: false,
					code: "VALIDATION_ERROR",
					error: `${key} is required.`,
				};
			}
		}
		return await db.updateRecordingSessionMetadata(sessionId, m);
	},
);

// --- Manual 1 Hz Recording Session IPC ---
ipcMain.handle("recording:start", async (event, metadata) => {
	if (activeRecordingSession) {
		log.warn("[Recording] Session already active, stopping previous session");
		clearInterval(activeRecordingSession.timer);
		activeRecordingSession = null;
	}

	const hasExplicitRecordingMeta =
		metadata && typeof metadata === "object" && Object.keys(metadata).length > 0;
	if (hasExplicitRecordingMeta) {
		await syncProvenance(metadata);
	} else if (activeSession) {
		metadata = getActiveProvenance();
	} else {
		return {
			success: false,
			code: "SESSION_REQUIRED",
			error: "Session setup is required before starting a recording.",
		};
	}
	const res = await db.createRecordingSession(metadata);
	if (!res || !res.success) {
		return {
			success: false,
			error: res ? res.error : "Failed to create recording session",
		};
	}

	const sessionId = res.sessionId;
	const startTime = Date.now();
	let sampleIndex = 0;

	// Take initial 0s sample
	try {
		const initialSnapshot = await captureAllIndicatorsSnapshot();
		await db.addRecordingSample({
			sessionId,
			sampleIndex: sampleIndex,
			timestamp: new Date().toISOString(),
			data: initialSnapshot,
		});
	} catch (e) {
		log.error("[Recording] Failed to record initial sample:", e);
	}

	const timer = setInterval(async () => {
		sampleIndex++;
		try {
			const sampleData = await captureAllIndicatorsSnapshot();
			await db.addRecordingSample({
				sessionId,
				sampleIndex,
				timestamp: new Date().toISOString(),
				data: sampleData,
			});

			if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
				const elapsedSeconds = Math.floor((Date.now() - startTime) / 1000);
				mainWindow.webContents.send("recording:tick", {
					sessionId,
					sampleCount: sampleIndex + 1,
					elapsedSeconds,
				});
			}
		} catch (err) {
			log.error("[Recording] Error recording tick sample:", err);
		}
	}, 1000);

	activeRecordingSession = {
		sessionId,
		startTime,
		timer,
		getSampleIndex: () => sampleIndex,
		metadata,
	};

	log.info(`[Recording] Started 1 Hz recording session #${sessionId}`);
	return { success: true, sessionId };
});

ipcMain.handle("recording:stop", async () => {
	if (!activeRecordingSession) {
		return { success: false, error: "No active recording session" };
	}

	clearInterval(activeRecordingSession.timer);
	const { sessionId, getSampleIndex } = activeRecordingSession;
	const totalSamples = getSampleIndex() + 1;
	activeRecordingSession = null;

	await db.finishRecordingSession({ sessionId, totalSamples });
	const fullSession = await db.getRecordingSession(sessionId);
	log.info(
		`[Recording] Finished recording session #${sessionId} with ${totalSamples} samples.`,
	);
	return { success: true, session: fullSession };
});

ipcMain.handle("recording:getSession", async (event, sessionId) => {
	return await db.getRecordingSession(sessionId);
});

// --- Manual Dashboard Export File Handlers ---
async function handleSaveExcel(payload = {}) {
	try {
		const {
			defaultFilename,
			metadata,
			sessionInfo,
			samples,
			snapshot,
			buffer,
		} = payload;
		const meta =
			metadata ||
			(sessionInfo
				? {
						mpcs_serial_number: sessionInfo.mpcs_serial_number,
						loco_number: sessionInfo.loco_number,
						tested_by: sessionInfo.tested_by,
						tester_id: sessionInfo.tester_id,
					}
				: snapshot && snapshot.metadata
					? snapshot.metadata
					: await resolveProvenanceFallback());

		if (metadata && typeof metadata === "object") {
			await syncProvenance(metadata);
		}

		const now = new Date();
		const timestamp =
			now.getFullYear().toString() +
			String(now.getMonth() + 1).padStart(2, "0") +
			String(now.getDate()).padStart(2, "0") +
			"_" +
			String(now.getHours()).padStart(2, "0") +
			String(now.getMinutes()).padStart(2, "0") +
			String(now.getSeconds()).padStart(2, "0");

		const mpcs = (
			meta && meta.mpcs_serial_number ? meta.mpcs_serial_number : "MPCS"
		).replace(/[^a-zA-Z0-9_-]/g, "_");
		const loco = (meta && meta.loco_number ? meta.loco_number : "LOCO").replace(
			/[^a-zA-Z0-9_-]/g,
			"_",
		);
		const defaultName =
			defaultFilename || `MPCS_${mpcs}_LOCO_${loco}_${timestamp}.xlsx`;

		const savePath = path.join(
			app.getPath("documents") || app.getPath("downloads") || os.homedir(),
			defaultName,
		);

		const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
			title: "Save Manual Dashboard Report as Excel Workbook (.xlsx)",
			defaultPath: savePath,
			filters: [
				{ name: "Excel Workbook (*.xlsx)", extensions: ["xlsx"] },
				{ name: "All Files (*.*)", extensions: ["*"] },
			],
		});

		if (canceled || !filePath) {
			return { success: false, canceled: true };
		}

		let writeBuf;
		if (buffer) {
			writeBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
		} else {
			const wb = await formatDashboardAsExcel({
				metadata: meta,
				sessionInfo,
				samples,
				snapshot,
			});
			writeBuf = await wb.xlsx.writeBuffer();
		}

		await fs.promises.writeFile(filePath, Buffer.from(writeBuf));
		log.info(`[IPC] dashboard:saveExcel — Saved to ${filePath}`);
		return { success: true, filePath, fileName: path.basename(filePath) };
	} catch (err) {
		log.error("[IPC] dashboard:saveExcel — Error:", err);
		return { success: false, error: err.message };
	}
}

ipcMain.handle("dashboard:saveExcel", async (event, payload) => {
	return await handleSaveExcel(payload);
});

ipcMain.handle("export-excel", async (event, payload) => {
	return await handleSaveExcel(payload);
});
