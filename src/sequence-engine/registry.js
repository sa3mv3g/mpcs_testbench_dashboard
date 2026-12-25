/**
 * Action Sequence Registry
 *
 * Discovers and registers test suite definitions in src/sequences/.
 *
 * Adheres to:
 * - plans/action-sequence-engine-plan.md
 */

const fs = require("fs");
const Module = require("module");
const path = require("path");
const log = require("electron-log");

class SequenceRegistry {
	constructor(sequencesDir) {
		this.sequencesDir = sequencesDir || path.join(__dirname, "..", "sequences");
		this.sequences = new Map(); // id -> sequence definition
		this.builtInIds = new Set(); // built-in sequence IDs loaded from sequencesDir
		this.customSequences = new Map(); // id -> custom sequence definition
	}

	/**
	 * Validate a sequence definition object structure.
	 * Throws a descriptive Error if the sequence definition is invalid.
	 *
	 * @param {Object} sequenceDef
	 * @param {string} [sourceName]
	 */
	validateSequence(sequenceDef, sourceName = "Sequence file") {
		if (
			!sequenceDef ||
			typeof sequenceDef !== "object" ||
			Array.isArray(sequenceDef)
		) {
			throw new Error(
				`${sourceName} must export a sequence definition object (module.exports = { id, name, steps }).`,
			);
		}

		if (typeof sequenceDef.id !== "string" || sequenceDef.id.trim() === "") {
			throw new Error(
				`${sourceName} must define a non-empty string "id" property.`,
			);
		}

		if (
			sequenceDef.name !== undefined &&
			(typeof sequenceDef.name !== "string" || sequenceDef.name.trim() === "")
		) {
			throw new Error(
				`${sourceName} has an invalid "name" property (must be a non-empty string).`,
			);
		}

		if (
			sequenceDef.type !== undefined &&
			typeof sequenceDef.type !== "string"
		) {
			throw new Error(
				`${sourceName} has an invalid "type" property (must be a string).`,
			);
		}

		const hasSteps = sequenceDef.steps !== undefined;
		const hasRun = typeof sequenceDef.run === "function";

		if (hasSteps) {
			if (!Array.isArray(sequenceDef.steps) || sequenceDef.steps.length === 0) {
				throw new Error(`${sourceName} must define a non-empty "steps" array.`);
			}
			for (let i = 0; i < sequenceDef.steps.length; i++) {
				const step = sequenceDef.steps[i];
				if (!step || typeof step !== "object" || Array.isArray(step)) {
					throw new Error(
						`${sourceName} step #${i + 1} must be a valid step object.`,
					);
				}
				if (step.name !== undefined && typeof step.name !== "string") {
					throw new Error(
						`${sourceName} step #${i + 1} has an invalid "name" property (must be a string).`,
					);
				}
				if (typeof step.run !== "function" && typeof step.fn !== "function") {
					throw new Error(
						`${sourceName} step #${i + 1} ("${step.name || `Step ${i + 1}`}") must define an executable run(bench) function.`,
					);
				}
			}
		} else if (!hasRun) {
			throw new Error(
				`${sourceName} must export either a non-empty "steps" array or a top-level "run(bench)" function.`,
			);
		}
	}

	/**
	 * Build a summary descriptor for a registered sequence definition.
	 */
	_toSummary(id, seq) {
		const summary = {
			id,
			name: seq.name || id,
			type: seq.type || "positive",
			category:
				seq.category ||
				(seq.isCustom
					? "Custom Sequences"
					: seq.type === "negative"
						? "Fault Injection"
						: "Subsystem Test"),
			description: seq.description || "",
			stepCount: seq.steps ? seq.steps.length : 1,
			estimatedDurationMs: seq.estimatedDurationMs || 0,
			isCustom: !!seq.isCustom,
		};
		if (seq.customFilePath) {
			summary.customFilePath = seq.customFilePath;
			summary.fileName = path.basename(seq.customFilePath);
		}
		return summary;
	}

	/**
	 * Scan directory and load all .js test sequence modules.
	 * Preserves any previously imported custom sequences.
	 */
	loadAll() {
		this.sequences.clear();
		this.builtInIds.clear();

		if (!fs.existsSync(this.sequencesDir)) {
			try {
				fs.mkdirSync(this.sequencesDir, { recursive: true });
			} catch (err) {
				log.error(
					`[SequenceRegistry] Failed to create sequences dir: ${err.message}`,
				);
				for (const [id, customSeq] of this.customSequences.entries()) {
					this.sequences.set(id, customSeq);
				}
				return;
			}
		}

		try {
			const files = fs
				.readdirSync(this.sequencesDir)
				.filter((f) => f.endsWith(".js") && !f.startsWith("common-"));

			for (const file of files) {
				try {
					const filePath = path.join(this.sequencesDir, file);
					// Delete require cache so live development reloads fresh files
					delete require.cache[require.resolve(filePath)];
					const seq = require(filePath);

					if (seq && seq.id && (seq.steps || typeof seq.run === "function")) {
						this.register(seq);
						this.builtInIds.add(seq.id);
					} else {
						log.warn(
							`[SequenceRegistry] File ${file} does not export a valid sequence definition`,
						);
					}
				} catch (err) {
					log.error(
						`[SequenceRegistry] Error loading sequence from ${file}:`,
						err,
					);
				}
			}

			log.info(
				`[SequenceRegistry] Loaded ${this.sequences.size} sequence(s) from ${this.sequencesDir}`,
			);
		} catch (err) {
			log.error("[SequenceRegistry] Error scanning sequences directory:", err);
		}

		// Restore imported custom sequences alongside built-in sequences
		for (const [id, customSeq] of this.customSequences.entries()) {
			if (!this.builtInIds.has(id)) {
				this.sequences.set(id, customSeq);
			}
		}
	}

	/**
	 * Dynamically load, validate, and register a custom .js sequence file from disk.
	 *
	 * @param {string} filePath - Path to the custom .js sequence module
	 * @returns {Object} Summary descriptor for the loaded custom sequence
	 */
	loadCustomFile(filePath) {
		if (typeof filePath !== "string" || filePath.trim() === "") {
			throw new Error("A valid sequence file path is required.");
		}

		const resolvedPath = path.resolve(filePath);
		if (path.extname(resolvedPath).toLowerCase() !== ".js") {
			throw new Error("Custom sequence file must have a .js extension.");
		}

		if (!fs.existsSync(resolvedPath)) {
			throw new Error(`Custom sequence file not found: ${resolvedPath}`);
		}

		let stat;
		try {
			stat = fs.statSync(resolvedPath);
		} catch (err) {
			throw new Error(
				`Unable to access custom sequence file "${resolvedPath}": ${err.message}`,
			);
		}
		if (!stat.isFile()) {
			throw new Error(`Custom sequence path is not a file: ${resolvedPath}`);
		}

		let rawSeq;
		try {
			const sourceCode = fs.readFileSync(resolvedPath, "utf8");
			const customModule = new Module(resolvedPath, module);
			customModule.filename = resolvedPath;
			customModule.paths = Module._nodeModulePaths(path.dirname(resolvedPath));
			customModule._compile(sourceCode, resolvedPath);
			rawSeq = customModule.exports;
		} catch (err) {
			throw new Error(
				`Failed to load custom sequence "${path.basename(resolvedPath)}": ${err.message}`,
			);
		}

		const fileName = path.basename(resolvedPath);
		this.validateSequence(rawSeq, fileName);

		const normalizedId = rawSeq.id.trim();
		if (this.builtInIds.has(normalizedId)) {
			throw new Error(
				`Sequence ID "${normalizedId}" conflicts with a built-in sequence. Please choose a unique id.`,
			);
		}

		const customSeq = {
			...rawSeq,
			id: normalizedId,
			name: (rawSeq.name || normalizedId).trim(),
			type: rawSeq.type || "positive",
			category: rawSeq.category || "Custom Sequences",
			description: rawSeq.description || "",
			isCustom: true,
			customFilePath: resolvedPath,
		};

		this.customSequences.set(customSeq.id, customSeq);
		this.register(customSeq);
		log.info(
			`[SequenceRegistry] Registered custom sequence "${customSeq.id}" (${customSeq.name}) from ${resolvedPath}`,
		);

		return this._toSummary(customSeq.id, customSeq);
	}

	/**
	 * Remove a previously imported custom sequence by ID.
	 */
	removeCustomSequence(id) {
		if (!this.customSequences.has(id)) return false;
		this.customSequences.delete(id);
		if (!this.builtInIds.has(id)) {
			this.sequences.delete(id);
		}
		return true;
	}

	register(sequenceDef) {
		if (!sequenceDef.id) {
			throw new Error("Sequence definition must have an id");
		}
		this.sequences.set(sequenceDef.id, sequenceDef);
	}

	get(id) {
		return this.sequences.get(id);
	}

	getSerializable(id) {
		const rawSeq = this.sequences.get(id);
		if (!rawSeq) return null;

		// Create a deep copy to avoid modifying the original sequence definition
		const serializableSeq = JSON.parse(JSON.stringify(rawSeq));

		// Remove the top-level 'run' function if it exists
		if (typeof serializableSeq.run === "function") {
			delete serializableSeq.run;
		}

		// Iterate through steps and remove 'action' functions
		if (serializableSeq.steps && Array.isArray(serializableSeq.steps)) {
			serializableSeq.steps.forEach((step) => {
				if (typeof step.action === "function") {
					delete step.action;
				}
			});
		}

		return serializableSeq;
	}

	list() {
		const result = [];
		for (const [id, seq] of this.sequences.entries()) {
			result.push(this._toSummary(id, seq));
		}
		return result;
	}
}

module.exports = {
	SequenceRegistry,
};
