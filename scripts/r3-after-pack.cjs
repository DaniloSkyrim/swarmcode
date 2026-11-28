const fs = require("node:fs");
const path = require("node:path");
const prepareServerCompileCache = require("./prepare-server-compile-cache.cjs");

// electron-builder always derives updaterCacheDirName from the package name, `t3code`, which is
// T3 Code's own download cache. Rewrite R3's feed before signing so the two apps never share it.
const R3_UPDATER_CACHE = "r3code-updater";

function useR3UpdaterCache(file) {
  if (!fs.existsSync(file)) return false;
  const raw = fs.readFileSync(file, "utf8");
  const next = /^updaterCacheDirName: .*$/m.test(raw)
    ? raw.replace(/^updaterCacheDirName: .*$/m, `updaterCacheDirName: ${R3_UPDATER_CACHE}`)
    : `${raw.trimEnd()}\nupdaterCacheDirName: ${R3_UPDATER_CACHE}\n`;
  fs.writeFileSync(file, next);
  return true;
}

module.exports = async (context) => {
  const file = path.join(context.packager.getResourcesDir(context.appOutDir), "app-update.yml");
  if (useR3UpdaterCache(file)) console.log(`[r3-after-pack] ${file} uses ${R3_UPDATER_CACHE}`);
  await prepareServerCompileCache(context);
};
module.exports.useR3UpdaterCache = useR3UpdaterCache;
