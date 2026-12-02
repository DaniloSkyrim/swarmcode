import {
  AuthEnvironmentMaintainScope,
  R3UpdateDrainRecord,
  Release,
  UpdateConfig,
  UpdateStatus,
  isLiveSubagentShell,
  isR3UpdateBusy,
  launchR3UpdaterArgs,
  launchR3UpdaterLinuxArgs,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isR3UpdatePlatform } from "@t3tools/shared/r3ReleaseFeed";
import { R3_HOME_NAME } from "@t3tools/shared/r3StateHome";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { deriveAuthClientMetadata } from "../auth/utils.ts";
import { BotDatabase } from "../bots/BotDatabase.ts";
import * as ServerConfig from "../config.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { isProcessAlive } from "../serverRuntimeState.ts";
import { r3UpdateDrain } from "./UpdateDrain.ts";

const endpoint = "/api/r3-update";
const updateRequest = Schema.Struct({ action: Schema.Literals(["install", "rollback"]) });

const isR3Desktop = (flavor: string | undefined) => flavor === "r3";

const getContext = Effect.gen(function* () {
  const state = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const root = path.join(home, R3_HOME_NAME);
  const env = yield* HostProcess.Environment;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const ip = deriveAuthClientMetadata({ request }).ipAddress;
  const enabled =
    isR3UpdatePlatform(yield* HostProcess.Platform) &&
    isR3Desktop(env.T3CODE_APP_FLAVOR) &&
    state.stateDir === path.join(home, ".t3", "userdata") &&
    (ip === "127.0.0.1" || ip === "::1");
  return {
    enabled,
    releaseFeed: env.T3CODE_R3_RELEASE_FEED === "1",
    state: state.stateDir,
    root,
    request,
  };
});

const authenticatedDesktop = Effect.gen(function* () {
  const context = yield* getContext;
  if (!context.enabled) return undefined;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(context.request).pipe(Effect.option);
  if (
    session._tag !== "Some" ||
    session.value.subject !== "desktop-bootstrap" ||
    session.value.method !== "bearer-access-token" ||
    !session.value.scopes.includes(AuthEnvironmentMaintainScope)
  ) {
    return undefined;
  }
  return context;
});

const read = <S extends Schema.Constraint>(schema: S, name: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(name)),
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(schema))),
    Effect.catch(() => Effect.undefined),
  );

const getDrainToken = Effect.gen(function* () {
  const context = yield* getContext;
  if (!context.enabled) return undefined;
  const path = yield* Path.Path;
  const saved = yield* read(R3UpdateDrainRecord, path.join(context.state, "update-drain.json"));
  return saved?.token === context.request.headers["x-r3-update-token"] ? saved?.token : undefined;
});

const hasIdleThreads = Effect.gen(function* () {
  const bots = yield* BotDatabase;
  const [{ busy } = { busy: 1 }] = yield* bots<{ busy: number }>`
    SELECT EXISTS(
      SELECT 1 FROM bot_handoffs WHERE status IN ('pending', 'working')
      UNION ALL SELECT 1 FROM bot_inbox_items
      WHERE status = 'pending' AND kind IN ('permission_approval', 'user_question')
    ) AS busy
  `;
  if (busy) return false;
  const orchestrator = yield* OrchestratorV2;
  const { threads, archivedThreads } = yield* orchestrator.getShellSnapshot();
  return !threads.some(isLiveSubagentShell) && !archivedThreads.some(isLiveSubagentShell);
}).pipe(Effect.orElseSucceed(() => false));

const drain = Effect.gen(function* () {
  const token = yield* getDrainToken;
  if (!token) return HttpServerResponse.empty({ status: 403 });
  if (!(yield* hasIdleThreads) || !r3UpdateDrain.close(token, yield* Clock.currentTimeMillis)) {
    return HttpServerResponse.jsonUnsafe({ idle: false });
  }
  const idle = yield* hasIdleThreads;
  if (!idle) r3UpdateDrain.reopen(token);
  return HttpServerResponse.jsonUnsafe({ idle });
});

const undrain = Effect.gen(function* () {
  const token = yield* getDrainToken;
  if (token) r3UpdateDrain.reopen(token);
  return HttpServerResponse.empty({ status: token ? 204 : 403 });
});

const launch = Effect.fn("r3Update.launchDetached")(function* (
  root: string,
  config: typeof UpdateConfig.Type,
  args: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const log = path.join(root, "update.log");
  if ((yield* fs.exists(log)) && (yield* fs.realPath(log)) !== log) return false;
  const label = `com.rohit3a.r3code.update.${yield* Clock.currentTimeMillis}.${process.pid}`;
  const node =
    path.isAbsolute(config.node) && path.isAbsolute(config.repo) ? config.node : undefined;
  if (!node) return false;
  const home = yield* HostProcess.HomeDirectory;
  const script = path.join(config.repo, "scripts", "r3-update.ts");
  // macOS submits a launchd job; Linux starts a transient user unit with this session's display.
  const [launcher, launchArgs] =
    (yield* HostProcess.Platform) === "linux"
      ? [
          "systemd-run",
          launchR3UpdaterLinuxArgs({
            unit: label,
            log,
            home,
            path: config.path,
            env: yield* HostProcess.Environment,
            node,
            script,
            args,
          }),
        ]
      : [
          "/bin/launchctl",
          launchR3UpdaterArgs({
            label,
            log,
            home,
            path: config.path,
            ...(config.signingIdentity ? { signingIdentity: config.signingIdentity } : {}),
            node,
            script,
            args,
          }),
        ];
  if (!launchArgs) return false;
  const child = yield* spawner.spawn(
    ChildProcess.make(launcher, launchArgs, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
  return Number(yield* child.exitCode) === 0;
}, Effect.scoped);

export const readMaintainerUpdateConfig = Effect.fn("r3Update.readMaintainerConfig")(function* (
  root: string,
  hasReleaseFeed: boolean,
) {
  if (hasReleaseFeed) return undefined;
  const path = yield* Path.Path;
  return yield* read(UpdateConfig, path.join(root, "update-config.json"));
});

let nextCheck = 0;
const status = Effect.gen(function* () {
  const context = yield* authenticatedDesktop;
  if (!context) return HttpServerResponse.empty({ status: 404 });
  const path = yield* Path.Path;
  const config = yield* readMaintainerUpdateConfig(context.root, context.releaseFeed);
  if (!config) {
    return HttpServerResponse.empty({ status: 404 });
  }
  const now = yield* Clock.currentTimeMillis;
  const status = yield* read(UpdateStatus, path.join(context.state, "update-status.json"));
  if (now >= nextCheck) {
    nextCheck = now + 15 * 60_000;
    yield* launch(context.root, config, ["--check"]).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not launch R3 update check", cause)),
      Effect.forkDetach,
    );
  }
  return HttpServerResponse.jsonUnsafe(
    {
      configured: true,
      status:
        status && status.workerPid && isR3UpdateBusy(status) && !isProcessAlive(status.workerPid)
          ? { ...status, phase: "failed" }
          : (status ?? null),
      release:
        (yield* read(Schema.NullOr(Release), path.join(context.state, "update-available.json"))) ??
        null,
    },
    { headers: { "cache-control": "no-store" } },
  );
});

const action = Effect.gen(function* () {
  const context = yield* authenticatedDesktop;
  if (!context || context.request.headers.origin !== "r3code://app") {
    return HttpServerResponse.empty({ status: 403 });
  }
  const input = yield* HttpServerRequest.schemaBodyJson(updateRequest).pipe(Effect.option);
  if (input._tag === "None") return HttpServerResponse.empty({ status: 400 });
  const path = yield* Path.Path;
  const config = yield* readMaintainerUpdateConfig(context.root, context.releaseFeed);
  if (!config) {
    return HttpServerResponse.empty({ status: 409 });
  }
  const release = yield* read(
    Schema.NullOr(Release),
    path.join(context.state, "update-available.json"),
  );
  if (!release && input.value.action === "install")
    return HttpServerResponse.empty({ status: 409 });
  const args =
    release && input.value.action === "install" ? ["--yes", "--tag", release.tag] : ["--rollback"];
  const started = yield* launch(context.root, config, args).pipe(Effect.orElseSucceed(() => false));
  return HttpServerResponse.empty({ status: started ? 202 : 503 });
});

export const layer = Layer.mergeAll(
  HttpRouter.add("GET", endpoint, status),
  HttpRouter.add("POST", endpoint, action),
  HttpRouter.add("POST", `${endpoint}/drain`, drain),
  HttpRouter.add("DELETE", `${endpoint}/drain`, undrain),
);
