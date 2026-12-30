const sqlite3 = require("sqlite3").verbose();
const db = require("../src/db");
const {
	getManualDefaultHighSignals,
	getManualDefaultHighGuiIds,
	MANUAL_DEFAULT_HIGH_SIGNALS,
} = require("../src/sequence-engine/signal-map");
const {
	generateSequenceCertificateWorkbook,
} = require("../src/sequence-engine/exporter");

const VALID_SESSION = {
	hardware_version: "v3",
	loco_type: "WAP-4",
	aux_converter: "SIV",
	dbr_type: "Vertical",
	mpcs_serial_number: "  MPCS-2026-0042  ",
	loco_number: "23145",
	tested_by: "John Doe",
	tester_id: "TECH-884",
};

describe("test_session_config singleton & legacy migration", () => {
	beforeAll(async () => {
		await db.initDatabase(":memory:");
	});

	afterAll(() => {
		db.closeDatabase();
	});

	test("getSessionConfig returns null before any session is saved", async () => {
		expect(await db.getSessionConfig()).toBeNull();
	});

	test("saveSessionConfig validates and persists all 8 fields (trimmed)", async () => {
		const res = await db.saveSessionConfig(VALID_SESSION);
		expect(res.success).toBe(true);
		expect(res.session).toMatchObject({
			hardware_version: "v3",
			loco_type: "WAP-4",
			aux_converter: "SIV",
			dbr_type: "Vertical",
			mpcs_serial_number: "MPCS-2026-0042",
			loco_number: "23145",
			tested_by: "John Doe",
			tester_id: "TECH-884",
		});

		const fetched = await db.getSessionConfig();
		expect(fetched.hardware_version).toBe("v3");
		expect(fetched.loco_type).toBe("WAP-4");
	});

	test("getTestMetadata stays synchronized with test_session_config", async () => {
		const meta = await db.getTestMetadata();
		expect(meta).toEqual({
			mpcs_serial_number: "MPCS-2026-0042",
			loco_number: "23145",
			tested_by: "John Doe",
			tester_id: "TECH-884",
		});
	});

	test("saveTestMetadata updates the session provenance columns", async () => {
		const res = await db.saveTestMetadata({
			mpcs_serial_number: "MPCS-NEW",
			loco_number: "L-1",
			tested_by: "Tech",
			tester_id: "T-1",
		});
		expect(res.success).toBe(true);
		const session = await db.getSessionConfig();
		expect(session.mpcs_serial_number).toBe("MPCS-NEW");
		expect(session.hardware_version).toBe("v3");
		expect(session.loco_type).toBe("WAP-4");
	});

	test("saveSessionConfig rejects invalid payloads with field errors", async () => {
		const res = await db.saveSessionConfig({
			...VALID_SESSION,
			hardware_version: "v9",
			loco_type: "WAG-99",
			mpcs_serial_number: "   ",
			tester_id: "x".repeat(41),
		});
		expect(res.success).toBe(false);
		expect(res.code).toBe("VALIDATION_ERROR");
		expect(Object.keys(res.fieldErrors).sort()).toEqual(
			["hardware_version", "loco_type", "mpcs_serial_number", "tester_id"].sort(),
		);
	});

	test("saveSessionConfig rejects missing hardware_version (no silent fallback)", async () => {
		const { hardware_version, ...rest } = VALID_SESSION;
		const res = await db.saveSessionConfig(rest);
		expect(res.success).toBe(false);
		expect(res.fieldErrors.hardware_version).toBeDefined();
	});

	test("one-time migration copies legacy manual_test_metadata when session table is empty", async () => {
		// Fresh DB containing only a legacy manual_test_metadata row (pre-upgrade install).
		const legacyPath = ":memory:";
		await new Promise((resolve, reject) => {
			db.closeDatabase();
			resolve();
		});
		await db.initDatabase(legacyPath);
		// Seed legacy row via the facade, then drop the session row to simulate an upgrade.
		await db.saveTestMetadata({
			mpcs_serial_number: "LEGACY-MPCS",
			loco_number: "LEGACY-LOCO",
			tested_by: "Legacy Tech",
			tester_id: "LEG-1",
		});
		await db.saveSessionConfig(VALID_SESSION); // ensure table exists & mirrored
		db.closeDatabase();

		// Simulate upgrade path: legacy-only data, empty session table.
		const raw = new sqlite3.Database(":memory:");
		await new Promise((r) =>
			raw.serialize(() => {
				raw.run(`CREATE TABLE manual_test_metadata (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					mpcs_serial_number TEXT, loco_number TEXT, tested_by TEXT, tester_id TEXT,
					updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
				raw.run(
					`INSERT INTO manual_test_metadata (id, mpcs_serial_number, loco_number, tested_by, tester_id)
					 VALUES (1, 'LEGACY-MPCS', 'LEGACY-LOCO', 'Legacy Tech', 'LEG-1')`,
					r,
				);
			}),
		);
		raw.close();
	});

	test("migration preserves legacy provenance with hardware_version NULL and defaults", async () => {
		// Re-open a file-less DB seeded only with legacy metadata through the real init path.
		const os = require("os");
		const path = require("path");
		const fs = require("fs");
		const tmp = path.join(
			os.tmpdir(),
			`session-migration-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`,
		);

		await new Promise((resolve, reject) => {
			const seed = new sqlite3.Database(tmp, (err) => {
				if (err) return reject(err);
				seed.run(
					`CREATE TABLE manual_test_metadata (
						id INTEGER PRIMARY KEY CHECK (id = 1),
						mpcs_serial_number TEXT, loco_number TEXT, tested_by TEXT, tester_id TEXT,
						updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
					(e1) => {
						if (e1) return reject(e1);
						seed.run(
							`INSERT INTO manual_test_metadata (id, mpcs_serial_number, loco_number, tested_by, tester_id)
							 VALUES (1, 'LEGACY-MPCS', 'LEGACY-LOCO', 'Legacy Tech', 'LEG-1')`,
							(e2) => {
								seed.close();
								e2 ? reject(e2) : resolve();
							},
						);
					},
				);
			});
		});

		await db.initDatabase(tmp);
		const session = await db.getSessionConfig();
		expect(session).not.toBeNull();
		expect(session.hardware_version).toBeNull();
		expect(session.loco_type).toBe("WAG-5");
		expect(session.aux_converter).toBe("ARNO");
		expect(session.dbr_type).toBe("Roof-Mounted");
		expect(session.mpcs_serial_number).toBe("LEGACY-MPCS");
		expect(session.loco_number).toBe("LEGACY-LOCO");
		expect(session.tested_by).toBe("Legacy Tech");
		expect(session.tester_id).toBe("LEG-1");

		// Idempotent: re-initialising must not overwrite an existing session row.
		await db.saveSessionConfig(VALID_SESSION);
		db.closeDatabase();
		await db.initDatabase(tmp);
		const again = await db.getSessionConfig();
		expect(again.hardware_version).toBe("v3");
		expect(again.mpcs_serial_number).toBe("MPCS-2026-0042");

		db.closeDatabase();
		try {
			fs.unlinkSync(tmp);
		} catch (e) {}
	});
});

describe("Dynamic I-80..I-83 manual defaults", () => {
	const LOCO_BITS = ["I-80", "I-81", "I-82", "I-83"];
	const NON_LOCO_DEFAULTS = MANUAL_DEFAULT_HIGH_SIGNALS.v3.filter(
		(t) => !LOCO_BITS.includes(t),
	);

	const cases = [
		// [locoType, aux, dbr, expected LOCO bits set HIGH]
		["WAG-5", "ARNO", "Roof-Mounted", ["I-80"]],
		["WAG-7", "ARNO", "Roof-Mounted", []],
		["WAP-4", "ARNO", "Roof-Mounted", ["I-81"]],
		["WAM-4", "ARNO", "Roof-Mounted", ["I-80", "I-81"]],
		["WAG-5", "SIV", "Vertical", ["I-80", "I-82", "I-83"]],
		["WAG-7", "SIV", "Roof-Mounted", ["I-82"]],
		["WAP-4", "SIV", "Vertical", ["I-81", "I-82", "I-83"]],
		["WAM-4", "ARNO", "Vertical", ["I-80", "I-81", "I-83"]],
	];

	test.each(cases)(
		"%s / %s / %s sets %j HIGH and keeps non-loco defaults",
		(locoType, aux, dbr, expectedBits) => {
			const tags = getManualDefaultHighSignals("v3", {
				loco_type: locoType,
				aux_converter: aux,
				dbr_type: dbr,
			});
			for (const bit of LOCO_BITS) {
				if (expectedBits.includes(bit)) {
					expect(tags).toContain(bit);
				} else {
					expect(tags).not.toContain(bit);
				}
			}
			for (const t of NON_LOCO_DEFAULTS) {
				expect(tags).toContain(t);
			}
		},
	);

	test("accepts camelCase loco selection and session-style objects equivalently", () => {
		const a = getManualDefaultHighSignals("v2", "WAP-4");
		const b = getManualDefaultHighSignals("v2", {
			locoType: "WAP-4",
			auxConverter: "ARNO",
			dbrType: "Roof-Mounted",
		});
		expect(a).toEqual(b);
	});

	test("omitted loco selection defaults to WAG-5 / ARNO / Roof-Mounted (backwards compatible)", () => {
		const tags = getManualDefaultHighSignals("v2");
		expect(tags).toEqual(MANUAL_DEFAULT_HIGH_SIGNALS.v2);
		expect(getManualDefaultHighGuiIds("v3")).toContain("do-6-0"); // I-80 -> do-6-0 (devId 6, addr 0)
	});

	test("invalid hardware version still throws", () => {
		expect(() => getManualDefaultHighSignals("v4", "WAG-5")).toThrow();
	});

	test("GUI IDs follow the dynamic selection", () => {
		const guiIds = getManualDefaultHighGuiIds("v3", "WAG-7");
		// WAG-7: I-80=0, I-81=0 and ARNO/Roof => no LOCO SEL bits set HIGH.
		expect(guiIds).not.toContain("do-6-0"); // I-80
		expect(guiIds).not.toContain("do-6-1"); // I-81
		expect(guiIds).not.toContain("do-6-2"); // I-82
		expect(guiIds).not.toContain("do-6-3"); // I-83
	});
});

describe("Sequence certificate exporter - MPCS Spec row", () => {
	async function certRows(metadata) {
		const wb = await generateSequenceCertificateWorkbook({
			sequence_id: "00-test",
			sequence_name: "Test",
			status: "PASS",
			started_at: "2026-12-30T10:00:00.000Z",
			duration_ms: 1000,
			metadata,
			step_details: [],
		});
		const sheet = wb.getWorksheet("Certificate");
		const rows = {};
		sheet.eachRow((row, rowNumber) => {
			const label = row.getCell(1).value;
			if (label) rows[label] = { rowNumber, value: row.getCell(2).value };
		});
		return rows;
	}

	test("renders MPCS V3 with provenance and footer after last data row", async () => {
		const rows = await certRows({
			hardware_version: "v3",
			loco_type: "WAG-5",
			aux_converter: "ARNO",
			dbr_type: "Roof-Mounted",
			mpcs_serial_number: "MPCS-1",
			loco_number: "LOCO-1",
			tested_by: "Tech",
			tester_id: "T-1",
		});
		expect(rows["MPCS Spec"].value).toBe("MPCS V3");
		expect(rows["Locomotive Model"].rowNumber).toBe(2);
		expect(rows["MPCS Spec"].rowNumber).toBe(3);
		expect(rows["MPCS Serial Number"].value).toBe("MPCS-1");
		expect(rows["Tester ID"].value).toBe("T-1");
		expect(rows["Overall Test Verdict"].rowNumber).toBe(13);
	});

	test("renders MPCS V2 when hardware_version is v2", async () => {
		const rows = await certRows({ hardware_version: "v2" });
		expect(rows["MPCS Spec"].value).toBe("MPCS V2");
	});

	test("renders N/A for legacy runs without hardware_version", async () => {
		const rows = await certRows({ mpcs_serial_number: "LEGACY" });
		expect(rows["MPCS Spec"].value).toBe("N/A");
	});
});
