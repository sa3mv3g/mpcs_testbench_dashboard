const { EventEmitter } = require("events");
const net = require("net");
const os = require("os");
const Bonjour = require("bonjour-service").Bonjour;
const log = require("electron-log");

const SIMULATOR_BASE_PORT = 15601;
const SIMULATOR_BOARD_COUNT = 8;
const DEFAULT_MODBUS_PORT = 502;
const DEFAULT_PROBE_TIMEOUT_MS = 800;

function isLoopbackIp(ip) {
	if (!ip || typeof ip !== "string") return false;
	const trimmed = ip.trim().toLowerCase();
	return (
		trimmed === "127.0.0.1" ||
		trimmed.startsWith("127.") ||
		trimmed === "::1" ||
		trimmed === "localhost"
	);
}

function isLocalInterfaceIp(ip) {
	if (!ip || typeof ip !== "string") return false;
	const trimmed = ip.trim();
	const interfaces = os.networkInterfaces();
	for (const name of Object.keys(interfaces)) {
		for (const iface of interfaces[name]) {
			if (
				iface.family === "IPv4" &&
				!iface.internal &&
				iface.address === trimmed
			) {
				return true;
			}
		}
	}
	return false;
}

class ModbusDiscovery extends EventEmitter {
	constructor(interfaceIp, options = {}) {
		super();
		this.interfaceIp = interfaceIp;
		this.options = options || {};
		this.bonjour = null;
		this.browser = null;
		this.discoveredDevices = [];
	}

	_probeTcpPort(ip, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
		return new Promise((resolve) => {
			const socket = new net.Socket();
			let settled = false;

			const finish = (reachable) => {
				if (settled) return;
				settled = true;
				socket.removeAllListeners("connect");
				socket.removeAllListeners("timeout");
				socket.removeAllListeners("error");
				socket.on("error", () => {});
				if (reachable) {
					socket.end();
					socket.unref();
				} else {
					socket.destroy();
				}
				resolve(reachable);
			};

			socket.setTimeout(timeoutMs);
			socket.once("connect", () => finish(true));
			socket.once("timeout", () => finish(false));
			socket.once("error", () => finish(false));

			try {
				socket.connect(port, ip);
			} catch (_) {
				finish(false);
			}
		});
	}

	async _discoverByDirectProbe(targetIp) {
		const timeoutMs = this.options.probeTimeoutMs || DEFAULT_PROBE_TIMEOUT_MS;
		const basePort = this.options.basePort || SIMULATOR_BASE_PORT;
		const boardCount = this.options.boardCount || SIMULATOR_BOARD_COUNT;

		const simulatorCandidates = [];
		for (let i = 0; i < boardCount; i++) {
			simulatorCandidates.push({
				id: i,
				ip: targetIp,
				port: basePort + i,
				name: `simulator-${i + 1}`,
			});
		}

		log.info(
			`[ModbusDiscovery] Probing direct Modbus TCP ports ${basePort}-${basePort + boardCount - 1} on ${targetIp}...`,
		);

		const probeResults = await Promise.all(
			simulatorCandidates.map(async (candidate) => ({
				candidate,
				reachable: await this._probeTcpPort(
					candidate.ip,
					candidate.port,
					timeoutMs,
				),
			})),
		);

		for (const { candidate, reachable } of probeResults) {
			if (
				reachable &&
				!this.discoveredDevices.find((d) => d.id === candidate.id)
			) {
				this.discoveredDevices.push(candidate);
				log.info(
					`[ModbusDiscovery] Direct probe found Device ID ${candidate.id} (${candidate.name}) at ${candidate.ip}:${candidate.port}`,
				);
				this.emit("device-found", candidate);
			}
		}

		// Also probe any DB-configured custom ports for boards not found on simulator ports
		const extraCandidates = Array.isArray(this.options.candidatePorts)
			? this.options.candidatePorts
			: [];
		const unmatchedExtras = extraCandidates.filter(
			(c) =>
				c &&
				Number.isInteger(c.id) &&
				c.id >= 0 &&
				Number.isInteger(c.port) &&
				c.port > 0 &&
				!this.discoveredDevices.some((d) => d.id === c.id) &&
				!simulatorCandidates.some((s) => s.port === c.port),
		);

		if (unmatchedExtras.length > 0) {
			const extraResults = await Promise.all(
				unmatchedExtras.map(async (c) => ({
					device: {
						id: c.id,
						ip: targetIp,
						port: c.port,
						name: c.name || `modbus-${c.id + 1}`,
					},
					reachable: await this._probeTcpPort(targetIp, c.port, timeoutMs),
				})),
			);

			for (const { device, reachable } of extraResults) {
				if (
					reachable &&
					!this.discoveredDevices.find((d) => d.id === device.id)
				) {
					this.discoveredDevices.push(device);
					log.info(
						`[ModbusDiscovery] Direct probe found configured Device ID ${device.id} at ${device.ip}:${device.port}`,
					);
					this.emit("device-found", device);
				}
			}
		}

		// Fallback: if no simulator or configured ports responded, check standard Modbus TCP port 502
		if (this.discoveredDevices.length === 0) {
			const standardReachable = await this._probeTcpPort(
				targetIp,
				DEFAULT_MODBUS_PORT,
				timeoutMs,
			);
			if (standardReachable) {
				const device = {
					id: 0,
					ip: targetIp,
					port: DEFAULT_MODBUS_PORT,
					name: "modbus-1",
				};
				this.discoveredDevices.push(device);
				log.info(
					`[ModbusDiscovery] Direct probe found Device ID 0 at ${device.ip}:${device.port}`,
				);
				this.emit("device-found", device);
			}
		}

		this.discoveredDevices.sort((a, b) => a.id - b.id);
		log.info(
			`[ModbusDiscovery] Direct TCP discovery complete on ${targetIp}: found ${this.discoveredDevices.length} device(s).`,
		);
		return this.discoveredDevices;
	}

	_discoverByMdns(durationMs = 3000) {
		return new Promise((resolve, reject) => {
			try {
				log.info(
					`[ModbusDiscovery] Binding mDNS discovery to interface: ${this.interfaceIp}`,
				);
				this.bonjour = new Bonjour({ interface: this.interfaceIp });

				log.info(
					"[ModbusDiscovery] Starting mDNS discovery for _modbus._tcp...",
				);
				this.browser = this.bonjour.find({ type: "modbus" });

				this.browser.on("up", (service) => {
					log.info(
						`[ModbusDiscovery] Found mDNS service: Name=${service.name}, Host=${service.host}, Port=${service.port}, IPs=${service.addresses.join(", ")}`,
					);

					// Parse device ID from service name or host (e.g., "jerry-1" -> 1, "device-3.local" -> 3)
					const nameMatch = service.name.match(/\d+/);
					const hostMatch = service.host.match(/\d+/);
					const idString = nameMatch
						? nameMatch[0]
						: hostMatch
							? hostMatch[0]
							: null;

					if (idString) {
						const id = parseInt(idString, 10);
						// Get the first IPv4 address
						const ip =
							service.addresses.find((addr) => addr.includes(".")) ||
							service.addresses[0];

						// Check if we already found this device to avoid duplicates
						if (!this.discoveredDevices.find((d) => d.id === id)) {
							const device = {
								id,
								ip,
								port: service.port,
								name: service.name,
							};
							this.discoveredDevices.push(device);
							log.info(
								`[ModbusDiscovery] Parsed Device ID ${id} at ${ip}:${service.port}`,
							);

							// Emit event for UI
							this.emit("device-found", device);
						}
					} else {
						log.warn(
							`[ModbusDiscovery] Could not parse device ID from service name (${service.name}) or host (${service.host})`,
						);
					}
				});

				this.browser.on("down", (service) => {
					log.info(`[ModbusDiscovery] Service went down: ${service.name}`);
				});

				// Stop discovery after duration
				setTimeout(() => {
					log.info(
						`[ModbusDiscovery] Discovery timeout reached (${durationMs}ms), stopping...`,
					);
					this.stop();
					resolve(this.discoveredDevices);
				}, durationMs);
			} catch (error) {
				log.error("[ModbusDiscovery] Error during discovery:", error);
				this.stop();
				reject(error);
			}
		});
	}

	/**
	 * Starts discovery and runs it for `durationMs`.
	 * For loopback or custom non-local IPs (such as 127.0.0.1 for the 8-board simulator),
	 * probes Modbus TCP ports directly instead of relying on mDNS multicast.
	 * @param {number} durationMs
	 * @returns {Promise<Array>} Array of discovered devices { id, ip, port, name }
	 */
	async startDiscovery(durationMs = 3000) {
		this.discoveredDevices = [];
		const targetIp = (this.interfaceIp || "").trim();
		const isLoopback = isLoopbackIp(targetIp);
		const isLocalNic = isLocalInterfaceIp(targetIp);
		const isCustom = Boolean(this.options.isCustomIp);

		if (isLoopback || !isLocalNic) {
			log.info(
				`[ModbusDiscovery] Target ${targetIp} is ${isLoopback ? "loopback" : "custom/remote IP"} — using direct TCP port discovery.`,
			);
			return await this._discoverByDirectProbe(targetIp);
		}

		if (isCustom) {
			log.info(
				`[ModbusDiscovery] Custom IP ${targetIp} matches a local NIC — probing direct Modbus TCP ports before mDNS fallback.`,
			);
			const directDevices = await this._discoverByDirectProbe(targetIp);
			if (directDevices.length > 0) {
				return directDevices;
			}
			log.info(
				`[ModbusDiscovery] No direct Modbus TCP devices found on ${targetIp}; falling back to mDNS discovery.`,
			);
		}

		return await this._discoverByMdns(durationMs);
	}

	stop() {
		if (this.browser) {
			this.browser.stop();
			this.browser = null;
		}
		if (this.bonjour) {
			this.bonjour.destroy();
			this.bonjour = null;
		}
	}
}

ModbusDiscovery.isLoopbackIp = isLoopbackIp;
ModbusDiscovery.isLocalInterfaceIp = isLocalInterfaceIp;
ModbusDiscovery.SIMULATOR_BASE_PORT = SIMULATOR_BASE_PORT;
ModbusDiscovery.SIMULATOR_BOARD_COUNT = SIMULATOR_BOARD_COUNT;

module.exports = ModbusDiscovery;
