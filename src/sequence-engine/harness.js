/**
 * Testbench Harness API for Action Sequences
 *
 * Implements the standard asynchronous test harness (bench.set, bench.pulse, bench.expect, bench.wait)
 * adhering to:
 * - plans/action-sequence-engine-plan.md
 * - docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md
 * - docs/CONTEXT.md (Locomotive/MPCS perspective)
 */

const {
	resolveSignal,
	assertHardwareVersion,
	extractLocoSelectionInput,
	resolveLocoSelection,
	getRedundantTwins,
} = require("./signal-map");

class AssertionError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = "AssertionError";
		this.details = details;
	}
}

class AbortError extends Error {
	constructor(message = "Sequence aborted by operator") {
		super(message);
		this.name = "AbortError";
	}
}

class TestbenchHarness {
	/**
	 * @param {Object} options
	 * @param {Function} options.directWrite - Async function (deviceIp, port, fc, address, value, unitId)
	 * @param {Function} options.getDeviceIp - Async function (devId) => { ip, port, id }
	 * @param {Object} options.latestIndicatorState - In-memory polled state cache { [guiId]: { processValue } }
	 * @param {Function} options.logger - Function to log progress messages
	 * @param {Function} options.isAborted - Function returning boolean if test was aborted
	 * @param {Function} options.onStepProgress - Callback for real-time progress events
	 * @param {Function} options.onPauseStateChange - Callback for pause/resume state transitions ({ paused, message })
	 * @param {boolean} [options.skipPauses=false] - Skip bench.pause() calls (for non-interactive runs)
	 */
	constructor(options = {}) {
		this.directWrite = options.directWrite;
		this.getDevice = options.getDeviceIp; // Renamed to getDevice to reflect returning full object
		this.latestIndicatorState = options.latestIndicatorState || {};
		this.logger = options.logger || console.log;
		this.isAborted = options.isAborted || (() => false);
		this.onStepProgress = options.onStepProgress || (() => {});
		this.onPauseStateChange = options.onPauseStateChange || (() => {});
		this.skipPauses = !!options.skipPauses;
		this.hardwareVersion =
			options.hardwareVersion !== undefined && options.hardwareVersion !== null
				? assertHardwareVersion(options.hardwareVersion)
				: null;
		this.locoSelection = resolveLocoSelection(
			extractLocoSelectionInput(options),
		);
		this.locoType = this.locoSelection.id;
		this.auxConverter = this.locoSelection.auxConverter;
		this.dbrType = this.locoSelection.dbrType;

		// Track all written signals during this sequence run for Safe Teardown
		this.energizedSignals = new Map(); // signalTag -> { target, value }
		this.stepAuditLogs = [];

		// Pause & abort control state
		this._aborted = false;
		this.isPaused = false;
		this._pauseResolve = null;
		this._pauseReject = null;
		this._pausePromise = null;
		this._pauseRequested = false;
		this._pauseMessage = null;
	}

	get pauseMessage() {
		return this._pauseMessage;
	}

	_checkAbort() {
		if (this._aborted || this.isAborted()) {
			throw new AbortError(
				"Test sequence aborted by operator / emergency stop.",
			);
		}
	}

	async _checkPause(options = {}) {
		if (options?.ignoreAbort) return;
		this._checkAbort();
		if (options?.ignorePause) return;
		if (this._pauseRequested) {
			const msg = this._pauseMessage || "Paused by operator";
			this._pauseRequested = false;
			await this.pause(msg);
		} else if (this._pausePromise) {
			await this._pausePromise;
		}
	}

	/**
	 * Pause sequence execution for technician inspection until resume() or abortPause()/abort() is called.
	 *
	 * @param {string} [message="Paused for inspection. Click Resume to continue."] - Technician inspection prompt
	 */
	async pause(message = "Paused for inspection. Click Resume to continue.") {
		this._checkAbort();
		const pauseMsg =
			typeof message === "string" && message.trim().length > 0
				? message.trim()
				: "Paused for inspection. Click Resume to continue.";

		if (this.skipPauses) {
			this.log(`PAUSE SKIPPED: ${pauseMsg}`);
			return;
		}

		if (this._pausePromise) {
			return this._pausePromise;
		}

		this._pauseRequested = false;
		this.isPaused = true;
		this._pauseMessage = pauseMsg;

		this.log(`PAUSED: ${pauseMsg}`);
		this.onPauseStateChange({ paused: true, message: pauseMsg });

		let abortCheckTimer = null;
		try {
			// Guard against synchronous abort triggered inside onPauseStateChange
			this._checkAbort();

			const pausePromise = new Promise((resolve, reject) => {
				this._pauseResolve = resolve;
				this._pauseReject = reject;

				// Poll external isAborted() every 50ms as a safety net while paused
				abortCheckTimer = setInterval(() => {
					if (this._aborted || this.isAborted()) {
						if (this._pauseReject) {
							const rejectPause = this._pauseReject;
							this._pauseResolve = null;
							this._pauseReject = null;
							rejectPause(
								new AbortError(
									"Test sequence aborted by operator / emergency stop.",
								),
							);
						}
					}
				}, 50);
			});

			this._pausePromise = pausePromise;
			await pausePromise;
		} finally {
			if (abortCheckTimer !== null) {
				clearInterval(abortCheckTimer);
				abortCheckTimer = null;
			}
			this.isPaused = false;
			this._pauseRequested = false;
			this._pauseMessage = null;
			this._pauseResolve = null;
			this._pauseReject = null;
			this._pausePromise = null;
			this.onPauseStateChange({ paused: false, message: null });
		}
	}

	/**
	 * Request a clean pause at the next harness checkpoint (set, pulse, wait, expect, expectAny).
	 *
	 * @param {string} [message="Paused by operator"]
	 */
	requestPause(message = "Paused by operator") {
		if (this._aborted || this.isAborted()) {
			return false;
		}
		if (this.isPaused) {
			return true;
		}
		const pauseMsg =
			typeof message === "string" && message.trim().length > 0
				? message.trim()
				: "Paused by operator";
		this._pauseRequested = true;
		this._pauseMessage = pauseMsg;
		return true;
	}

	/**
	 * Resume execution from an active pause or cancel a pending pause request.
	 */
	resume() {
		if (this.isPaused && this._pauseResolve) {
			const resolve = this._pauseResolve;
			this._pauseResolve = null;
			this._pauseReject = null;
			this.log("RESUMED by operator.");
			resolve();
			return true;
		}
		if (this._pauseRequested) {
			this._pauseRequested = false;
			this._pauseMessage = null;
			return true;
		}
		return false;
	}

	/**
	 * Immediately reject an active pause with AbortError.
	 */
	abortPause() {
		if (this.isPaused && this._pauseReject) {
			const reject = this._pauseReject;
			this._pauseResolve = null;
			this._pauseReject = null;
			reject(
				new AbortError("Test sequence aborted by operator / emergency stop."),
			);
		}
	}

	/**
	 * Immediately abort the harness and unblock any active pause with AbortError.
	 */
	abort() {
		this._aborted = true;
		this._pauseRequested = false;
		this.abortPause();
		this.isPaused = false;
		this._pauseMessage = null;
	}

	/**
	 * Set a stimulus signal (I-xx) or analog channel to a given value.
	 *
	 * @param {string} signalTag - E.g. "I-00", "I-35", "BATTERY_VOLTAGE"
	 * @param {number|boolean} value - Target value (1/0, true/false, or voltage)
	 * @param {string} [comment] - Human readable note
	 * @param {object} [options] - Execution options (e.g. { ignoreAbort: true })
	 */
	async set(signalTag, value, comment = "", options = {}) {
		if (!options?.ignoreAbort) await this._checkPause(options);
		const target = resolveSignal(signalTag, this.hardwareVersion);
		const numericVal =
			typeof value === "boolean" ? (value ? 1 : 0) : Number(value);

		const rawDevice = await this.getDevice(target.devId); // Get full device object or string IP
		const device =
			typeof rawDevice === "string"
				? { ip: rawDevice, port: 502, id: target.devId }
				: rawDevice;
		if (!device || !device.ip || !device.port) {
			throw new Error(
				`Cannot write signal ${signalTag}: Device ${target.devId} is offline or not configured`,
			);
		}

		const t0 = Date.now();
		let fc = "writeCoil";
		if (target.type === "analog-out") {
			fc = "writeRegister";
		}

		const res = await this.directWrite({
			ip: device.ip,
			port: device.port, // Use device's port
			fc,
			address: target.address,
			value: numericVal,
			unitId: target.devId,
		});

		if (!res || !res.success) {
			const err = res && res.error ? res.error : "Modbus direct write failed";
			throw new Error(`Failed to set ${signalTag} to ${value}: ${err}`);
		}

		const elapsed = Date.now() - t0;
		if (numericVal !== 0) {
			this.energizedSignals.set(target.tag, { target, value: numericVal });
		} else {
			this.energizedSignals.delete(target.tag);
		}

		this.log(
			`SET ${signalTag} (${target.tag}) = ${numericVal} (${elapsed}ms)${comment ? ` [${comment}]` : ""}`,
		);

		// Mirror to Card 7 redundant twin when hardwareVersion ('v2' | 'v3') is active
		if (
			this.hardwareVersion &&
			options?.mirrorRedundant !== false &&
			target.type === "stimulus"
		) {
			const twins = getRedundantTwins(target.tag, this.hardwareVersion);
			for (const twinTag of twins) {
				await this.set(
					twinTag,
					numericVal,
					`RDT ${this.hardwareVersion.toUpperCase()} mirror of ${target.tag}`,
					{ ...options, mirrorRedundant: false, ignorePause: true },
				);
			}
		}

		return { success: true, elapsed };
	}

	/**
	 * Pulse a digital stimulus signal High (1) for durationMs, then automatically revert to Low (0).
	 *
	 * @param {string} signalTag - E.g. "I-01" (BP1DJ), "I-26" (MP+)
	 * @param {number} value - Active pulse value (default 1)
	 * @param {number} durationMs - Pulse duration in milliseconds
	 * @param {string} [comment] - Human readable note
	 */
	async pulse(signalTag, value, durationMs, comment = "") {
		await this._checkPause();
		this.log(
			`PULSE START: ${signalTag} = ${value} for ${durationMs}ms${comment ? ` [${comment}]` : ""}`,
		);
		await this.set(signalTag, value, `${comment} (pulse start)`);
		await this.wait(durationMs);
		await this.set(signalTag, 0, `${comment} (pulse end)`);
		this.log(`PULSE END: ${signalTag} reverted to 0`);
	}

	/**
	 * Non-blocking delay with abort & pause polling every 50ms.
	 *
	 * @param {number} ms - Milliseconds to sleep
	 */
	async wait(ms) {
		await this._checkPause();
		let start = Date.now();
		while (Date.now() - start < ms) {
			this._checkAbort();
			if (this._pauseRequested || this._pausePromise) {
				const pausedAt = Date.now();
				await this._checkPause();
				start += Date.now() - pausedAt;
			}
			const remaining = ms - (Date.now() - start);
			const chunk = Math.min(remaining, 50);
			if (chunk <= 0) break;
			await new Promise((resolve) => setTimeout(resolve, chunk));
		}
	}

	/**
	 * Read the latest process value for a signal from the real-time cache.
	 *
	 * @param {string} signalTag - E.g. "O-00", "O-28", "I-00"
	 * @returns {number|null} Current value (1, 0, float, or null if unpolled)
	 */
	async read(signalTag) {
		const target = resolveSignal(signalTag, this.hardwareVersion);
		const cached = this.latestIndicatorState[target.guiId];
		if (!cached) return null;
		return cached.processValue;
	}

	/**
	 * Assert that a Response Signal (O-xx) or monitored channel achieves expectedValue within timeoutMs.
	 * Polls the high-speed cache every 50ms.
	 *
	 * @param {string} signalTag - E.g. "O-00" (DJ Coil), "O-28" (LSDJ Lamp)
	 * @param {number|boolean} expectedValue - Expected state (1 or 0)
	 * @param {Object} options - { within: number, desc?: string, pollIntervalMs?: number }
	 */
	async expect(signalTag, expectedValue, options = {}) {
		await this._checkPause();
		const timeoutMs = options.within || 2000;
		const desc = options.desc || "";
		const pollInterval = options.pollIntervalMs || 50;
		const expectedNum =
			typeof expectedValue === "boolean"
				? expectedValue
					? 1
					: 0
				: Number(expectedValue);

		const target = resolveSignal(signalTag, this.hardwareVersion);
		let startTime = Date.now();

		this.log(
			`EXPECT: Awaiting ${signalTag} == ${expectedNum} (within ${timeoutMs}ms)${desc ? ` [${desc}]` : ""}`,
		);

		while (Date.now() - startTime <= timeoutMs) {
			this._checkAbort();
			if (this._pauseRequested || this._pausePromise) {
				const pausedAt = Date.now();
				await this._checkPause();
				startTime += Date.now() - pausedAt;
			}
			const cached = this.latestIndicatorState[target.guiId];
			const currentVal = cached
				? cached.processValue != null
					? Number(cached.processValue)
					: null
				: null;

			// Check equality
			if (currentVal === expectedNum) {
				const elapsed = Date.now() - startTime;
				this.log(`PASS: ${signalTag} reached ${expectedNum} in ${elapsed}ms`);
				return { passed: true, elapsed, value: currentVal };
			}

			// Broadcast live countdown progress to UI
			const elapsed = Date.now() - startTime;
			this.onStepProgress({
				type: "expect-waiting",
				signalTag,
				expectedValue: expectedNum,
				currentValue: currentVal,
				elapsed,
				timeoutMs,
			});

			await new Promise((resolve) => setTimeout(resolve, pollInterval));
		}

		// Timeout expired without reaching target state
		const totalElapsed = Date.now() - startTime;
		const finalCached = this.latestIndicatorState[target.guiId];
		const finalVal = finalCached ? finalCached.processValue : "UNKNOWN";

		const errorMsg = `EXPECT FAILED: ${signalTag} failed to reach ${expectedNum} within ${timeoutMs}ms (current: ${finalVal}, elapsed: ${totalElapsed}ms)${desc ? ` [${desc}]` : ""}`;
		this.log(`FAIL: ${errorMsg}`);

		throw new AssertionError(errorMsg, {
			signalTag,
			expectedValue: expectedNum,
			actualValue: finalVal,
			timeoutMs,
			elapsedMs: totalElapsed,
			desc,
		});
	}

	/**
	 * Assert that ANY of the given Response Signals (O-xx) achieves expectedValue within timeoutMs.
	 * Useful for pantograph electrovalves where either O-02 (VEPT1) or O-03 (VEPT2) energizes.
	 *
	 * @param {string[]} signalTags - E.g. ["O-02", "O-03"]
	 * @param {number|boolean} expectedValue - Expected state (1 or 0)
	 * @param {Object} options - { within: number, desc?: string, pollIntervalMs?: number }
	 */
	async expectAny(signalTags, expectedValue, options = {}) {
		await this._checkPause();
		if (!Array.isArray(signalTags) || signalTags.length === 0) {
			throw new Error("expectAny requires a non-empty array of signal tags");
		}
		const timeoutMs = options.within || 2000;
		const desc = options.desc || "";
		const pollInterval = options.pollIntervalMs || 50;
		const expectedNum =
			typeof expectedValue === "boolean"
				? expectedValue
					? 1
					: 0
				: Number(expectedValue);

		const targets = signalTags.map((tag) => ({
			signalTag: tag,
			target: resolveSignal(tag, this.hardwareVersion),
		}));
		const label = signalTags.join(" | ");
		let startTime = Date.now();

		this.log(
			`EXPECT ANY: Awaiting (${label}) == ${expectedNum} (within ${timeoutMs}ms)${desc ? ` [${desc}]` : ""}`,
		);

		while (Date.now() - startTime <= timeoutMs) {
			this._checkAbort();
			if (this._pauseRequested || this._pausePromise) {
				const pausedAt = Date.now();
				await this._checkPause();
				startTime += Date.now() - pausedAt;
			}
			for (const { signalTag, target } of targets) {
				const cached = this.latestIndicatorState[target.guiId];
				const currentVal = cached
					? cached.processValue != null
						? Number(cached.processValue)
						: null
					: null;
				if (currentVal === expectedNum) {
					const elapsed = Date.now() - startTime;
					this.log(`PASS: ${signalTag} reached ${expectedNum} in ${elapsed}ms`);
					return {
						passed: true,
						elapsed,
						matchedSignal: signalTag,
						value: currentVal,
					};
				}
			}

			const elapsed = Date.now() - startTime;
			this.onStepProgress({
				type: "expect-waiting",
				signalTag: label,
				expectedValue: expectedNum,
				currentValue: null,
				elapsed,
				timeoutMs,
			});

			await new Promise((resolve) => setTimeout(resolve, pollInterval));
		}

		const totalElapsed = Date.now() - startTime;
		const snapshot = targets
			.map(({ signalTag, target }) => {
				const c = this.latestIndicatorState[target.guiId];
				return `${signalTag}=${c ? c.processValue : "UNKNOWN"}`;
			})
			.join(", ");
		const errorMsg = `EXPECT ANY FAILED: None of (${label}) reached ${expectedNum} within ${timeoutMs}ms (${snapshot}, elapsed: ${totalElapsed}ms)${desc ? ` [${desc}]` : ""}`;
		this.log(`FAIL: ${errorMsg}`);

		throw new AssertionError(errorMsg, {
			signalTag: label,
			expectedValue: expectedNum,
			actualValue: snapshot,
			timeoutMs,
			elapsedMs: totalElapsed,
			desc,
		});
	}

	/**
	 * Synchronous custom assertion helper.
	 */
	assert(condition, failureMessage) {
		this._checkAbort();
		if (!condition) {
			throw new AssertionError(
				failureMessage || "Custom assertion condition failed",
			);
		}
	}

	/**
	 * Append a log milestone.
	 */
	log(message) {
		const timestamp = new Date().toISOString().substring(11, 23);
		const formatted = `[${timestamp}] [Harness] ${message}`;
		this.logger(formatted);
		this.stepAuditLogs.push({ timestamp: Date.now(), message });
	}

	/**
	 * Post-Sequence Safe Teardown Protocol (ADR 0003)
	 * Drives all energized stimulus, analog, and control signals back to 0V / Default State.
	 * Safe de-energization order:
	 *   1. analog-out (e.g. AO-CH-1 / 110VAC OHE) ramped to 0 FIRST
	 *   2. control (e.g. EN_AMP_1 / 1 EN amplifier switch) disabled SECOND
	 *   3. stimulus (digital inputs I-xx) driven to 0 LAST
	 */
	async teardown() {
		this._pauseRequested = false;
		this.isPaused = false;
		this._pauseMessage = null;
		this.log(
			"Executing Post-Sequence Safe Teardown (analog -> amp enable -> digital outputs to 0)...",
		);
		const typeOrder = { "analog-out": 0, control: 1, stimulus: 2 };
		const tags = Array.from(this.energizedSignals.entries())
			.sort(([, a], [, b]) => {
				const pa = typeOrder[a.target.type] ?? 3;
				const pb = typeOrder[b.target.type] ?? 3;
				return pa - pb;
			})
			.map(([tag]) => tag);

		for (const tag of tags) {
			if (!this.energizedSignals.has(tag)) continue;
			try {
				await this.set(tag, 0, "Safe Teardown", { ignoreAbort: true });
			} catch (err) {
				this.log(`Warning during teardown for ${tag}: ${err.message}`);
			}
		}

		this.energizedSignals.clear();
		this.log("Safe Teardown completed. All outputs de-energized.");
	}
}

module.exports = {
	TestbenchHarness,
	AssertionError,
	AbortError,
};
