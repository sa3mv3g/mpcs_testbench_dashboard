const ModbusRTU = require("modbus-serial");
const {
	DI_POS_TO_ADDR,
	DI_ADDR_TO_POS,
} = require("../src/sequence-engine/signal-map");

const BASE_PORT = 15601;
const NUM_BOARDS = 8;
const MAX_MEMORY_ADDRESS = 10000; // Default size for memory arrays

class ModbusBoard {
	constructor(boardId, port) {
		this.boardId = boardId;
		this.port = port;
		this.coils = Buffer.alloc(MAX_MEMORY_ADDRESS).fill(0);
		this.discreteInputs = Buffer.alloc(MAX_MEMORY_ADDRESS).fill(0);
		this.inputRegisters = new Uint16Array(MAX_MEMORY_ADDRESS).fill(0);
		this.holdingRegisters = new Uint16Array(MAX_MEMORY_ADDRESS).fill(0);
		this.writeHistory = []; // Stores { boardId, port, fc, address, value, rawValues, timestamp }

		// Initialize version registers for JerryDevice compatibility
		this.inputRegisters[100] = 0; // Major version (0)
		this.inputRegisters[101] = 8; // Minor version (8)
		this.inputRegisters[102] = 0; // Patch version (0) - matching "0.8.0" expected

		this.server = null;
		this.vector = this._createVector();
	}

	_createVector() {
		return {
			getCoil: async (addr, unitID) => {
				if (addr >= 16 && addr < 24) {
					return Boolean(this.coils[addr] || this.discreteInputs[addr]);
				}
				return Boolean(this.coils[addr]);
			},
			setCoil: async (addr, value, unitID) => {
				this.coils[addr] = value ? 1 : 0;
				this.writeHistory.push({
					boardId: this.boardId,
					port: this.port,
					fc: 5,
					address: addr,
					value: value ? 1 : 0,
					timestamp: Date.now(),
				});
				this._onWrite(5, addr, value ? 1 : 0);
			},
			getDiscreteInput: async (addr, unitID) => {
				return this.discreteInputs[addr] === 1;
			},
			getInputRegister: async (addr, unitID) => {
				// Special handling for version registers
				if (addr >= 100 && addr <= 102) {
					return this.inputRegisters[addr];
				}
				return this.inputRegisters[addr];
			},
			getHoldingRegister: async (addr, unitID) => {
				return this.holdingRegisters[addr];
			},
			setRegister: async (addr, value, unitID) => {
				this.holdingRegisters[addr] = value;
				this.writeHistory.push({
					boardId: this.boardId,
					port: this.port,
					fc: 6,
					address: addr,
					value: value,
					timestamp: Date.now(),
				});
				this._onWrite(6, addr, value);
			},
			// For multiple coils write function code 15
			setCoils: async (addr, values, unitID) => {
				for (let i = 0; i < values.length; i++) {
					const currentAddr = addr + i;
					this.coils[currentAddr] = values[i] ? 1 : 0;
					this.writeHistory.push({
						boardId: this.boardId,
						port: this.port,
						fc: 15,
						address: currentAddr,
						value: values[i] ? 1 : 0,
						timestamp: Date.now(),
					});
					this._onWrite(15, currentAddr, values[i] ? 1 : 0);
				}
			},
			// For multiple registers write function code 16
			setRegisters: async (addr, values, unitID) => {
				for (let i = 0; i < values.length; i++) {
					const currentAddr = addr + i;
					this.holdingRegisters[currentAddr] = values[i];
					this.writeHistory.push({
						boardId: this.boardId,
						port: this.port,
						fc: 16,
						address: currentAddr,
						value: values[i],
						rawValues: values,
						timestamp: Date.now(),
					});
					this._onWrite(16, currentAddr, values[i]);
				}
			},
		};
	}

	_onWrite = (fc, address, value) => {
		/* Default no-op, can be set by cluster */
	};

	async start() {
		return new Promise((resolve, reject) => {
			try {
				this.server = new ModbusRTU.ServerTCP(this.vector, {
					host: "127.0.0.1",
					port: this.port,
					debug: false, // Set to true for Modbus traffic debugging
				});

				this.server.on("error", (err) => {
					console.error(
						`[ModbusBoard ${this.boardId}] Server Error:`,
						err.message,
					);
				});

				this.server.on("socketError", (err) => {
					console.error(
						`[ModbusBoard ${this.boardId}] Socket Error:`,
						err.message,
					);
				});

				this.server.on("initialized", () => {
					console.log(
						`[ModbusBoard ${this.boardId}] Modbus TCP Server started on 127.0.0.1:${this.port}`,
					);
					resolve();
				});

				// Workaround for 'initialized' event not always firing in modbus-serial
				setTimeout(() => {
					if (!this.server._server.listening) {
						reject(
							new Error(
								`[ModbusBoard ${this.boardId}] Server failed to start on 127.0.0.1:${this.port} after timeout`,
							),
						);
					}
				}, 1000); // Give it a second to bind
			} catch (err) {
				reject(
					new Error(
						`[ModbusBoard ${this.boardId}] Failed to start server: ${err.message}`,
					),
				);
			}
		});
	}

	async stop() {
		if (this.server) {
			console.log(
				`[ModbusBoard ${this.boardId}] Stopping Modbus TCP Server on 127.0.0.1:${this.port}`,
			);
			await this.server.close();
			this.server = null;
		}
	}

	// --- Inspection APIs ---
	getCoil(address) {
		return this.coils[address] === 1;
	}

	getDiscreteInput(address) {
		return this.discreteInputs[address] === 1;
	}

	getInputRegister(address) {
		return this.inputRegisters[address];
	}

	getHoldingRegister(address) {
		return this.holdingRegisters[address];
	}

	getWriteHistory(address = null) {
		if (address !== null) {
			return this.writeHistory.filter((entry) => entry.address === address);
		}
		return this.writeHistory;
	}
}

class ModbusSimulatorCluster {
	constructor(basePort = BASE_PORT, numBoards = NUM_BOARDS) {
		this.boards = new Map();
		this.basePort = basePort;
		this.numBoards = numBoards;
		this.feedbackDelayMs = 0;
		this.expectedRedundantVersion = null; // Optional 'v2' | 'v3' strict redundant check
		this._mpcsState = {
			djLatched: false,
			c118ClosedConfirmed: false,
			djClosed: false,
			djWatchdogTripped: false,
			q118Tripped: false,
			q118Satisfied: false,
			lineContactorsLatched: false,
			vcdWarnActive: false,
			vcdPenaltyTripped: false,
			djWatchdogTimer: null,
			q118Timer: null,
			vcdWarnTimer: null,
			vcdPenaltyTimer: null,
			tc01DelayTimer: null,
		};
		for (let i = 0; i < numBoards; i++) {
			const boardId = i + 1;
			const port = basePort + i;
			this.boards.set(boardId, new ModbusBoard(boardId, port));
		}
		// O-01 (C118) is active-low: idle / de-energized state is 1
		this._setMpcsOutput(1, 1);
		this.setReactiveLogic(this._defaultReactiveLogic);
	}

	_clearMpcsTimers() {
		const s = this._mpcsState;
		if (!s) return;
		for (const key of [
			"djWatchdogTimer",
			"q118Timer",
			"vcdWarnTimer",
			"vcdPenaltyTimer",
			"tc01DelayTimer",
		]) {
			if (s[key]) {
				clearTimeout(s[key]);
				s[key] = null;
			}
		}
	}

	_getCoilBit(bitNum) {
		const boardId = Math.floor(bitNum / 16) + 1;
		const addr = bitNum % 16;
		if (!this.boards.has(boardId)) return false;
		return Boolean(this.getBoard(boardId).coils[addr]);
	}

	_setMpcsOutput(outNum, val) {
		const boardId = Math.floor(outNum / 8) + 1;
		const pos = (outNum % 8) + 1;
		const addr = DI_POS_TO_ADDR[pos];
		if (!this.boards.has(boardId) || addr === undefined) return;
		const b = this.getBoard(boardId);
		const bit = val ? 1 : 0;
		b.discreteInputs[addr] = bit;
		b.coils[addr] = bit;
	}

	// Default closed-loop reactive logic for Medha MPCS simulation (TC-01..TC-10 & TS-00)
	_defaultReactiveLogic = (cluster, sourceBoardId, fc, address, value) => {
		const s = cluster._mpcsState;
		const b1 = cluster.boards.has(1) ? cluster.getBoard(1) : null;
		const b4 = cluster.boards.has(4) ? cluster.getBoard(4) : null;
		const b5 = cluster.boards.has(5) ? cluster.getBoard(5) : null;
		const b7 = cluster.boards.has(7) ? cluster.getBoard(7) : null;

		const isV3 = cluster.expectedRedundantVersion === "v3";
		const hasCabRedundantMatch = () => {
			if (!b7 || !cluster.expectedRedundantVersion) return true;
			if (cluster.expectedRedundantVersion === "v2") {
				return Boolean(b7.coils[12]); // I-108 (BL)
			}
			if (cluster.expectedRedundantVersion === "v3") {
				return Boolean(b7.coils[0]); // I-96 (BL2)
			}
			return true;
		};
		const hasSafetyRedundantMatch = () => {
			if (!b7 || !cluster.expectedRedundantVersion) return true;
			if (cluster.expectedRedundantVersion === "v2") {
				return Boolean(b7.coils[9]); // I-105 (QLM)
			}
			if (cluster.expectedRedundantVersion === "v3") {
				return Boolean(b7.coils[6]); // I-102 (QLM)
			}
			return true;
		};

		const cabActive =
			cluster._getCoilBit(48) &&
			cluster._getCoilBit(72) &&
			hasCabRedundantMatch();

		const ohePresent = Boolean(
			b1 && b1.coils[32] && b1.holdingRegisters[0] >= 5000,
		);

		const safetyHealthy =
			cluster._getCoilBit(49) &&
			cluster._getCoilBit(50) &&
			cluster._getCoilBit(51) &&
			cluster._getCoilBit(52) &&
			cluster._getCoilBit(53) &&
			cluster._getCoilBit(54) &&
			cluster._getCoilBit(64) &&
			cluster._getCoilBit(65) &&
			cluster._getCoilBit(45) &&
			!cluster._getCoilBit(85) &&
			hasSafetyRedundantMatch();

		const djFb = isV3 ? cluster._getCoilBit(60) : cluster._getCoilBit(35);
		const c106Fb = isV3 ? cluster._getCoilBit(17) : cluster._getCoilBit(56);
		const bvOn = isV3 ? cluster._getCoilBit(35) : cluster._getCoilBit(55);
		const c118NcClosed = cluster._getCoilBit(63);
		const blvmtOn = isV3 ? cluster._getCoilBit(61) : cluster._getCoilBit(15);
		const vcdResetOn = isV3
			? cluster._getCoilBit(88)
			: cluster._getCoilBit(126);
		const arnoBus = b4 ? b4.holdingRegisters[0] : 0;
		const tmVoltage = b5 ? b5.holdingRegisters[0] : 0;
		const bldjOn = cluster._getCoilBit(0);
		const bprdjOn = cluster._getCoilBit(1);
		const blowersOk =
			cluster._getCoilBit(4) ||
			cluster._getCoilBit(2) ||
			cluster._getCoilBit(3);

		// If Cab is OFF, reset MPCS state & all outputs
		if (!cabActive) {
			cluster._clearMpcsTimers();
			s.djLatched = false;
			s.c118ClosedConfirmed = false;
			s.djClosed = false;
			s.djWatchdogTripped = false;
			s.q118Tripped = false;
			s.q118Satisfied = false;
			s.lineContactorsLatched = false;
			s.vcdWarnActive = false;
			s.vcdPenaltyTripped = false;
			for (const o of [0, 2, 3, 10, 26, 27, 28, 77, 79]) {
				cluster._setMpcsOutput(o, 0);
			}
			// O-01 (C118) is active-low: de-energized = 1
			cluster._setMpcsOutput(1, 1);
			return;
		}

		// 1. Pantograph Electrovalves (O-02 VEPT1 / O-03 VEPT2) — requires BV=0 (not earthed)
		const panto1Cmd = cluster._getCoilBit(5) && !bvOn;
		const panto2Cmd = cluster._getCoilBit(6) && !bvOn;
		const pantoCmd = panto1Cmd || panto2Cmd;
		cluster._setMpcsOutput(2, panto1Cmd ? 1 : 0);
		cluster._setMpcsOutput(3, panto2Cmd ? 1 : 0);

		const grAtZero =
			cluster._getCoilBit(16) &&
			cluster._getCoilBit(19) &&
			cluster._getCoilBit(20) &&
			cluster._getCoilBit(24);
		const blowerContactorsOpen =
			!cluster._getCoilBit(23) && !c106Fb && !cluster._getCoilBit(66);

		// 2. Safety Fault Trip (e.g. QLM I-54 dropped to 0 in TS-00 Step 10)
		if (!safetyHealthy) {
			s.djLatched = false;
			s.c118ClosedConfirmed = false;
			s.djClosed = false;
			s.lineContactorsLatched = false;
			if (s.djWatchdogTimer) {
				clearTimeout(s.djWatchdogTimer);
				s.djWatchdogTimer = null;
			}
			if (s.q118Timer) {
				clearTimeout(s.q118Timer);
				s.q118Timer = null;
			}
		} else {
			// Reset fault trip latches if BLRDJ (I-01) is newly pressed
			if (sourceBoardId === 1 && fc === 5 && address === 1 && value === 1) {
				s.djWatchdogTripped = false;
				s.q118Tripped = false;
				s.vcdPenaltyTripped = false;
			}

			// DJ Closing Command via BLRDJ (I-01) while BLDJ (I-00), Panto, OHE 110VAC, GR-0, and C118 N/C (I-63=1) are ready
			if (
				bldjOn &&
				bprdjOn &&
				pantoCmd &&
				ohePresent &&
				grAtZero &&
				blowerContactorsOpen &&
				!s.djWatchdogTripped &&
				!s.q118Tripped &&
				!s.vcdPenaltyTripped
			) {
				if (!s.djLatched && c118NcClosed) {
					s.djLatched = true;
					s.c118ClosedConfirmed = false;
					if (s.djWatchdogTimer) clearTimeout(s.djWatchdogTimer);
					s.djWatchdogTimer = setTimeout(() => {
						s.djWatchdogTimer = null;
						const curDjFb = isV3
							? cluster._getCoilBit(60)
							: cluster._getCoilBit(35);
						if ((!curDjFb || !s.c118ClosedConfirmed) && s.djLatched) {
							s.djWatchdogTripped = true;
							s.djLatched = false;
							s.c118ClosedConfirmed = false;
							s.djClosed = false;
							cluster._setMpcsOutput(0, 0);
							cluster._setMpcsOutput(1, 1);
							cluster._setMpcsOutput(28, 1);
						}
					}, 2500);
				}
			}

			if (!bldjOn) {
				s.djLatched = false;
				s.c118ClosedConfirmed = false;
				s.djClosed = false;
				if (s.djWatchdogTimer) {
					clearTimeout(s.djWatchdogTimer);
					s.djWatchdogTimer = null;
				}
				if (s.q118Timer) {
					clearTimeout(s.q118Timer);
					s.q118Timer = null;
				}
			}
		}

		// Track C118 closing confirmation: I-63 (C118 N/C) opens (-> 0) while O-01 is energized
		if (s.djLatched && !s.djClosed && !c118NcClosed) {
			s.c118ClosedConfirmed = true;
		}

		// DJ Confirmed Closed when DJ_FB=1 AND C118 N/C opened (I-63=0) + Arno bus >= 300V
		if (s.djLatched && djFb && s.c118ClosedConfirmed) {
			if (s.djWatchdogTimer) {
				clearTimeout(s.djWatchdogTimer);
				s.djWatchdogTimer = null;
			}
			if (arnoBus >= 5000) {
				s.djClosed = true;
			}
			if (blowersOk) {
				s.q118Satisfied = true;
				if (s.q118Timer) {
					clearTimeout(s.q118Timer);
					s.q118Timer = null;
				}
			} else if (!s.q118Satisfied && !s.q118Timer && !s.q118Tripped) {
				// Q118 safety timer: if no blower feedback arrives within 5.6s, trip DJ
				s.q118Timer = setTimeout(() => {
					s.q118Timer = null;
					const anyBlower =
						cluster._getCoilBit(4) ||
						cluster._getCoilBit(2) ||
						cluster._getCoilBit(3);
					if (!anyBlower && s.djLatched) {
						s.q118Tripped = true;
						s.djLatched = false;
						s.c118ClosedConfirmed = false;
						s.djClosed = false;
						cluster._setMpcsOutput(0, 0);
						cluster._setMpcsOutput(1, 1);
						cluster._setMpcsOutput(28, 1);
					}
				}, 5600);
			}
		}

		const djCoilOn =
			s.djLatched &&
			safetyHealthy &&
			ohePresent &&
			!s.djWatchdogTripped &&
			!s.q118Tripped &&
			!s.vcdPenaltyTripped;

		// Starting Contactor C118 (O-01, active-low) energizes (= 0) with DJ closing coil until Arno confirms up to speed (= 1)
		cluster._setMpcsOutput(1, djCoilOn && !s.djClosed ? 0 : 1);

		// DJ Coil (O-00) & Red LSDJ Lamp (O-28)
		cluster._setMpcsOutput(0, djCoilOn ? 1 : 0);
		if (djCoilOn) {
			cluster._setMpcsOutput(28, 0);
		} else if (cluster.feedbackDelayMs > 0) {
			if (s.tc01DelayTimer) clearTimeout(s.tc01DelayTimer);
			s.tc01DelayTimer = setTimeout(() => {
				const stillCab =
					cluster._getCoilBit(48) &&
					cluster._getCoilBit(72) &&
					hasCabRedundantMatch();
				if (stillCab && !cluster.getDiscreteInput(1, DI_POS_TO_ADDR[1])) {
					cluster._setMpcsOutput(28, 1);
				}
			}, cluster.feedbackDelayMs);
		} else {
			cluster._setMpcsOutput(28, 1);
		}

		// 3. Reverser Forward (O-10 J_FOR) & Line Contactors (O-26, O-27)
		const jForOn =
			djCoilOn && cluster._getCoilBit(27) && !cluster._getCoilBit(32);
		cluster._setMpcsOutput(10, jForOn ? 1 : 0);

		if (!djCoilOn || !cluster._getCoilBit(30) || !cluster._getCoilBit(31)) {
			s.lineContactorsLatched = false;
		} else if (jForOn && blvmtOn && cluster._getCoilBit(26)) {
			s.lineContactorsLatched = true;
		}
		cluster._setMpcsOutput(26, s.lineContactorsLatched ? 1 : 0);
		cluster._setMpcsOutput(27, s.lineContactorsLatched ? 1 : 0);

		// 4. VCD Alertness Cycle (O-79 Warning & O-77 EM Valve, when Boards 9-10 exist)
		if (cluster.boards.has(10)) {
			if (djCoilOn && tmVoltage >= 50) {
				if (vcdResetOn) {
					s.vcdWarnActive = false;
					cluster._setMpcsOutput(79, 0);
					if (s.vcdWarnTimer) {
						clearTimeout(s.vcdWarnTimer);
						s.vcdWarnTimer = null;
					}
					if (s.vcdPenaltyTimer) {
						clearTimeout(s.vcdPenaltyTimer);
						s.vcdPenaltyTimer = null;
					}
				} else if (
					!s.vcdWarnActive &&
					!s.vcdWarnTimer &&
					!s.vcdPenaltyTripped
				) {
					s.vcdWarnTimer = setTimeout(() => {
						s.vcdWarnTimer = null;
						s.vcdWarnActive = true;
						cluster._setMpcsOutput(79, 1);
						s.vcdPenaltyTimer = setTimeout(() => {
							s.vcdPenaltyTimer = null;
							if (s.vcdWarnActive) {
								s.vcdPenaltyTripped = true;
								s.djLatched = false;
								s.djClosed = false;
								cluster._setMpcsOutput(77, 1);
								cluster._setMpcsOutput(0, 0);
								cluster._setMpcsOutput(28, 1);
							}
						}, 4500);
					}, 1500);
				}
			} else if (!s.vcdPenaltyTripped) {
				s.vcdWarnActive = false;
				cluster._setMpcsOutput(79, 0);
				cluster._setMpcsOutput(77, 0);
				if (s.vcdWarnTimer) {
					clearTimeout(s.vcdWarnTimer);
					s.vcdWarnTimer = null;
				}
				if (s.vcdPenaltyTimer) {
					clearTimeout(s.vcdPenaltyTimer);
					s.vcdPenaltyTimer = null;
				}
			}
		}

		// Legacy example: Board 2 HR 0 -> Board 3 IR 0
		if (
			sourceBoardId === 2 &&
			fc === 6 &&
			address === 0 &&
			cluster.boards.has(3)
		) {
			cluster.getBoard(3).inputRegisters[0] = value;
		}
	};

	async startAll() {
		console.log(
			`Starting ${this.numBoards} Modbus boards from port ${this.basePort}...`,
		);
		const startPromises = Array.from(this.boards.values()).map((board) =>
			board.start(),
		);
		await Promise.all(startPromises);
		console.log("All Modbus boards started.");
	}

	async stopAll() {
		this._clearMpcsTimers();
		console.log("Stopping all Modbus boards...");
		const stopPromises = Array.from(this.boards.values()).map((board) =>
			board.stop(),
		);
		await Promise.all(stopPromises);
		console.log("All Modbus boards stopped.");
	}

	getBoard(boardId) {
		if (!this.boards.has(boardId)) {
			throw new Error(`Board with ID ${boardId} not found.`);
		}
		return this.boards.get(boardId);
	}

	// Proxy inspection APIs to specific board
	getCoil(boardId, address) {
		return this.getBoard(boardId).getCoil(address);
	}

	getDiscreteInput(boardId, address) {
		return this.getBoard(boardId).getDiscreteInput(address);
	}

	getInputRegister(boardId, address) {
		return this.getBoard(boardId).getInputRegister(address);
	}

	getHoldingRegister(boardId, address) {
		return this.getBoard(boardId).getHoldingRegister(address);
	}

	getWriteHistory(boardId, address = null) {
		return this.getBoard(boardId).getWriteHistory(address);
	}

	getAllBoardPorts() {
		return Array.from(this.boards.values()).map((board) => board.port);
	}

	// Reactive engine logic can go here or be injected
	setReactiveLogic(logicFunction) {
		Array.from(this.boards.values()).forEach((board) => {
			board._onWrite = (fc, address, value) => {
				logicFunction(this, board.boardId, fc, address, value);
			};
		});
	}
}

// Allow direct CLI execution
if (require.main === module) {
	const simulator = new ModbusSimulatorCluster();
	simulator.startAll().catch((err) => {
		console.error("Failed to start simulator cluster:", err);
		process.exit(1);
	});

	// Keep process alive
	process.on("SIGINT", async () => {
		console.log("Received SIGINT. Shutting down simulators...");
		await simulator.stopAll();
		process.exit(0);
	});
}

module.exports = { ModbusSimulatorCluster, ModbusBoard, BASE_PORT, NUM_BOARDS };
