// Handle `--version` before enabling compile cache or loading the multi-MB main bundle.
if (process.argv.includes("--version")) {
  const fs = require("node:fs") as typeof import("node:fs");
  const electron = require("electron") as typeof import("electron");
  try {
    fs.writeSync(process.stdout.fd, `${electron.app.getVersion()}\n`);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EPIPE") throw error;
  }
  electron.app.exit(0);
} else {
  require("./compileCache.cjs");
  require("./main.cjs");
}
