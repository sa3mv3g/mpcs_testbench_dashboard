const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
	// System API
	getAppVersion: () => ipcRenderer.invoke("system:getAppVersion"),
	getNetworkInterfaces: () => ipcRenderer.invoke("system:getNetworkInterfaces"),
	openExternal: (url) => ipcRenderer.invoke("system:openExternal", url),

	// Modbus API
	connectAllDevices: (interfaceIp, options) =>
		ipcRenderer.invoke("modbus:connectAll", interfaceIp, options),
	disconnectAllDevices: () => ipcRenderer.invoke("modbus:disconnectAll"),
	refreshConnections: () => ipcRenderer.invoke("modbus:refreshConnections"),
	readRegisters: (params) => ipcRenderer.invoke("modbus:readRegisters", params),
	writeRegister: (params) => ipcRenderer.invoke("modbus:writeRegister", params),
	readRawRegister: (params) =>
		ipcRenderer.invoke("modbus:readRawRegister", params),

	// Database API
	getMappedSignals: () => ipcRenderer.invoke("db:getMappedSignals"),
	addMappedSignal: (signal) => ipcRenderer.invoke("db:addMappedSignal", signal),
	updateMappedSignal: (signal) =>
		ipcRenderer.invoke("db:updateMappedSignal", signal),
	deleteMappedSignal: (id) => ipcRenderer.invoke("db:deleteMappedSignal", id),
	getTestMetadata: () => ipcRenderer.invoke("db:getTestMetadata"),
	saveTestMetadata: (metadata) =>
		ipcRenderer.invoke("db:saveTestMetadata", metadata),

	// Startup Session API (plans/startup-session-setup-ux.md)
	getSessionConfig: () => ipcRenderer.invoke("session:get"),
	saveSessionConfig: (config) => ipcRenderer.invoke("session:save", config),
	enterBenchMode: () => ipcRenderer.invoke("session:enter-bench-mode"),
	onSessionUpdated: (callback) => {
		ipcRenderer.removeAllListeners("session:updated");
		ipcRenderer.on("session:updated", (event, data) => callback(data));
	},
	updateRecordingMetadata: (params) =>
		ipcRenderer.invoke("recording:update-metadata", params),
	startRecordingSession: (metadata) =>
		ipcRenderer.invoke("recording:start", metadata),
	stopRecordingSession: () => ipcRenderer.invoke("recording:stop"),
	getRecordingSession: (sessionId) =>
		ipcRenderer.invoke("recording:getSession", sessionId),
	saveDashboardDataAsExcel: (params) =>
		ipcRenderer.invoke("dashboard:saveExcel", params),
	exportExcel: (payload) => ipcRenderer.invoke("dashboard:saveExcel", payload),
	getLayout: () => ipcRenderer.invoke("db:getLayout"),
	clearLayout: () => ipcRenderer.invoke("db:clearLayout"),
	saveLayoutPosition: (params) =>
		ipcRenderer.invoke("db:saveLayoutPosition", params),

	getDesiredStates: () => ipcRenderer.invoke("db:getDesiredStates"),
	setDesiredState: (guiId, value) =>
		ipcRenderer.invoke("db:setDesiredState", { guiId, value }),
	setDesiredStatesBatch: (entries) =>
		ipcRenderer.invoke("db:setDesiredStatesBatch", entries),
	resetAllDesiredStates: () => ipcRenderer.invoke("db:resetAllDesiredStates"),
	resetManualDefaults: (hardwareVersion) =>
		ipcRenderer.invoke("db:resetManualDefaults", hardwareVersion),

	// Generic Interlocking Engine API (plan §6.6)
	listInterlockRules: (filter) =>
		ipcRenderer.invoke("interlock:listRules", filter),
	saveInterlockRule: (rule) => ipcRenderer.invoke("interlock:saveRule", rule),
	deleteInterlockRule: (id) => ipcRenderer.invoke("interlock:deleteRule", id),
	toggleInterlockRule: (id, enabled) =>
		ipcRenderer.invoke("interlock:toggleRule", { id, enabled }),
	resetInterlockRulesToDefaults: () =>
		ipcRenderer.invoke("interlock:resetDefaults"),
	exportInterlockRules: () => ipcRenderer.invoke("interlock:exportRules"),
	importInterlockRules: (options) =>
		ipcRenderer.invoke("interlock:importRules", options),
	getInterlockConfig: () => ipcRenderer.invoke("interlock:getConfig"),
	setInterlockConfig: (patch) =>
		ipcRenderer.invoke("interlock:setConfig", patch),
	triggerInputInterlock: (payload) =>
		ipcRenderer.invoke("interlock:triggerInput", payload),
	onManualSetpointsUpdated: (callback) => {
		ipcRenderer.removeAllListeners("manual:setpoints-updated");
		ipcRenderer.on("manual:setpoints-updated", (event, data) => callback(data));
	},
	onInterlockConfigUpdated: (callback) => {
		ipcRenderer.removeAllListeners("interlock:config-updated");
		ipcRenderer.on("interlock:config-updated", (event, data) => callback(data));
	},

	modbusPreemptWrite: (signal_id, value) =>
		ipcRenderer.invoke("modbus:preemptWrite", { signal_id, value }),
	directWrite: (params) => ipcRenderer.invoke("modbus:directWrite", params),

	// Device Registry API
	getDevices: () => ipcRenderer.invoke("db:getDevices"),
	addDevice: (device) => ipcRenderer.invoke("db:addDevice", device),
	updateDevice: (device) => ipcRenderer.invoke("db:updateDevice", device),
	deleteDevice: (id) => ipcRenderer.invoke("db:deleteDevice", id),

	getDeviceRegisters: (device_id) =>
		ipcRenderer.invoke("db:getDeviceRegisters", device_id),
	addDeviceRegister: (reg) => ipcRenderer.invoke("db:addDeviceRegister", reg),
	updateDeviceRegister: (reg) =>
		ipcRenderer.invoke("db:updateDeviceRegister", reg),
	deleteDeviceRegister: (id) =>
		ipcRenderer.invoke("db:deleteDeviceRegister", id),

	// Sequence Engine API
	getRedundantPartners: (signalOrGuiId, hardwareVersion) =>
		ipcRenderer.invoke(
			"signalMap:getRedundantPartners",
			signalOrGuiId,
			hardwareVersion,
		),
	listSequences: () => ipcRenderer.invoke("sequence:list"),
	getSequence: (id) => ipcRenderer.invoke("sequence:get", id),
	loadCustomSequence: (filePath) =>
		ipcRenderer.invoke("sequence:loadCustom", filePath),
	startSequence: (sequenceId, options) =>
		ipcRenderer.invoke("sequence:start", sequenceId, options),
	stopSequence: () => ipcRenderer.invoke("sequence:stop"),
	pauseSequence: (message) => ipcRenderer.invoke("sequence:pause", message),
	resumeSequence: () => ipcRenderer.invoke("sequence:resume"),
	getSequenceStatus: () => ipcRenderer.invoke("sequence:status"),
	getSequenceHistory: (limit) => ipcRenderer.invoke("sequence:history", limit),
	getSequenceRun: (id) => ipcRenderer.invoke("sequence:getRun", id),
	exportSequenceCertificate: (runId) =>
		ipcRenderer.invoke("sequence:exportCertificate", runId),

	onSequenceStarted: (callback) => {
		ipcRenderer.removeAllListeners("sequence:started");
		ipcRenderer.on("sequence:started", (event, data) => callback(data));
	},
	onSequenceStepUpdate: (callback) => {
		ipcRenderer.removeAllListeners("sequence:step-update");
		ipcRenderer.on("sequence:step-update", (event, data) => callback(data));
	},
	onSequenceStepProgress: (callback) => {
		ipcRenderer.removeAllListeners("sequence:step-progress");
		ipcRenderer.on("sequence:step-progress", (event, data) => callback(data));
	},
	onSequenceLog: (callback) => {
		ipcRenderer.removeAllListeners("sequence:log");
		ipcRenderer.on("sequence:log", (event, data) => callback(data));
	},
	onSequencePaused: (callback) => {
		ipcRenderer.removeAllListeners("sequence:paused");
		ipcRenderer.on("sequence:paused", (event, data) => callback(data));
	},
	onSequenceResumed: (callback) => {
		ipcRenderer.removeAllListeners("sequence:resumed");
		ipcRenderer.on("sequence:resumed", (event, data) => callback(data));
	},
	onSequencePauseState: (callback) => {
		ipcRenderer.removeAllListeners("sequence:pause-state");
		ipcRenderer.on("sequence:pause-state", (event, data) => callback(data));
	},
	onSequenceFinished: (callback) => {
		ipcRenderer.removeAllListeners("sequence:finished");
		ipcRenderer.on("sequence:finished", (event, data) => callback(data));
	},

	// Calibration API
	performCalibration: (params) =>
		ipcRenderer.invoke("calibration:perform", params),
	calibrationReadCurrent: (params) =>
		ipcRenderer.invoke("calibration:readCurrent", params),
	linearRegression: (points) =>
		ipcRenderer.invoke("calibration:linearRegression", points),
	saveCalibrationHistory: (history) =>
		ipcRenderer.invoke("db:saveCalibrationHistory", history),
	getCalibrationHistory: (signal_label) =>
		ipcRenderer.invoke("db:getCalibrationHistory", signal_label),

	// Receive events from Main Process (e.g. state updates)
	onStateUpdate: (callback) =>
		ipcRenderer.on("state-update", (event, data) => callback(data)),
	removeStateUpdateListener: () =>
		ipcRenderer.removeAllListeners("state-update"),

	onDiscoveryDeviceFound: (callback) => {
		ipcRenderer.removeAllListeners("discovery:device-found");
		ipcRenderer.on("discovery:device-found", (event, device) =>
			callback(device),
		);
	},

	onNetworkUpdate: (callback) =>
		ipcRenderer.on("network-update", (event, data) => callback(data)),

	onRecordingTick: (callback) =>
		ipcRenderer.on("recording:tick", (event, data) => callback(data)),
	removeRecordingTickListener: () =>
		ipcRenderer.removeAllListeners("recording:tick"),

	// Send events to Main Process (e.g. active dashboard changes)
	setActiveDashboard: (tabName) =>
		ipcRenderer.send("app:setActiveDashboard", tabName),
});

// Expose electronAPI for Excel export and file integrations
contextBridge.exposeInMainWorld("electronAPI", {
	getAppVersion: () => ipcRenderer.invoke("system:getAppVersion"),
	openExternal: (url) => ipcRenderer.invoke("system:openExternal", url),
	exportExcel: (payload) => ipcRenderer.invoke("dashboard:saveExcel", payload),
	saveDashboardDataAsExcel: (payload) =>
		ipcRenderer.invoke("dashboard:saveExcel", payload),
});
