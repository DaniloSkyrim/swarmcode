#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

const GT_APPS = ["apps/mobile", "apps/desktop"];
const APPS = ["apps/web", ...GT_APPS];
const root = NodePath.resolve(import.meta.dirname, "..");
let failed = false;

// Web splits fork-owned copy into the R3 overlay catalog, so the stock GT check would
// either move those strings back into upstream files or report them as stale.
const web = NodeChildProcess.spawnSync(process.execPath, ["scripts/r3-i18n.ts", "--check"], {
  cwd: root,
  encoding: "utf8",
});
if (web.status !== 0) {
  failed = true;
  console.error(`apps/web: R3 catalog check failed\n${web.stdout}${web.stderr}`);
}

for (const app of GT_APPS) {
  // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
  const gt = NodeChildProcess.spawnSync(
    process.execPath,
    ["node_modules/gt/bin/main.js", "generate", "--check"],
    { cwd: NodePath.join(root, app), encoding: "utf8" },
  );
  if (gt.status !== 0) {
    failed = true;
    console.error(`${app}: catalogs are out of date\n${gt.stdout}${gt.stderr}`);
  }
}

if (failed) {
  console.error(
    "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog.",
  );
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${APPS.join(", ")}.`);
}
