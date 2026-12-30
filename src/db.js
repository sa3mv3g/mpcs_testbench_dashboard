const sqlite3 = require("sqlite3").verbose();
const log = require("electron-log");
const interlockEngine = require("./interlock-engine");

let db;

function initDatabase(dbPath) {
	return new Promise((resolve, reject) => {
		db = new sqlite3.Database(dbPath, (err) => {
			if (err) {
				log.error("Failed to connect to database", err);
				return reject(err);
			}
			log.info(`Connected to SQLite database at ${dbPath}`);

			// Create necessary tables if they don't exist
			db.serialize(() => {
				db.run(`CREATE TABLE IF NOT EXISTS mapped_signals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    label TEXT,
                    type TEXT,
                    encoding TEXT,
                    device_id INTEGER,
                    read_reg_id INTEGER,
                    cal_scale_reg_id INTEGER,
                    cal_offset_reg_id INTEGER,
                    cal_deadzone_reg_id INTEGER,
                    FOREIGN KEY(device_id) REFERENCES device_registry(id) ON DELETE CASCADE,
                    FOREIGN KEY(read_reg_id) REFERENCES device_registers(id) ON DELETE SET NULL,
                    FOREIGN KEY(cal_scale_reg_id) REFERENCES device_registers(id) ON DELETE SET NULL,
                    FOREIGN KEY(cal_offset_reg_id) REFERENCES device_registers(id) ON DELETE SET NULL,
                    FOREIGN KEY(cal_deadzone_reg_id) REFERENCES device_registers(id) ON DELETE SET NULL
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS device_registry (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    display_name TEXT,
                    ip TEXT,
                    port INTEGER,
                    key1 INTEGER,
                    key2 INTEGER
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS calibration_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                    signal_label TEXT,
                    m_value REAL,
                    c_value REAL,
                    deadzone REAL,
                    data_points TEXT
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS manual_dashboard_layout (
                    signal_id INTEGER PRIMARY KEY,
                    pos_x INTEGER DEFAULT 0,
                    pos_y INTEGER DEFAULT 0,
                    FOREIGN KEY(signal_id) REFERENCES mapped_signals(id) ON DELETE CASCADE
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS manual_desired_state (
                    guiId TEXT PRIMARY KEY,
                    value REAL
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS device_registers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    device_id INTEGER,
                    type TEXT,
                    address INTEGER,
                    description TEXT,
                    FOREIGN KEY(device_id) REFERENCES device_registry(id) ON DELETE CASCADE
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS manual_test_metadata (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    mpcs_serial_number TEXT,
                    loco_number TEXT,
                    tested_by TEXT,
                    tester_id TEXT,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS test_session_config (
				                id INTEGER PRIMARY KEY CHECK (id = 1),
				                hardware_version TEXT CHECK (hardware_version IN ('v2', 'v3') OR hardware_version IS NULL),
				                loco_type TEXT NOT NULL DEFAULT 'WAG-5' CHECK (loco_type IN ('WAG-5', 'WAG-7', 'WAP-4', 'WAM-4')),
				                aux_converter TEXT NOT NULL DEFAULT 'ARNO' CHECK (aux_converter IN ('ARNO', 'SIV')),
				                dbr_type TEXT NOT NULL DEFAULT 'Roof-Mounted' CHECK (dbr_type IN ('Roof-Mounted', 'Vertical')),
				                mpcs_serial_number TEXT NOT NULL DEFAULT '',
				                loco_number TEXT NOT NULL DEFAULT '',
				                tested_by TEXT NOT NULL DEFAULT '',
				                tester_id TEXT NOT NULL DEFAULT '',
				                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
				            )`);

				db.run(`CREATE TABLE IF NOT EXISTS manual_recording_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mpcs_serial_number TEXT,
                    loco_number TEXT,
                    tested_by TEXT,
                    tester_id TEXT,
                    start_time DATETIME DEFAULT CURRENT_TIMESTAMP,
                    end_time DATETIME,
                    total_samples INTEGER DEFAULT 0,
                    status TEXT DEFAULT 'RECORDING'
                )`);

				db.run(`CREATE TABLE IF NOT EXISTS manual_recording_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id INTEGER,
                    sample_index INTEGER,
                    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                    data_json TEXT,
                    FOREIGN KEY(session_id) REFERENCES manual_recording_sessions(id) ON DELETE CASCADE
                )`);

				db.run(
					`CREATE TABLE IF NOT EXISTS sequence_run_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sequence_id TEXT NOT NULL,
                    sequence_name TEXT NOT NULL,
                    test_type TEXT DEFAULT 'positive',
                    status TEXT NOT NULL,
                    started_at DATETIME NOT NULL,
                    completed_at DATETIME,
                    duration_ms INTEGER,
                    total_steps INTEGER DEFAULT 0,
                    passed_steps INTEGER DEFAULT 0,
                    failed_step_index INTEGER,
                    failure_reason TEXT,
                    step_details_json TEXT,
                    metadata_json TEXT
                )`,
					(err) => {
						if (err) log.error("Error creating tables", err);
						// Runs after test_session_config creation (serialized), so the
						// one-time legacy migration can safely read/write that table.
						// Interlock tables are created and seeded after the legacy migration.
						// Failures are logged but never block app startup.
						migrateLegacyTestMetadata()
							.then(() => createInterlockTables())
							.then(() => seedDefaultInterlockRulesIfNeeded())
							.then(() => migrateGenericDefaultInterlockNames())
							.catch((err) =>
								log.error("Interlock rules initialisation failed", err),
							)
							.then(() => resolve());
					},
				);
			});
		});
	});
}

function closeDatabase() {
	if (db) {
		db.close();
	}
}

// --- Mapped Signals Operations ---
function getMappedSignals() {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		const query = `
            SELECT 
                m.*,
                d.ip,
                d.port,
                rr.address as read_register,
                sr.address as cal_scale_reg,
                or_reg.address as cal_offset_reg,
                dr.address as cal_deadzone_reg
            FROM mapped_signals m
            JOIN device_registry d ON m.device_id = d.id
            LEFT JOIN device_registers rr ON m.read_reg_id = rr.id
            LEFT JOIN device_registers sr ON m.cal_scale_reg_id = sr.id
            LEFT JOIN device_registers or_reg ON m.cal_offset_reg_id = or_reg.id
            LEFT JOIN device_registers dr ON m.cal_deadzone_reg_id = dr.id
        `;
		db.all(query, (err, rows) => {
			if (err) {
				log.error("Error fetching signals", err);
				resolve([]);
			} else {
				resolve(rows);
			}
		});
	});
}

function addMappedSignal(signal) {
	return new Promise((resolve, reject) => {
		const {
			label,
			type,
			encoding,
			device_id,
			read_reg_id,
			cal_scale_reg_id,
			cal_offset_reg_id,
			cal_deadzone_reg_id,
		} = signal;
		db.run(
			`INSERT INTO mapped_signals (label, type, encoding, device_id, read_reg_id, cal_scale_reg_id, cal_offset_reg_id, cal_deadzone_reg_id) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				label,
				type,
				encoding,
				device_id,
				read_reg_id || null,
				cal_scale_reg_id || null,
				cal_offset_reg_id || null,
				cal_deadzone_reg_id || null,
			],
			function (err) {
				if (err) {
					log.error("Error adding signal", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, id: this.lastID });
				}
			},
		);
	});
}

function updateMappedSignal(signal) {
	return new Promise((resolve, reject) => {
		const {
			id,
			label,
			type,
			encoding,
			device_id,
			read_reg_id,
			cal_scale_reg_id,
			cal_offset_reg_id,
			cal_deadzone_reg_id,
		} = signal;
		db.run(
			`UPDATE mapped_signals SET label = ?, type = ?, encoding = ?, device_id = ?, 
             read_reg_id = ?, cal_scale_reg_id = ?, cal_offset_reg_id = ?, cal_deadzone_reg_id = ? WHERE id = ?`,
			[
				label,
				type,
				encoding,
				device_id,
				read_reg_id || null,
				cal_scale_reg_id || null,
				cal_offset_reg_id || null,
				cal_deadzone_reg_id || null,
				id,
			],
			function (err) {
				if (err) {
					log.error("Error updating signal", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, changes: this.changes });
				}
			},
		);
	});
}

function deleteMappedSignal(id) {
	return new Promise((resolve, reject) => {
		db.run("DELETE FROM mapped_signals WHERE id = ?", [id], function (err) {
			if (err) {
				log.error("Error deleting signal", err);
				resolve({ success: false, error: err.message });
			} else {
				resolve({ success: true, changes: this.changes });
			}
		});
	});
}

function getDevices() {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		db.all("SELECT * FROM device_registry", (err, rows) => {
			if (err) {
				log.error("Error fetching devices", err);
				resolve([]);
			} else {
				resolve(rows);
			}
		});
	});
}

function addDevice(device) {
	return new Promise((resolve, reject) => {
		const { id, display_name, ip, port, key1, key2 } = device;
		if (id) {
			// Attempt to update if ID exists, otherwise insert with ID
			db.get(
				"SELECT id FROM device_registry WHERE id = ?",
				[id],
				(err, row) => {
					if (err) {
						log.error("Error checking device for ID", err);
						return resolve({ success: false, error: err.message });
					}
					if (row) {
						db.run(
							"UPDATE device_registry SET display_name = ?, ip = ?, port = ?, key1 = ?, key2 = ? WHERE id = ?",
							[display_name, ip, port, key1, key2, id],
							function (uErr) {
								if (uErr) {
									log.error("Error updating device on add with ID", uErr);
									return resolve({ success: false, error: uErr.message });
								}
								resolve({ success: true, id });
							},
						);
					} else {
						db.run(
							"INSERT INTO device_registry (id, display_name, ip, port, key1, key2) VALUES (?, ?, ?, ?, ?, ?)",
							[id, display_name, ip, port, key1, key2],
							function (iErr) {
								if (iErr) {
									log.error("Error inserting device with ID", iErr);
									return resolve({ success: false, error: iErr.message });
								}
								resolve({ success: true, id: this.lastID || id });
							},
						);
					}
				},
			);
			return;
		}
		// Original behavior for auto-incrementing ID
		db.run(
			"INSERT INTO device_registry (display_name, ip, port, key1, key2) VALUES (?, ?, ?, ?, ?)",
			[display_name, ip, port, key1, key2],
			function (err) {
				if (err) {
					log.error("Error adding device", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, id: this.lastID });
				}
			},
		);
	});
}

function updateDevice(device) {
	return new Promise((resolve, reject) => {
		const { id, display_name, ip, port, key1, key2 } = device;
		db.run(
			"UPDATE device_registry SET display_name = ?, ip = ?, port = ?, key1 = ?, key2 = ? WHERE id = ?",
			[display_name, ip, port, key1, key2, id],
			function (err) {
				if (err) {
					log.error("Error updating device", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, changes: this.changes });
				}
			},
		);
	});
}

function deleteDevice(id) {
	return new Promise((resolve, reject) => {
		db.run("DELETE FROM device_registry WHERE id = ?", [id], function (err) {
			if (err) {
				log.error("Error deleting device", err);
				resolve({ success: false, error: err.message });
			} else {
				resolve({ success: true, changes: this.changes });
			}
		});
	});
}

function saveCalibrationHistory(history) {
	return new Promise((resolve, reject) => {
		const { signal_label, m_value, c_value, deadzone, data_points } = history;
		db.run(
			"INSERT INTO calibration_history (signal_label, m_value, c_value, deadzone, data_points) VALUES (?, ?, ?, ?, ?)",
			[signal_label, m_value, c_value, deadzone, JSON.stringify(data_points)],
			function (err) {
				if (err) {
					log.error("Error saving calibration history", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, id: this.lastID });
				}
			},
		);
	});
}

function getCalibrationHistory(signal_label) {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		const query = signal_label
			? "SELECT * FROM calibration_history WHERE signal_label = ? ORDER BY timestamp DESC"
			: "SELECT * FROM calibration_history ORDER BY timestamp DESC";
		const params = signal_label ? [signal_label] : [];

		db.all(query, params, (err, rows) => {
			if (err) {
				log.error("Error fetching calibration history", err);
				resolve([]);
			} else {
				// Parse data_points back to object
				rows.forEach((r) => {
					try {
						r.data_points = JSON.parse(r.data_points);
					} catch (e) {}
				});
				resolve(rows);
			}
		});
	});
}

function getLayout() {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		db.all("SELECT * FROM manual_dashboard_layout", (err, rows) => {
			if (err) resolve([]);
			else resolve(rows);
		});
	});
}

function saveLayoutPosition(signal_id, pos_x, pos_y) {
	return new Promise((resolve, reject) => {
		db.run(
			`INSERT INTO manual_dashboard_layout (signal_id, pos_x, pos_y) 
             VALUES (?, ?, ?) 
             ON CONFLICT(signal_id) DO UPDATE SET pos_x=excluded.pos_x, pos_y=excluded.pos_y`,
			[signal_id, pos_x, pos_y],
			function (err) {
				if (err) resolve({ success: false, error: err.message });
				else resolve({ success: true });
			},
		);
	});
}

function clearLayout() {
	return new Promise((resolve, reject) => {
		db.run("DELETE FROM manual_dashboard_layout", function (err) {
			if (err) resolve({ success: false, error: err.message });
			else resolve({ success: true });
		});
	});
}

// --- Device Registers Operations ---
function getDeviceRegisters(device_id) {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		const query = device_id
			? "SELECT * FROM device_registers WHERE device_id = ? ORDER BY address ASC"
			: "SELECT * FROM device_registers ORDER BY address ASC";
		const params = device_id ? [device_id] : [];

		db.all(query, params, (err, rows) => {
			if (err) {
				log.error("Error fetching device registers", err);
				resolve([]);
			} else {
				resolve(rows);
			}
		});
	});
}

function addDeviceRegister(reg) {
	return new Promise((resolve, reject) => {
		const { device_id, type, address, description } = reg;
		db.run(
			"INSERT INTO device_registers (device_id, type, address, description) VALUES (?, ?, ?, ?)",
			[device_id, type, address, description],
			function (err) {
				if (err) resolve({ success: false, error: err.message });
				else resolve({ success: true, id: this.lastID });
			},
		);
	});
}

function updateDeviceRegister(reg) {
	return new Promise((resolve, reject) => {
		const { id, type, address, description } = reg;
		db.run(
			"UPDATE device_registers SET type = ?, address = ?, description = ? WHERE id = ?",
			[type, address, description, id],
			function (err) {
				if (err) resolve({ success: false, error: err.message });
				else resolve({ success: true, changes: this.changes });
			},
		);
	});
}

function deleteDeviceRegister(id) {
	return new Promise((resolve, reject) => {
		db.run("DELETE FROM device_registers WHERE id = ?", [id], function (err) {
			if (err) resolve({ success: false, error: err.message });
			else resolve({ success: true, changes: this.changes });
		});
	});
}

// --- Manual Desired State Operations ---
function getDesiredStates() {
	return new Promise((resolve, reject) => {
		if (!db) return resolve({});
		db.all("SELECT * FROM manual_desired_state", (err, rows) => {
			if (err) {
				log.error("Error fetching desired states", err);
				resolve({});
			} else {
				const states = {};
				for (const r of rows) {
					states[r.guiId] = r.value;
				}
				resolve(states);
			}
		});
	});
}

function setDesiredState(guiId, value) {
	return new Promise((resolve, reject) => {
		db.run(
			`INSERT INTO manual_desired_state (guiId, value) VALUES (?, ?)
             ON CONFLICT(guiId) DO UPDATE SET value=excluded.value`,
			[guiId, value],
			function (err) {
				if (err) {
					log.error("Error setting desired state", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true });
				}
			},
		);
	});
}

function setDesiredStatesBatch(entries) {
	return new Promise((resolve, reject) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		if (!Array.isArray(entries) || entries.length === 0) {
			return resolve({ success: true });
		}
		db.serialize(() => {
			db.run("BEGIN TRANSACTION");
			const stmt = db.prepare(
				`INSERT INTO manual_desired_state (guiId, value) VALUES (?, ?)
                 ON CONFLICT(guiId) DO UPDATE SET value=excluded.value`,
			);
			for (const entry of entries) {
				if (!entry || typeof entry.guiId === "undefined") continue;
				stmt.run(entry.guiId, Number(entry.value));
			}
			stmt.finalize((err) => {
				if (err) {
					db.run("ROLLBACK");
					log.error(
						"Failed to finalize setDesiredStatesBatch transaction",
						err,
					);
					return resolve({ success: false, error: err.message });
				}
				db.run("COMMIT", (commitErr) => {
					if (commitErr) {
						log.error(
							"Failed to commit setDesiredStatesBatch transaction",
							commitErr,
						);
						resolve({ success: false, error: commitErr.message });
					} else {
						log.info(
							`setDesiredStatesBatch successfully upserted ${entries.length} entries.`,
						);
						resolve({ success: true });
					}
				});
			});
		});
	});
}

const ALL_OUTPUT_GUI_IDS = [];
for (let i = 1; i <= 8; i++) {
	for (let j = 0; j < 16; j++) {
		ALL_OUTPUT_GUI_IDS.push(`do-${i}-${j}`);
	}
}
ALL_OUTPUT_GUI_IDS.push(
	"en_amp-1",
	"ao-1-0",
	"ao-2-0",
	"ao-3-0",
	"ao-4-0",
	"ao-1-3",
	"ao-1-6",
	"ao-1-9",
);

function resetAllDesiredStates(overrides = {}) {
	return new Promise((resolve, reject) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		const safeOverrides =
			overrides && typeof overrides === "object" ? overrides : {};
		db.serialize(() => {
			db.run("BEGIN TRANSACTION");
			const stmt = db.prepare(
				`INSERT INTO manual_desired_state (guiId, value) VALUES (?, ?)
                 ON CONFLICT(guiId) DO UPDATE SET value=excluded.value`,
			);
			for (const guiId of ALL_OUTPUT_GUI_IDS) {
				const val = Object.prototype.hasOwnProperty.call(safeOverrides, guiId)
					? Number(safeOverrides[guiId])
					: 0;
				stmt.run(guiId, val);
			}
			stmt.finalize((err) => {
				if (err) {
					db.run("ROLLBACK");
					log.error(
						"Failed to finalize resetAllDesiredStates transaction",
						err,
					);
					return resolve({ success: false, error: err.message });
				}
				db.run("COMMIT", (commitErr) => {
					if (commitErr) {
						log.error(
							"Failed to commit resetAllDesiredStates transaction",
							commitErr,
						);
						resolve({ success: false, error: commitErr.message });
					} else {
						const nonZeroCount = Object.values(safeOverrides).filter(
							(v) => Number(v) !== 0,
						).length;
						log.info(
							`resetAllDesiredStates successfully upserted ${ALL_OUTPUT_GUI_IDS.length} outputs (${nonZeroCount} non-zero).`,
						);
						resolve({ success: true });
					}
				});
			});
		});
	});
}

// --- Test Session Config (singleton, Single Source of Truth) ---
const SESSION_HARDWARE_VERSIONS = ["v2", "v3"];
const SESSION_LOCO_TYPES = ["WAG-5", "WAG-7", "WAP-4", "WAM-4"];
const SESSION_AUX_CONVERTERS = ["ARNO", "SIV"];
const SESSION_DBR_TYPES = ["Roof-Mounted", "Vertical"];
const SESSION_DEFAULTS = {
	loco_type: "WAG-5",
	aux_converter: "ARNO",
	dbr_type: "Roof-Mounted",
};
const SESSION_TEXT_FIELDS = {
	mpcs_serial_number: { label: "MPCS Serial Number", max: 80 },
	loco_number: { label: "LOCO Number", max: 80 },
	tested_by: { label: "Tested By", max: 80 },
	tester_id: { label: "Tester ID", max: 40 },
};

function pickEnum(raw, allowed) {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return allowed.includes(trimmed) ? trimmed : null;
}

/**
 * Validates the 8 session-constant fields.
 * @returns {{ valid: boolean, fieldErrors: Record<string,string>, value: Object }}
 */
function validateSessionConfig(payload) {
	const src = payload && typeof payload === "object" ? payload : {};
	const fieldErrors = {};
	const value = {};

	const hw =
		typeof src.hardware_version === "string"
			? src.hardware_version.trim().toLowerCase()
			: "";
	if (SESSION_HARDWARE_VERSIONS.includes(hw)) {
		value.hardware_version = hw;
	} else {
		fieldErrors.hardware_version =
			"Select MPCS V2 or V3 hardware specification.";
	}

	const enumFields = [
		[
			"loco_type",
			SESSION_LOCO_TYPES,
			"Select a valid locomotive type (WAG-5, WAG-7, WAP-4 or WAM-4).",
		],
		[
			"aux_converter",
			SESSION_AUX_CONVERTERS,
			"Select a valid aux converter (ARNO or SIV).",
		],
		[
			"dbr_type",
			SESSION_DBR_TYPES,
			"Select a valid DBR type (Roof-Mounted or Vertical).",
		],
	];
	for (const [key, allowed, message] of enumFields) {
		const picked = pickEnum(src[key], allowed);
		if (picked) value[key] = picked;
		else fieldErrors[key] = message;
	}

	for (const [key, meta] of Object.entries(SESSION_TEXT_FIELDS)) {
		const raw = typeof src[key] === "string" ? src[key].trim() : "";
		if (!raw) fieldErrors[key] = `${meta.label} is required.`;
		else if (raw.length > meta.max)
			fieldErrors[key] = `${meta.label} must be at most ${meta.max} characters.`;
		else value[key] = raw;
	}

	return { valid: Object.keys(fieldErrors).length === 0, fieldErrors, value };
}

function rowToSessionConfig(row) {
	return {
		hardware_version: row.hardware_version || null,
		loco_type: row.loco_type || SESSION_DEFAULTS.loco_type,
		aux_converter: row.aux_converter || SESSION_DEFAULTS.aux_converter,
		dbr_type: row.dbr_type || SESSION_DEFAULTS.dbr_type,
		mpcs_serial_number: row.mpcs_serial_number || "",
		loco_number: row.loco_number || "",
		tested_by: row.tested_by || "",
		tester_id: row.tester_id || "",
		updated_at: row.updated_at || null,
	};
}

/**
 * Returns the persisted session row, or null when no session has ever been saved.
 * `hardware_version` may be null for rows migrated from legacy metadata.
 */
function getSessionConfig() {
	return new Promise((resolve) => {
		if (!db) return resolve(null);
		db.get("SELECT * FROM test_session_config WHERE id = 1", (err, row) => {
			if (err || !row) return resolve(null);
			resolve(rowToSessionConfig(row));
		});
	});
}

/**
 * Validates and persists the full 8-field session. Also mirrors the provenance
 * fields to legacy manual_test_metadata so older readers stay consistent.
 */
function saveSessionConfig(payload) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({
				success: false,
				code: "DB_NOT_INITIALIZED",
				error: "Database not initialized",
			});
		const validation = validateSessionConfig(payload);
		if (!validation.valid) {
			return resolve({
				success: false,
				code: "VALIDATION_ERROR",
				fieldErrors: validation.fieldErrors,
				error: "Session configuration is incomplete or invalid.",
			});
		}
		const v = validation.value;
		db.run(
			`INSERT INTO test_session_config (id, hardware_version, loco_type, aux_converter, dbr_type, mpcs_serial_number, loco_number, tested_by, tester_id, updated_at)
             VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
                hardware_version=excluded.hardware_version,
                loco_type=excluded.loco_type,
                aux_converter=excluded.aux_converter,
                dbr_type=excluded.dbr_type,
                mpcs_serial_number=excluded.mpcs_serial_number,
                loco_number=excluded.loco_number,
                tested_by=excluded.tested_by,
                tester_id=excluded.tester_id,
                updated_at=CURRENT_TIMESTAMP`,
			[
				v.hardware_version,
				v.loco_type,
				v.aux_converter,
				v.dbr_type,
				v.mpcs_serial_number,
				v.loco_number,
				v.tested_by,
				v.tester_id,
			],
			(err) => {
				if (err) {
					log.error("Error saving session config", err);
					return resolve({ success: false, error: err.message });
				}
				writeLegacyMetadata(v).then(async () => {
					const session = await getSessionConfig();
					resolve({ success: true, session });
				});
			},
		);
	});
}

function provenanceValues(meta) {
	const m = meta || {};
	return [
		m.mpcs_serial_number || "",
		m.loco_number || "",
		m.tested_by || "",
		m.tester_id || "",
	];
}

/** Mirrors provenance into legacy manual_test_metadata (kept for compatibility). */
function writeLegacyMetadata(meta) {
	return new Promise((resolve) => {
		const [mpcs_serial_number, loco_number, tested_by, tester_id] =
			provenanceValues(meta);
		db.run(
			`INSERT INTO manual_test_metadata (id, mpcs_serial_number, loco_number, tested_by, tester_id, updated_at)
             VALUES (1, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
                mpcs_serial_number=excluded.mpcs_serial_number,
                loco_number=excluded.loco_number,
                tested_by=excluded.tested_by,
                tester_id=excluded.tester_id,
                updated_at=CURRENT_TIMESTAMP`,
			[mpcs_serial_number, loco_number, tested_by, tester_id],
			(err) => {
				if (err) log.error("Error mirroring legacy test metadata", err);
				resolve();
			},
		);
	});
}

/**
 * One-time, idempotent migration: if test_session_config has no row and the legacy
 * manual_test_metadata has one, copy provenance across. hardware_version stays NULL
 * to force explicit V2/V3 confirmation on first launch after upgrade.
 */
function migrateLegacyTestMetadata() {
	return new Promise((resolve) => {
		if (!db) return resolve();
		db.get("SELECT id FROM test_session_config WHERE id = 1", (err, row) => {
			if (err) {
				log.error("Session migration check failed", err);
				return resolve();
			}
			if (row) return resolve();
			db.get("SELECT * FROM manual_test_metadata WHERE id = 1", (lErr, legacy) => {
				if (lErr || !legacy) return resolve();
				db.run(
					`INSERT INTO test_session_config (id, hardware_version, loco_type, aux_converter, dbr_type, mpcs_serial_number, loco_number, tested_by, tester_id, updated_at)
                     VALUES (1, NULL, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
					[
						SESSION_DEFAULTS.loco_type,
						SESSION_DEFAULTS.aux_converter,
						SESSION_DEFAULTS.dbr_type,
						legacy.mpcs_serial_number || "",
						legacy.loco_number || "",
						legacy.tested_by || "",
						legacy.tester_id || "",
						legacy.updated_at || null,
					],
					(iErr) => {
						if (iErr) log.error("Legacy session migration failed", iErr);
						else log.info("Migrated manual_test_metadata into test_session_config");
						resolve();
					},
				);
			});
		});
	});
}

// --- Manual Test Metadata Facade (backwards-compatible wrappers) ---
function getTestMetadata() {
	const empty = {
		mpcs_serial_number: "",
		loco_number: "",
		tested_by: "",
		tester_id: "",
	};
	return new Promise((resolve) => {
		if (!db) return resolve(empty);
		db.get(
			"SELECT mpcs_serial_number, loco_number, tested_by, tester_id FROM test_session_config WHERE id = 1",
			(err, row) => {
				if (err || !row) return resolve(empty);
				resolve({
					mpcs_serial_number: row.mpcs_serial_number || "",
					loco_number: row.loco_number || "",
					tested_by: row.tested_by || "",
					tester_id: row.tester_id || "",
				});
			},
		);
	});
}

function saveTestMetadata(metadata) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		const values = provenanceValues(metadata);
		db.run(
			`INSERT INTO test_session_config (id, mpcs_serial_number, loco_number, tested_by, tester_id, updated_at)
             VALUES (1, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
                mpcs_serial_number=excluded.mpcs_serial_number,
                loco_number=excluded.loco_number,
                tested_by=excluded.tested_by,
                tester_id=excluded.tester_id,
                updated_at=CURRENT_TIMESTAMP`,
			values,
			async (err) => {
				if (err) {
					log.error("Error saving test metadata", err);
					return resolve({ success: false, error: err.message });
				}
				await writeLegacyMetadata(metadata);
				resolve({ success: true });
			},
		);
	});
}

/** Updates provenance on an existing recording session row (post-recording edit). */
function updateRecordingSessionMetadata(sessionId, metadata) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		const [mpcs_serial_number, loco_number, tested_by, tester_id] =
			provenanceValues(metadata);
		db.run(
			`UPDATE manual_recording_sessions
             SET mpcs_serial_number = ?, loco_number = ?, tested_by = ?, tester_id = ?
             WHERE id = ?`,
			[mpcs_serial_number, loco_number, tested_by, tester_id, sessionId],
			function (err) {
				if (err) resolve({ success: false, error: err.message });
				else resolve({ success: true, changes: this.changes });
			},
		);
	});
}

// --- Manual Recording Sessions & Samples Operations ---
function createRecordingSession(metadata) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		const { mpcs_serial_number, loco_number, tested_by, tester_id } =
			metadata || {};
		db.run(
			`INSERT INTO manual_recording_sessions (mpcs_serial_number, loco_number, tested_by, tester_id, start_time, status)
             VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 'RECORDING')`,
			[
				mpcs_serial_number || "",
				loco_number || "",
				tested_by || "",
				tester_id || "",
			],
			function (err) {
				if (err) {
					log.error("Error creating recording session", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, sessionId: this.lastID });
				}
			},
		);
	});
}

function addRecordingSample({ sessionId, sampleIndex, timestamp, data }) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		const dataJson = typeof data === "string" ? data : JSON.stringify(data);
		db.run(
			`INSERT INTO manual_recording_samples (session_id, sample_index, timestamp, data_json)
             VALUES (?, ?, ?, ?)`,
			[sessionId, sampleIndex, timestamp || new Date().toISOString(), dataJson],
			function (err) {
				if (err) {
					log.error("Error adding recording sample", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true, sampleId: this.lastID });
				}
			},
		);
	});
}

function finishRecordingSession({ sessionId, totalSamples }) {
	return new Promise((resolve) => {
		if (!db)
			return resolve({ success: false, error: "Database not initialized" });
		db.run(
			`UPDATE manual_recording_sessions 
             SET end_time = CURRENT_TIMESTAMP, total_samples = ?, status = 'COMPLETED'
             WHERE id = ?`,
			[totalSamples || 0, sessionId],
			function (err) {
				if (err) {
					log.error("Error finishing recording session", err);
					resolve({ success: false, error: err.message });
				} else {
					resolve({ success: true });
				}
			},
		);
	});
}

function getRecordingSession(sessionId) {
	return new Promise((resolve) => {
		if (!db) return resolve(null);
		db.get(
			"SELECT * FROM manual_recording_sessions WHERE id = ?",
			[sessionId],
			(err, session) => {
				if (err || !session) return resolve(null);
				db.all(
					"SELECT * FROM manual_recording_samples WHERE session_id = ? ORDER BY sample_index ASC",
					[sessionId],
					(err2, samples) => {
						if (err2) return resolve({ ...session, samples: [] });
						const parsedSamples = samples.map((s) => {
							let parsedData = s.data_json;
							try {
								parsedData = JSON.parse(s.data_json);
							} catch (e) {}
							return {
								id: s.id,
								sample_index: s.sample_index,
								timestamp: s.timestamp,
								data: parsedData,
							};
						});
						resolve({ ...session, samples: parsedSamples });
					},
				);
			},
		);
	});
}

// --- Sequence Run History Operations ---
function saveSequenceRun(run) {
	return new Promise((resolve, reject) => {
		if (!db) return reject(new Error("Database not initialized"));
		db.run(
			`INSERT INTO sequence_run_history (
                sequence_id, sequence_name, test_type, status,
                started_at, completed_at, duration_ms,
                total_steps, passed_steps, failed_step_index,
                failure_reason, step_details_json, metadata_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				run.sequence_id,
				run.sequence_name,
				run.test_type || "positive",
				run.status,
				run.started_at,
				run.completed_at || null,
				run.duration_ms || 0,
				run.total_steps || 0,
				run.passed_steps || 0,
				run.failed_step_index != null ? run.failed_step_index : null,
				run.failure_reason || null,
				typeof run.step_details === "string"
					? run.step_details
					: JSON.stringify(run.step_details || []),
				typeof run.metadata === "string"
					? run.metadata
					: JSON.stringify(run.metadata || {}),
			],
			function (err) {
				if (err) {
					log.error("Error saving sequence run", err);
					reject(err);
				} else {
					resolve({ id: this.lastID });
				}
			},
		);
	});
}

function getSequenceRunHistory(limit = 50) {
	return new Promise((resolve, reject) => {
		if (!db) return resolve([]);
		db.all(
			`SELECT id, sequence_id, sequence_name, test_type, status,
                    started_at, completed_at, duration_ms, total_steps,
                    passed_steps, failed_step_index, failure_reason,
                    metadata_json
             FROM sequence_run_history
             ORDER BY id DESC LIMIT ?`,
			[limit],
			(err, rows) => {
				if (err) {
					log.error("Error fetching sequence run history", err);
					reject(err);
				} else {
					const parsed = (rows || []).map((r) => {
						let meta = {};
						try {
							meta = r.metadata_json ? JSON.parse(r.metadata_json) : {};
						} catch (e) {}
						return {
							...r,
							metadata: meta,
						};
					});
					resolve(parsed);
				}
			},
		);
	});
}

function getSequenceRunById(id) {
	return new Promise((resolve, reject) => {
		if (!db) return resolve(null);
		db.get(
			`SELECT * FROM sequence_run_history WHERE id = ?`,
			[id],
			(err, row) => {
				if (err) {
					log.error(`Error fetching sequence run ${id}`, err);
					reject(err);
				} else if (!row) {
					resolve(null);
				} else {
					let steps = [];
					let meta = {};
					try {
						steps = row.step_details_json
							? JSON.parse(row.step_details_json)
							: [];
					} catch (e) {}
					try {
						meta = row.metadata_json ? JSON.parse(row.metadata_json) : {};
					} catch (e) {}
					resolve({
						...row,
						step_details: steps,
						metadata: meta,
					});
				}
			},
		);
	});
}

// --- Generic Interlocking Rules (plan §4.3 / §4.4) ---
const INTERLOCK_SEED_KEY = "seeded_v1";
/** Sentinel: default rule names/notes were rewritten to vendor-neutral, step-free text. */
const INTERLOCK_GENERIC_NAMES_KEY = "migrated_generic_names_v2";
const INTERLOCK_EXPORT_SCHEMA_VERSION = 1;
const INTERLOCK_APP_VERSION = (() => {
	try {
		return require("../package.json").version;
	} catch (e) {
		return "unknown";
	}
})();

function dbRun(sql, params = []) {
	return new Promise((resolve, reject) => {
		db.run(sql, params, function (err) {
			if (err) return reject(err);
			resolve({ changes: this.changes, lastID: this.lastID });
		});
	});
}

function dbAll(sql, params = []) {
	return new Promise((resolve, reject) => {
		db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
	});
}

function dbGet(sql, params = []) {
	return new Promise((resolve, reject) => {
		db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
	});
}

/** Runs `work` inside BEGIN/COMMIT, rolling back on any thrown error. */
async function withTransaction(work) {
	await dbRun("BEGIN TRANSACTION");
	try {
		const result = await work();
		await dbRun("COMMIT");
		return result;
	} catch (err) {
		await dbRun("ROLLBACK").catch(() => {});
		throw err;
	}
}

async function createInterlockTables() {
	await dbRun(`CREATE TABLE IF NOT EXISTS interlock_rules (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		rule_type TEXT NOT NULL CHECK (rule_type IN ('I_TO_I', 'O_TO_I')),
		hardware_version TEXT NOT NULL DEFAULT 'all'
			CHECK (hardware_version IN ('v2', 'v3', 'all')),
		source_tag TEXT NOT NULL,
		trigger_edge TEXT NOT NULL DEFAULT 'both'
			CHECK (trigger_edge IN ('rising', 'falling', 'both')),
		bidirectional INTEGER NOT NULL DEFAULT 0
			CHECK (bidirectional IN (0, 1)),
		targets_json TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 1
			CHECK (enabled IN (0, 1)),
		is_default INTEGER NOT NULL DEFAULT 0
			CHECK (is_default IN (0, 1)),
		notes TEXT NOT NULL DEFAULT '',
		created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
		updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
	)`);
	await dbRun(`CREATE INDEX IF NOT EXISTS idx_interlock_rules_lookup
		ON interlock_rules (rule_type, hardware_version, enabled)`);
	await dbRun(`CREATE TABLE IF NOT EXISTS interlock_meta (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL,
		updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
	)`);
}

function rowToInterlockRule(row) {
	let targets = [];
	try {
		targets = JSON.parse(row.targets_json) || [];
	} catch (e) {}
	return {
		id: row.id,
		name: row.name,
		rule_type: row.rule_type,
		hardware_version: row.hardware_version,
		source_tag: row.source_tag,
		trigger_edge: row.trigger_edge,
		bidirectional: !!row.bidirectional,
		targets,
		enabled: !!row.enabled,
		is_default: !!row.is_default,
		notes: row.notes || "",
		created_at: row.created_at || null,
		updated_at: row.updated_at || null,
	};
}

/** Column values in the order used by the INSERT/UPDATE statements below. */
function interlockRuleParams(r) {
	return [
		r.name,
		r.rule_type,
		r.hardware_version,
		r.source_tag,
		r.trigger_edge,
		r.bidirectional ? 1 : 0,
		JSON.stringify(r.targets),
		r.enabled ? 1 : 0,
		r.notes || "",
	];
}

function insertRuleRow(rule, isDefault) {
	return dbRun(
		`INSERT INTO interlock_rules (name, rule_type, hardware_version, source_tag, trigger_edge, bidirectional, targets_json, enabled, notes, is_default)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		[...interlockRuleParams(rule), isDefault ? 1 : 0],
	);
}

function buildInterlockFilterClause(filters) {
	const f = filters && typeof filters === "object" ? filters : {};
	const where = [];
	const params = [];
	if (f.rule_type) {
		where.push("rule_type = ?");
		params.push(String(f.rule_type).toUpperCase());
	}
	if (f.hardware_version) {
		where.push("hardware_version = ?");
		params.push(String(f.hardware_version).toLowerCase());
	}
	if (f.enabled !== undefined && f.enabled !== null) {
		where.push("enabled = ?");
		params.push(f.enabled ? 1 : 0);
	}
	return {
		clause: where.length ? `WHERE ${where.join(" AND ")}` : "",
		params,
	};
}

/**
 * Idempotent first-run seeding of the 52 factory rules. Guarded by the
 * `seeded_v1` sentinel so rules the operator deleted are never resurrected.
 */
async function seedDefaultInterlockRulesIfNeeded() {
	if (!db) return { seeded: false };
	const meta = await dbGet("SELECT value FROM interlock_meta WHERE key = ?", [
		INTERLOCK_SEED_KEY,
	]);
	if (meta) return { seeded: false };
	const defaults = interlockEngine.DEFAULT_INTERLOCK_RULES;
	await withTransaction(async () => {
		for (const rule of defaults) await insertRuleRow(rule, true);
		await dbRun(
			"INSERT OR REPLACE INTO interlock_meta (key, value, updated_at) VALUES (?, '1', CURRENT_TIMESTAMP)",
			[INTERLOCK_SEED_KEY],
		);
		// Fresh seeds already carry the clean names, so the rename migration is a no-op.
		await markGenericNamesMigrated();
	});
	log.info(`Seeded ${defaults.length} default interlock rules.`);
	return { seeded: true, count: defaults.length };
}

async function markGenericNamesMigrated() {
	await dbRun(
		"INSERT OR REPLACE INTO interlock_meta (key, value, updated_at) VALUES (?, '1', CURRENT_TIMESTAMP)",
		[INTERLOCK_GENERIC_NAMES_KEY],
	);
}

/** Identity used to match a seeded row to its factory spec (ignores name/notes). */
function defaultRuleMatchKey(ruleType, hardwareVersion, sourceTag, targetsJson) {
	return JSON.stringify([ruleType, hardwareVersion, sourceTag, targetsJson]);
}

/**
	* One-time, idempotent rename for databases seeded before the names were made
	* vendor-neutral. Only `is_default = 1` rows matching a factory spec by
	* (rule_type, hardware_version, source_tag, targets_json) have `name` and
	* `notes` rewritten. `enabled` and user-created rules are never touched.
	* Guarded by the `migrated_generic_names_v2` sentinel.
	*/
async function migrateGenericDefaultInterlockNames() {
	if (!db) return { migrated: false, updated: 0 };
	const meta = await dbGet("SELECT value FROM interlock_meta WHERE key = ?", [
		INTERLOCK_GENERIC_NAMES_KEY,
	]);
	if (meta) return { migrated: false, updated: 0 };

	const defaultsByKey = new Map();
	for (const rule of interlockEngine.DEFAULT_INTERLOCK_RULES) {
		defaultsByKey.set(
			defaultRuleMatchKey(
				rule.rule_type,
				rule.hardware_version,
				rule.source_tag,
				JSON.stringify(rule.targets),
			),
			rule,
		);
	}

	let updated = 0;
	await withTransaction(async () => {
		const rows = await dbAll(
			`SELECT id, rule_type, hardware_version, source_tag, targets_json, name, notes
			 FROM interlock_rules WHERE is_default = 1`,
		);
		for (const row of rows) {
			const spec = defaultsByKey.get(
				defaultRuleMatchKey(
					row.rule_type,
					row.hardware_version,
					row.source_tag,
					row.targets_json,
				),
			);
			if (!spec) continue;
			const notes = spec.notes || "";
			if (row.name === spec.name && (row.notes || "") === notes) continue;
			await dbRun(
				"UPDATE interlock_rules SET name = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
				[spec.name, notes, row.id],
			);
			updated++;
		}
		await markGenericNamesMigrated();
	});
	if (updated) log.info(`Renamed ${updated} default interlock rules (generic names).`);
	return { migrated: true, updated };
}

/** Lists rules ordered by id ASC. Optional filters: rule_type, hardware_version, enabled. */
async function listInterlockRules(filters) {
	if (!db) return [];
	try {
		const { clause, params } = buildInterlockFilterClause(filters);
		const rows = await dbAll(
			`SELECT * FROM interlock_rules ${clause} ORDER BY id ASC`,
			params,
		);
		return rows.map(rowToInterlockRule);
	} catch (err) {
		log.error("Error listing interlock rules", err);
		return [];
	}
}

/** Plan-name alias of listInterlockRules. */
const getInterlockRules = listInterlockRules;

async function getInterlockRule(id) {
	if (!db) return null;
	try {
		const row = await dbGet("SELECT * FROM interlock_rules WHERE id = ?", [id]);
		return row ? rowToInterlockRule(row) : null;
	} catch (err) {
		log.error("Error fetching interlock rule", err);
		return null;
	}
}

/**
 * Inserts (no id) or updates (existing id) a rule after full validation.
 * User-created rules are stored with is_default = 0; updates keep is_default.
 */
async function saveInterlockRule(rule) {
	if (!db)
		return { success: false, error: "Database not initialized" };
	const validation = interlockEngine.validateInterlockRule(rule);
	if (!validation.valid) {
		return {
			success: false,
			error: "Interlock rule is invalid.",
			fieldErrors: validation.fieldErrors,
		};
	}
	const normalized = validation.normalized;
	try {
		const hasId =
			rule && rule.id !== undefined && rule.id !== null && rule.id !== "";
		if (hasId) {
			const id = Number(rule.id);
			if (!Number.isInteger(id)) {
				return { success: false, error: "Invalid rule id." };
			}
			const existing = await dbGet(
				"SELECT id FROM interlock_rules WHERE id = ?",
				[id],
			);
			if (!existing) {
				return { success: false, error: `Interlock rule ${id} not found.` };
			}
			await dbRun(
				`UPDATE interlock_rules
				 SET name = ?, rule_type = ?, hardware_version = ?, source_tag = ?, trigger_edge = ?,
				     bidirectional = ?, targets_json = ?, enabled = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
				 WHERE id = ?`,
				[...interlockRuleParams(normalized), id],
			);
			return { success: true, rule: await getInterlockRule(id) };
		}
		const { lastID } = await dbRun(
			`INSERT INTO interlock_rules (name, rule_type, hardware_version, source_tag, trigger_edge, bidirectional, targets_json, enabled, notes, is_default)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[...interlockRuleParams(normalized), 0],
		);
		return { success: true, rule: await getInterlockRule(lastID) };
	} catch (err) {
		log.error("Error saving interlock rule", err);
		return { success: false, error: err.message };
	}
}

async function deleteInterlockRule(id) {
	if (!db)
		return { success: false, error: "Database not initialized" };
	try {
		const { changes } = await dbRun(
			"DELETE FROM interlock_rules WHERE id = ?",
			[id],
		);
		return { success: true, changes };
	} catch (err) {
		log.error("Error deleting interlock rule", err);
		return { success: false, error: err.message };
	}
}

async function toggleInterlockRule(id, enabled) {
	if (!db)
		return { success: false, error: "Database not initialized" };
	try {
		const { changes } = await dbRun(
			"UPDATE interlock_rules SET enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
			[enabled ? 1 : 0, id],
		);
		if (!changes) return { success: false, error: `Interlock rule ${id} not found.` };
		return { success: true, rule: await getInterlockRule(id) };
	} catch (err) {
		log.error("Error toggling interlock rule", err);
		return { success: false, error: err.message };
	}
}

/** Atomically replaces all rules with the factory set and re-marks the seed sentinel. */
async function resetInterlockRulesToDefaults() {
	if (!db)
		return { success: false, error: "Database not initialized" };
	const defaults = interlockEngine.DEFAULT_INTERLOCK_RULES;
	try {
		await withTransaction(async () => {
			await dbRun("DELETE FROM interlock_rules");
			await dbRun("DELETE FROM sqlite_sequence WHERE name = 'interlock_rules'");
			for (const rule of defaults) await insertRuleRow(rule, true);
			await dbRun(
				"INSERT OR REPLACE INTO interlock_meta (key, value, updated_at) VALUES (?, '1', CURRENT_TIMESTAMP)",
				[INTERLOCK_SEED_KEY],
			);
			await markGenericNamesMigrated();
		});
		const rules = await listInterlockRules();
		return { success: true, count: rules.length, rules };
	} catch (err) {
		log.error("Error resetting interlock rules", err);
		return { success: false, error: err.message };
	}
}

/**
 * Builds the JSON export payload (plan §4.4). The caller writes it to disk.
 * @returns {{ success: true, count: number, payload: Object }}
 */
async function exportInterlockRules(filters) {
	const rules = await listInterlockRules(filters);
	const payload = {
		schemaVersion: INTERLOCK_EXPORT_SCHEMA_VERSION,
		exportedAt: new Date().toISOString(),
		appVersion: INTERLOCK_APP_VERSION,
		rules: rules.map((r) => ({
			name: r.name,
			rule_type: r.rule_type,
			hardware_version: r.hardware_version,
			source_tag: r.source_tag,
			trigger_edge: r.trigger_edge,
			bidirectional: r.bidirectional,
			targets: r.targets,
			enabled: r.enabled,
			notes: r.notes,
		})),
	};
	return { success: true, count: rules.length, payload };
}

/**
 * Imports rules atomically. Every rule is validated before any write; one
 * invalid rule rejects the whole payload. mode: 'replace' | 'merge'.
 * Merge skips rules matching an existing (or earlier-in-payload) identity key.
 */
async function importInterlockRules(payload, mode = "merge") {
	if (!db)
		return { success: false, error: "Database not initialized" };
	if (mode !== "replace" && mode !== "merge") {
		return {
			success: false,
			code: "VALIDATION_ERROR",
			error: `Unsupported import mode: ${JSON.stringify(mode)}`,
		};
	}
	const validation = interlockEngine.validateImportPayload(payload);
	if (!validation.valid) {
		return {
			success: false,
			code: "VALIDATION_ERROR",
			error: "Import payload is invalid; no rules were changed.",
			errors: validation.errors,
		};
	}
	try {
		let importedCount = 0;
		let skippedCount = 0;
		await withTransaction(async () => {
			const seenKeys = new Set();
			if (mode === "replace") {
				await dbRun("DELETE FROM interlock_rules");
			} else {
				const existing = await dbAll("SELECT * FROM interlock_rules");
				for (const row of existing) {
					seenKeys.add(
						interlockEngine.interlockRuleIdentityKey(rowToInterlockRule(row)),
					);
				}
			}
			for (const rule of validation.rules) {
				const key = interlockEngine.interlockRuleIdentityKey(rule);
				if (seenKeys.has(key)) {
					skippedCount++;
					continue;
				}
				seenKeys.add(key);
				await insertRuleRow(rule, false);
				importedCount++;
			}
		});
		return {
			success: true,
			importedCount,
			skippedCount,
			rules: await listInterlockRules(),
		};
	} catch (err) {
		log.error("Error importing interlock rules", err);
		return { success: false, error: err.message };
	}
}

module.exports = {
	initDatabase,
	closeDatabase,
	SESSION_HARDWARE_VERSIONS,
	SESSION_LOCO_TYPES,
	SESSION_AUX_CONVERTERS,
	SESSION_DBR_TYPES,
	validateSessionConfig,
	getSessionConfig,
	saveSessionConfig,
	updateRecordingSessionMetadata,
	getMappedSignals,
	addMappedSignal,
	updateMappedSignal,
	deleteMappedSignal,
	getDevices,
	addDevice,
	updateDevice,
	deleteDevice,
	saveCalibrationHistory,
	getCalibrationHistory,
	getLayout,
	saveLayoutPosition,
	clearLayout,
	getDeviceRegisters,
	addDeviceRegister,
	updateDeviceRegister,
	deleteDeviceRegister,
	getDesiredStates,
	setDesiredState,
	setDesiredStatesBatch,
	resetAllDesiredStates,
	ALL_OUTPUT_GUI_IDS,
	getTestMetadata,
	saveTestMetadata,
	createRecordingSession,
	addRecordingSample,
	finishRecordingSession,
	getRecordingSession,
	saveSequenceRun,
	getSequenceRunHistory,
	getSequenceRunById,
	seedDefaultInterlockRulesIfNeeded,
	migrateGenericDefaultInterlockNames,
	listInterlockRules,
	getInterlockRules,
	getInterlockRule,
	saveInterlockRule,
	deleteInterlockRule,
	toggleInterlockRule,
	resetInterlockRulesToDefaults,
	exportInterlockRules,
	importInterlockRules,
};
