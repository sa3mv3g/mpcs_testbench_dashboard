/**
 * Signal Map & Hardware Port Resolver for MPCS Testbench
 *
 * Translates locomotive signals (I-00 to I-127, O-00 to O-79)
 * and analog channels to the physical Testbench DAQ controller targets.
 *
 * Adheres to:
 * - docs/manuals/mpcs_test_simulation_en.md
 * - docs/adr/0003-sequence-engine-architecture-and-safety-teardown.md
 * - src/renderer/dashboard-exporter.js (standardized Jerry Testbench port mapping)
 */

const DI_POS_TO_ADDR = {
	1: 23,
	2: 17,
	3: 22,
	4: 16,
	5: 21,
	6: 20,
	7: 19,
	8: 18,
};

const DI_ADDR_TO_POS = {
	23: 1,
	17: 2,
	22: 3,
	16: 4,
	21: 5,
	20: 6,
	19: 7,
	18: 8,
};

/**
 * Standard Analog Output Signal Aliases
 * Mapped to the physical Jerry Testbench DAC channels:
 * - Device 1, HR 0 (ao-1-0): 110VAC (AO-CH-1) -> OHE voltage (raw 0-10000, max = 10000)
 * - Device 2, HR 0 (ao-2-0): 5A AC  (AO-CH-2)
 * - Device 3, HR 0 (ao-3-0): 4-20mA (AO-CH-3)
 * - Device 4, HR 0 (ao-4-0): 0-10V  (AO-CH-4)
 */
const ANALOG_SIGNAL_ALIASES = {
	OHE_CATENARY: {
		devId: 1,
		addr: 0,
		guiId: "ao-1-0",
		defaultVal: 10000,
		unit: "raw (110V AC)",
	},
	AO_CH_1: {
		devId: 1,
		addr: 0,
		guiId: "ao-1-0",
		defaultVal: 10000,
		unit: "raw (110V AC)",
	},
	AO_CH_2: {
		devId: 2,
		addr: 0,
		guiId: "ao-2-0",
		defaultVal: 0,
		unit: "raw (5A AC)",
	},
	AUX_WINDING: {
		devId: 3,
		addr: 0,
		guiId: "ao-3-0",
		defaultVal: 10000,
		unit: "raw (4-20mA / AO-CH-3)",
	},
	ARNO_BUS: {
		devId: 4,
		addr: 0,
		guiId: "ao-4-0",
		defaultVal: 10000,
		unit: "raw (0-10V / AO-CH-4)",
	},
	TM_VOLTAGE: {
		devId: 5,
		addr: 0,
		guiId: "ao-5-0",
		defaultVal: 100,
		unit: "V DC",
	},
};

/**
 * Hardware Amplifier / Auxiliary Control Coil Aliases
 * - EN_AMP_1 (en_amp-1): Device 1, Coil 32 — enables the 110V AC (AO-CH-1) output amplifier
 */
const CONTROL_SIGNAL_ALIASES = {
	EN_AMP_1: {
		devId: 1,
		addr: 32,
		guiId: "en_amp-1",
	},
	OHE_110VAC_EN: {
		devId: 1,
		addr: 32,
		guiId: "en_amp-1",
	},
};

/**
 * Redundant Card 7 (I-96 to I-111) Input Pairs by Hardware Version.
 * - V2: Medha MCS 657 V2 Annexure VI (e.g. I-54 QLM <-> I-105, I-48 BL <-> I-108)
 * - V3: RDSO TC 119 Rev 1 Card 4 <-> Card 7 1:1 (e.g. I-54 QLM <-> I-102, I-48 BL2 <-> I-96)
 */
const REDUNDANT_INPUT_PAIRS = {
	v2: {
		"I-13": ["I-96"], // QVSI1/2 (Ferrule 042)
		"I-21": ["I-97"], // QPH / HPH (078)
		"I-22": ["I-98"], // QVSL1 / HVSL1 (079)
		"I-25": ["I-99"], // QVSL2 / HVSL2 (080)
		"I-49": ["I-100"], // QOA / QSIT (045)
		"I-50": ["I-101"], // QOP1 (046)
		"I-51": ["I-102"], // QOP2 (047)
		"I-52": ["I-103"], // QRSI1 (048)
		"I-53": ["I-104"], // QRSI2 (049)
		"I-54": ["I-105"], // QLM (050)
		"I-64": ["I-106"], // QLA (051)
		"I-63": ["I-107"], // C118 N/C / QCON (059)
		"I-48": ["I-108"], // BL (142)
		"I-15": ["I-109"], // BLVMT (070)
		"I-17": ["I-110"], // BLCP / BLCPD (074)
		"I-65": ["I-111"], // QPDJ_FB (052)
	},
	v3: {
		"I-48": ["I-96"], // BL2 (142)
		"I-49": ["I-97"], // QOA / QSIT (045)
		"I-50": ["I-98"], // QOP1 (046)
		"I-51": ["I-99"], // QOP2 (047)
		"I-52": ["I-100"], // QRSI1 (048)
		"I-53": ["I-101"], // QRSI2 (049)
		"I-54": ["I-102"], // QLM (050)
		"I-55": ["I-103"], // QVSI1 / HVSI1 (042)
		"I-56": ["I-104"], // QVSI2 / HVSI2 (043)
		"I-57": ["I-105"], // QPH / HPH (078)
		"I-58": ["I-106"], // QVSL1 / HVSL1 (079)
		"I-59": ["I-107"], // QVSL2 / HVSL2 (080)
		"I-60": ["I-108"], // DJ_NO1 (105)
		"I-61": ["I-109"], // BLVMT (070)
		"I-62": ["I-110"], // BLCPD (074)
		"I-63": ["I-111"], // QCON / C118 N/C (059)
	},
};

/**
 * Version-specific semantic signal aliases for channels whose I-xx / O-xx pin
 * moved between Medha MCS 657 V2 and RDSO TC 119 V3.
 */
const LOGICAL_SIGNAL_ALIASES = {
	ZSMGR: { v2: "I-57", v3: "I-21" },
	ZSMS: { v2: "I-58", v3: "I-22" },
	RSI: { v2: "I-59", v3: "I-15" },
	HMCS: { v2: "I-60", v3: "I-13" },
	HMCS_QD: { v2: "I-62", v3: "I-14" },
	QVSI1: { v2: "I-13", v3: "I-55" },
	QVSI2: { v2: "I-14", v3: "I-56" },
	QPH: { v2: "I-21", v3: "I-57" },
	QVSL1: { v2: "I-22", v3: "I-58" },
	QVSL2: { v2: "I-25", v3: "I-59" },
	BLVMT: { v2: "I-15", v3: "I-61" },
	BLCPD: { v2: "I-17", v3: "I-62" },
	DJ_FB: { v2: "I-35", v3: "I-60" },
	BV: { v2: "I-55", v3: "I-35" },
	C106_FB: { v2: "I-56", v3: "I-17" },
	L1_L6_FB: { v2: "I-61", v3: "I-25" },
	VCD_RESET: { v2: "I-126", v3: "I-88" },
	L1_3: { v2: "O-26", v3: "O-02" },
	L4_6: { v2: "O-27", v3: "O-03" },
	CTF_BRK: { v2: "O-13", v3: "O-26" },
	C145: { v2: "O-15", v3: "O-27" },
	VE_DN: { v2: "O-16", v3: "O-09" },
};

/**
 * Locomotive Class & Equipment Selection Profiles per RDSO TC 119 Part III §2.0
 * and Medha MCS 657 V2 Operation Manual (IM-58, Annexure VI).
 *
 * Digital Inputs on Card 6:
 * - I-80 (LOCO SEL 1), I-81 (LOCO SEL 2): Locomotive Class
 *     WAG-7: I-80=0, I-81=0
 *     WAP-4: I-80=0, I-81=1
 *     WAG-5: I-80=1, I-81=0
 *     WAM-4: I-80=1, I-81=1
 * - I-82 (LOCO SEL 3): Auxiliary Converter (0=ARNO, 1=SIV)
 * - I-83 (LOCO SEL 4): DBR Type (0=Roof-Mounted, 1=Vertical)
 */
const DEFAULT_LOCO_TYPE = "WAG-5";
const DEFAULT_AUX_CONVERTER = "ARNO";
const DEFAULT_DBR_TYPE = "Roof-Mounted";

const LOCO_SEL3_OPTIONS = {
	ARNO: {
		id: "ARNO",
		label: "ARNO (I-82=0)",
		signal: "I-82",
		value: 0,
	},
	SIV: {
		id: "SIV",
		label: "SIV (I-82=1)",
		signal: "I-82",
		value: 1,
	},
};

const LOCO_SEL4_OPTIONS = {
	"Roof-Mounted": {
		id: "Roof-Mounted",
		label: "Roof-Mounted (I-83=0)",
		signal: "I-83",
		value: 0,
	},
	Vertical: {
		id: "Vertical",
		label: "Vertical (I-83=1)",
		signal: "I-83",
		value: 1,
	},
};

const LOCO_SELECTION_PROFILES = {
	"WAG-5": {
		id: "WAG-5",
		label: "WAG-5 (I-80=1, I-81=0)",
		signals: { "I-80": 1, "I-81": 0, "I-82": 0, "I-83": 0 },
		auxConverter: DEFAULT_AUX_CONVERTER,
		dbrType: DEFAULT_DBR_TYPE,
		locoSel3: DEFAULT_AUX_CONVERTER,
		locoSel4: DEFAULT_DBR_TYPE,
	},
	"WAG-7": {
		id: "WAG-7",
		label: "WAG-7 (I-80=0, I-81=0)",
		signals: { "I-80": 0, "I-81": 0, "I-82": 0, "I-83": 0 },
		auxConverter: DEFAULT_AUX_CONVERTER,
		dbrType: DEFAULT_DBR_TYPE,
		locoSel3: DEFAULT_AUX_CONVERTER,
		locoSel4: DEFAULT_DBR_TYPE,
	},
	"WAP-4": {
		id: "WAP-4",
		label: "WAP-4 (I-80=0, I-81=1)",
		signals: { "I-80": 0, "I-81": 1, "I-82": 0, "I-83": 0 },
		auxConverter: DEFAULT_AUX_CONVERTER,
		dbrType: DEFAULT_DBR_TYPE,
		locoSel3: DEFAULT_AUX_CONVERTER,
		locoSel4: DEFAULT_DBR_TYPE,
	},
	"WAM-4": {
		id: "WAM-4",
		label: "WAM-4 (I-80=1, I-81=1)",
		signals: { "I-80": 1, "I-81": 1, "I-82": 0, "I-83": 0 },
		auxConverter: DEFAULT_AUX_CONVERTER,
		dbrType: DEFAULT_DBR_TYPE,
		locoSel3: DEFAULT_AUX_CONVERTER,
		locoSel4: DEFAULT_DBR_TYPE,
	},
};

const LOCO_TYPE_ALIASES = {
	WAG5: "WAG-5",
	"WAG-5": "WAG-5",
	WAG7: "WAG-7",
	"WAG-7": "WAG-7",
	WAP4: "WAP-4",
	"WAP-4": "WAP-4",
	WAM4: "WAM-4",
	"WAM-4": "WAM-4",
};

/**
 * Manual Dashboard "Reset to Default" HIGH (1) digital input signals per MPCS hardware version.
 * All other digital and analog outputs are reset to 0.
 * V3 currently mirrors V2 until V3-specific defaults are defined.
 */
const MANUAL_DEFAULT_HIGH_SIGNALS = {
	v2: [
		"I-19",
		"I-28",
		"I-31",
		"I-48",
		"I-57",
		"I-63",
		"I-80",
		"I-107",
		"I-108",
	],
	v3: [
		"I-19",
		"I-28",
		"I-31",
		"I-48",
		"I-57",
		"I-63",
		"I-80",
		"I-107",
		"I-108",
	],
};

function normalizeHardwareVersion(version) {
	if (typeof version !== "string") return null;
	const norm = version.trim().toLowerCase();
	if (norm === "v2" || norm === "v3") return norm;
	return null;
}

function normalizeLocoType(locoType) {
	if (typeof locoType !== "string") return null;
	const cleaned = locoType.trim().toUpperCase().replace(/\s+/g, "");
	return LOCO_TYPE_ALIASES[cleaned] || null;
}

function normalizeAuxConverter(auxConverter) {
	if (typeof auxConverter === "boolean") {
		return auxConverter ? "SIV" : "ARNO";
	}
	if (typeof auxConverter === "number") {
		if (auxConverter === 0) return "ARNO";
		if (auxConverter === 1) return "SIV";
		return null;
	}
	if (typeof auxConverter !== "string") return null;
	const cleaned = auxConverter.trim().toUpperCase();
	if (cleaned === "ARNO" || cleaned === "0") return "ARNO";
	if (cleaned === "SIV" || cleaned === "1") return "SIV";
	return null;
}

function normalizeDbrType(dbrType) {
	if (typeof dbrType === "boolean") {
		return dbrType ? "Vertical" : "Roof-Mounted";
	}
	if (typeof dbrType === "number") {
		if (dbrType === 0) return "Roof-Mounted";
		if (dbrType === 1) return "Vertical";
		return null;
	}
	if (typeof dbrType !== "string") return null;
	const cleaned = dbrType.trim().toUpperCase();
	if (
		cleaned === "ROOF" ||
		cleaned === "ROOF-MOUNTED" ||
		cleaned === "ROOF MOUNTED" ||
		cleaned === "0"
	) {
		return "Roof-Mounted";
	}
	if (cleaned === "VERTICAL" || cleaned === "VERTICAL DBR" || cleaned === "1") {
		return "Vertical";
	}
	return null;
}

/**
 * Extract a locomotive selection option from a runOptions / presets options object,
 * supporting both nested `locoSelection` objects and top-level `locoType`,
 * `auxConverter`/`locoSel3`, and `dbrType`/`locoSel4` fields.
 */
function extractLocoSelectionInput(options) {
	if (!options || typeof options !== "object") return options;
	if (options.locoSelection !== undefined && options.locoSelection !== null) {
		return options.locoSelection;
	}
	if (
		options.auxConverter !== undefined ||
		options.dbrType !== undefined ||
		options.locoSel3 !== undefined ||
		options.locoSel4 !== undefined
	) {
		return {
			locoType: options.locoType,
			auxConverter: options.auxConverter,
			dbrType: options.dbrType,
			locoSel3: options.locoSel3,
			locoSel4: options.locoSel4,
		};
	}
	return options.locoType;
}

/**
 * Resolve a locomotive selection option (string ID like "WAP-4", config object,
 * or omitted/empty -> DEFAULT_LOCO_TYPE) into a concrete signal map for I-80..I-83.
 *
 * @param {string|Object} [locoOption]
 * @returns {{ id: string, label: string, auxConverter: string, dbrType: string, locoSel3: string, locoSel4: string, signals: { "I-80": number, "I-81": number, "I-82": number, "I-83": number } }}
 */
function resolveLocoSelection(locoOption) {
	if (locoOption === undefined || locoOption === null || locoOption === "") {
		const def = LOCO_SELECTION_PROFILES[DEFAULT_LOCO_TYPE];
		return {
			...def,
			signals: { ...def.signals },
		};
	}

	if (typeof locoOption === "string") {
		const norm = normalizeLocoType(locoOption);
		if (!norm) {
			const supported = Object.keys(LOCO_SELECTION_PROFILES).join(", ");
			throw new Error(
				`Unsupported loco type: ${JSON.stringify(locoOption)} (expected one of: ${supported})`,
			);
		}
		const profile = LOCO_SELECTION_PROFILES[norm];
		return {
			...profile,
			signals: { ...profile.signals },
		};
	}

	if (typeof locoOption === "object") {
		const baseId = locoOption.id ?? locoOption.locoType ?? locoOption.type;
		const base = resolveLocoSelection(baseId);
		const signals = { ...base.signals };
		let auxConverter = base.auxConverter;
		let dbrType = base.dbrType;

		if (locoOption.signals && typeof locoOption.signals === "object") {
			for (const tag of ["I-80", "I-81", "I-82", "I-83"]) {
				if (locoOption.signals[tag] !== undefined) {
					signals[tag] = locoOption.signals[tag] ? 1 : 0;
				}
			}
			auxConverter = signals["I-82"] ? "SIV" : "ARNO";
			dbrType = signals["I-83"] ? "Vertical" : "Roof-Mounted";
		}

		const rawAux =
			locoOption.auxConverter !== undefined
				? locoOption.auxConverter
				: locoOption.locoSel3;
		if (rawAux !== undefined && rawAux !== null && rawAux !== "") {
			const auxNorm = normalizeAuxConverter(rawAux);
			if (!auxNorm) {
				throw new Error(
					`Unsupported auxConverter: ${JSON.stringify(rawAux)} (expected 'ARNO' or 'SIV')`,
				);
			}
			auxConverter = auxNorm;
			signals["I-82"] = LOCO_SEL3_OPTIONS[auxNorm].value;
		}

		const rawDbr =
			locoOption.dbrType !== undefined
				? locoOption.dbrType
				: locoOption.locoSel4;
		if (rawDbr !== undefined && rawDbr !== null && rawDbr !== "") {
			const dbrNorm = normalizeDbrType(rawDbr);
			if (!dbrNorm) {
				throw new Error(
					`Unsupported dbrType: ${JSON.stringify(rawDbr)} (expected 'Roof-Mounted' or 'Vertical')`,
				);
			}
			dbrType = dbrNorm;
			signals["I-83"] = LOCO_SEL4_OPTIONS[dbrNorm].value;
		}

		return {
			...base,
			auxConverter,
			dbrType,
			locoSel3: auxConverter,
			locoSel4: dbrType,
			signals,
		};
	}

	throw new Error(
		`Invalid loco selection option: ${JSON.stringify(locoOption)}`,
	);
}

function getLocoSelectionProfiles() {
	return Object.values(LOCO_SELECTION_PROFILES).map((p) => ({
		...p,
		signals: { ...p.signals },
	}));
}

function getLocoSel3Options() {
	return Object.values(LOCO_SEL3_OPTIONS).map((o) => ({ ...o }));
}

function getLocoSel4Options() {
	return Object.values(LOCO_SEL4_OPTIONS).map((o) => ({ ...o }));
}

function assertHardwareVersion(version) {
	const norm = normalizeHardwareVersion(version);
	if (!norm) {
		throw new Error(
			`Hardware version ('v2' or 'v3') must be explicitly selected (got: ${JSON.stringify(version)})`,
		);
	}
	return norm;
}

function getRedundantTwins(signalTag, hardwareVersion) {
	const version = assertHardwareVersion(hardwareVersion);
	const pairs = REDUNDANT_INPUT_PAIRS[version];
	return pairs[signalTag] ? [...pairs[signalTag]] : [];
}

/**
 * Bidirectional lookup returning full resolved partner objects for either a
 * primary signal/guiId (e.g. "I-54" / "do-4-6") or its Card 7 twin (e.g. "I-105" / "do-7-9").
 */
function getRedundantPartners(signalOrGuiId, hardwareVersion) {
	const version = assertHardwareVersion(hardwareVersion);
	const resolved = resolveSignal(signalOrGuiId, version);
	const tag = resolved.tag;
	const pairs = REDUNDANT_INPUT_PAIRS[version];
	const partnerTags = new Set();

	if (pairs[tag]) {
		for (const t of pairs[tag]) partnerTags.add(t);
	}
	for (const [primaryTag, twins] of Object.entries(pairs)) {
		if (twins.includes(tag)) {
			partnerTags.add(primaryTag);
		}
	}

	return Array.from(partnerTags).map((pTag) => resolveSignal(pTag, version));
}

/** Loco-selection (LOCO SEL 1-4) digital inputs that are session-dependent. */
const LOCO_SEL_TAGS = ["I-80", "I-81", "I-82", "I-83"];

/**
 * Coerce a session-style object (snake_case `loco_type` / `aux_converter` /
 * `dbr_type`) into the camelCase shape accepted by resolveLocoSelection.
 * Other inputs (string IDs, camelCase objects, nested locoSelection) pass through.
 */
function coerceLocoOption(locoOption) {
	if (
		locoOption &&
		typeof locoOption === "object" &&
		("loco_type" in locoOption ||
			"aux_converter" in locoOption ||
			"dbr_type" in locoOption)
	) {
		return {
			locoType: locoOption.loco_type,
			auxConverter: locoOption.aux_converter,
			dbrType: locoOption.dbr_type,
		};
	}
	return locoOption;
}

/**
 * Dynamic Manual Dashboard "Reset to Default" HIGH signal list.
 *
 * Non-loco healthy defaults come from MANUAL_DEFAULT_HIGH_SIGNALS[version]; the
 * I-80..I-83 LOCO SEL bits are computed from the active loco selection instead of
 * hardcoding WAG-5. When `locoOption` is omitted, falls back to WAG-5 / ARNO /
 * Roof-Mounted (identical to the legacy default).
 *
 * @param {string} hardwareVersion - 'v2' | 'v3'
 * @param {string|Object} [locoOption] - loco id ("WAP-4"), camelCase object,
 *   or session object ({ loco_type, aux_converter, dbr_type })
 * @returns {string[]} Signal tags (e.g. "I-19", "I-80") set to HIGH
 */
function getManualDefaultHighSignals(hardwareVersion, locoOption) {
	const version = assertHardwareVersion(hardwareVersion);
	const selection = resolveLocoSelection(coerceLocoOption(locoOption));
	const locoBits = LOCO_SEL_TAGS.filter((tag) => selection.signals[tag] === 1);
	// Keep original ordering: loco bits take the place of the legacy I-80 slot.
	const result = [];
	let locoInserted = false;
	for (const tag of MANUAL_DEFAULT_HIGH_SIGNALS[version]) {
		if (LOCO_SEL_TAGS.includes(tag)) {
			if (!locoInserted) {
				result.push(...locoBits);
				locoInserted = true;
			}
		} else {
			result.push(tag);
		}
	}
	if (!locoInserted) result.push(...locoBits);
	return result;
}

function getManualDefaultHighGuiIds(hardwareVersion, locoOption) {
	const version = assertHardwareVersion(hardwareVersion);
	return getManualDefaultHighSignals(version, locoOption).map(
		(tag) => resolveSignal(tag, version).guiId,
	);
}

/**
 * Resolves a signal identifier to its hardware target.
 *
 * @param {string} signal - E.g. "I-00", "I-35", "O-00", "ZSMGR", "BATTERY_VOLTAGE", or direct "do-1-0"
 * @param {string} [hardwareVersion] - Required ('v2' | 'v3') when resolving version-dependent logical aliases
 * @returns {Object} Hardware mapping object
 */
function resolveSignal(signal, hardwareVersion) {
	if (!signal || typeof signal !== "string") {
		throw new Error(`Invalid signal identifier: "${signal}"`);
	}

	const normalized = signal.trim().toUpperCase();

	// Check version-specific logical signal aliases first
	if (LOGICAL_SIGNAL_ALIASES[normalized]) {
		const version = assertHardwareVersion(hardwareVersion);
		const mappedTag = LOGICAL_SIGNAL_ALIASES[normalized][version];
		const resolved = resolveSignal(mappedTag, version);
		return {
			...resolved,
			alias: normalized,
			hardwareVersion: version,
		};
	}

	// Check hardware control aliases (e.g. EN_AMP_1 / en_amp-1)
	if (CONTROL_SIGNAL_ALIASES[normalized]) {
		const entry = CONTROL_SIGNAL_ALIASES[normalized];
		return {
			tag: normalized,
			type: "control",
			devId: entry.devId,
			address: entry.addr,
			guiId: entry.guiId,
		};
	}

	const enAmpMatch = signal.match(/^en_amp-(\d+)$/i);
	if (enAmpMatch) {
		const devId = parseInt(enAmpMatch[1], 10);
		return {
			tag: `EN_AMP_${devId}`,
			type: "control",
			devId,
			address: 32,
			guiId: signal.toLowerCase(),
		};
	}

	// Check analog aliases
	if (ANALOG_SIGNAL_ALIASES[normalized]) {
		const entry = ANALOG_SIGNAL_ALIASES[normalized];
		return {
			tag: normalized,
			type: "analog-out",
			devId: entry.devId,
			address: entry.addr,
			guiId: entry.guiId,
			unit: entry.unit,
		};
	}

	// 1. MPCS Digital Input / Testbench Stimulus (I-00 to I-127)
	const iMatch = normalized.match(/^I-(\d+)$/i);
	if (iMatch) {
		const bitNum = parseInt(iMatch[1], 10);
		if (bitNum < 0 || bitNum > 127) {
			throw new Error(`Stimulus signal ${signal} out of range (0..127)`);
		}
		const devId = Math.floor(bitNum / 16) + 1;
		const coilAddr = bitNum % 16;
		const guiId = `do-${devId}-${coilAddr}`;
		return {
			tag: `I-${String(bitNum).padStart(2, "0")}`,
			type: "stimulus", // Drive via writeCoil
			devId,
			address: coilAddr,
			guiId,
		};
	}

	// 2. MPCS Digital Output / Testbench Response (O-00 to O-79)
	const oMatch = normalized.match(/^O-(\d+)$/i);
	if (oMatch) {
		const outBit = parseInt(oMatch[1], 10);
		if (outBit < 0 || outBit > 79) {
			throw new Error(`Response signal ${signal} out of range (0..79)`);
		}
		const devId = Math.floor(outBit / 8) + 1;
		const pos = (outBit % 8) + 1;
		const addr = DI_POS_TO_ADDR[pos] || pos + 15;
		const guiId = `di-${devId}-${addr}`;
		return {
			tag: `O-${String(outBit).padStart(2, "0")}`,
			type: "response", // Read via readDiscreteInputs / latestIndicatorState
			devId,
			address: addr,
			guiId,
		};
	}

	// 3. Direct GUI IDs: do-X-Y
	const doMatch = signal.match(/^do-(\d+)-(\d+)$/i);
	if (doMatch) {
		const devId = parseInt(doMatch[1], 10);
		const addr = parseInt(doMatch[2], 10);
		const bitNum = (devId - 1) * 16 + addr;
		return {
			tag: `I-${String(bitNum).padStart(2, "0")}`,
			type: "stimulus",
			devId,
			address: addr,
			guiId: signal.toLowerCase(),
		};
	}

	// 4. Direct GUI IDs: di-X-Y
	const diMatch = signal.match(/^di-(\d+)-(\d+)$/i);
	if (diMatch) {
		const devId = parseInt(diMatch[1], 10);
		const addr = parseInt(diMatch[2], 10);
		const pos = DI_ADDR_TO_POS[addr] || (addr >= 16 ? addr - 15 : 1);
		const outBit = (devId - 1) * 8 + (pos - 1);
		return {
			tag: `O-${String(outBit).padStart(2, "0")}`,
			type: "response",
			devId,
			address: addr,
			guiId: signal.toLowerCase(),
		};
	}

	// 5. Direct GUI IDs: ao-X-Y
	const aoMatch = signal.match(/^ao-(\d+)-(\d+)$/i);
	if (aoMatch) {
		const devId = parseInt(aoMatch[1], 10);
		const addr = parseInt(aoMatch[2], 10);
		return {
			tag: signal,
			type: "analog-out",
			devId,
			address: addr,
			guiId: signal.toLowerCase(),
		};
	}

	// 6. Direct GUI IDs: ai-X-Y
	const aiMatch = signal.match(/^ai-(\d+)-(\d+)$/i);
	if (aiMatch) {
		const devId = parseInt(aiMatch[1], 10);
		const addr = parseInt(aiMatch[2], 10);
		return {
			tag: signal,
			type: "analog-in",
			devId,
			address: addr,
			guiId: signal.toLowerCase(),
		};
	}

	throw new Error(`Unknown signal format: "${signal}"`);
}

module.exports = {
	resolveSignal,
	ANALOG_SIGNAL_ALIASES,
	CONTROL_SIGNAL_ALIASES,
	DI_POS_TO_ADDR,
	DI_ADDR_TO_POS,
	REDUNDANT_INPUT_PAIRS,
	LOGICAL_SIGNAL_ALIASES,
	DEFAULT_LOCO_TYPE,
	DEFAULT_AUX_CONVERTER,
	DEFAULT_DBR_TYPE,
	LOCO_SEL3_OPTIONS,
	LOCO_SEL4_OPTIONS,
	LOCO_SELECTION_PROFILES,
	MANUAL_DEFAULT_HIGH_SIGNALS,
	LOCO_SEL_TAGS,
	normalizeHardwareVersion,
	assertHardwareVersion,
	normalizeLocoType,
	normalizeAuxConverter,
	normalizeDbrType,
	extractLocoSelectionInput,
	resolveLocoSelection,
	getLocoSelectionProfiles,
	getLocoSel3Options,
	getLocoSel4Options,
	getRedundantTwins,
	getRedundantPartners,
	getManualDefaultHighSignals,
	getManualDefaultHighGuiIds,
};
