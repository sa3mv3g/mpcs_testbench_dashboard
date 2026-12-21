const { defineConfig } = require("@playwright/test");
const path = require("path");

// Ensure VS Code / Electron host terminals don't force Electron test subjects into Node-only mode
delete process.env.ELECTRON_RUN_AS_NODE;

module.exports = defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.js",
	timeout: 60000, // scale tests need up to 60 s
	use: {
		trace: "on-first-retry",
		electron: {
			args: [path.join(__dirname, "..", "src", "main.js")],
		},
	},
});
