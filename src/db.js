const sqlite3 = require("sqlite3").verbose();
const log = require("electron-log");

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
						migrateLegacyTestMetadata().then(() => resolve());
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
};
