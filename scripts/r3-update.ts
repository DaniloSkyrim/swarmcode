#!/usr/bin/env node

import {
  launchR3UpdaterArgs,
  launchR3UpdaterLinuxArgs,
  UpdateConfig,
  UpdateStatus,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Argument, Command, Flag } from "effect/cli";
import {
  command,
  failure,
  formatJson,
  git,
  guardPath,
  holdLock,
  readJson,
  updatePaths,
  writeJson,
} from "./r3-update/io.ts";
import { updateHost } from "./r3-update/host.ts";
import { sameRelease, updaterPath } from "./r3-update/model.ts";
import { pruneLeftovers } from "./r3-update/cleanup.ts";
import { planR3Release } from "./r3-release/model.ts";
import { install, recover, restore } from "./r3-update/install.ts";
import {
  findRelease,
  prepare,
  pushHealthySync,
  rememberArtifact,
  type Report,
} from "./r3-update/prepare.ts";

const bool = (name: string, description: string) =>
  Flag.Boolean(name).pipe(Flag.withDefault(false), Flag.withDescription(description));

const options = {
  dryRun: bool(
    "dry-run",
    "Merge, build, and smoke test in isolation without installing or pushing.",
  ),
  check: bool("check", "Check availability and publish release notes without preparing a build."),
  forRelease: bool(
    "for-release",
    "Check or prepare a release on the selected track independently of the installed app.",
  ),
  status: bool("status", "Print the last updater status as JSON."),
  rollback: bool("rollback", "Restore the previous R3 build. Optionally pass a backup directory."),
  yes: bool("yes", "Authorize installation."),
  push: bool("push", "Fast-forward and push feat/bots-v1 after successful installation."),
  worker: bool("worker", "Run the detached helper body."),
  backupDir: Argument.String("backup-dir").pipe(Argument.optional),
  tag: Flag.String("tag").pipe(Flag.optional),
  skipBuild: Flag.String("skip-build").pipe(Flag.optional),
  channel: Flag.Literals("channel", ["nightly", "stable"]).pipe(Flag.optional),
};

const cli = Command.make("r3-update", options, (opts) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const paths = yield* updatePaths;
      const modes = [opts.status, opts.check, opts.rollback, opts.dryRun].filter(Boolean);
      if (
        modes.length > 1 ||
        (opts.forRelease && !opts.check && !opts.dryRun) ||
        (!opts.rollback && Option.isSome(opts.backupDir)) ||
        (modes.length > 0 && opts.push) ||
        ((opts.status || opts.rollback || opts.check) && Option.isSome(opts.skipBuild))
      ) {
        return yield* failure("validate updater options", "incompatible flags");
      }
      if (opts.status) {
        yield* guardPath(paths.status);
        return yield* Console.log(
          formatJson((yield* readJson(UpdateStatus, paths.status)) ?? null),
        );
      }
      const host = yield* updateHost;
      if (!opts.dryRun && !opts.check && !opts.rollback && !opts.yes) {
        return yield* failure(
          "authorize R3 installation",
          "pass --yes to install, or --dry-run to prepare only",
        );
      }
      const root = yield* fs.realPath(yield* path.fromFileUrl(new URL("..", import.meta.url)));
      yield* guardPath(paths.config);
      const config = yield* readJson(UpdateConfig, paths.config);
      const channel = Option.getOrUndefined(opts.channel) ?? config?.channel ?? "nightly";
      const tag = Option.getOrUndefined(opts.tag);
      if (opts.forRelease && opts.check) {
        const found = yield* findRelease({ root, channel, tag, exactChannel: true });
        return yield* Console.log(formatJson(found));
      }
      const env = yield* HostProcess.Environment;
      const signingIdentity = env.R3_CODESIGN_IDENTITY ?? config?.signingIdentity;
      const node = yield* HostProcess.ExecutablePath;
      const resolveArgument = (value: Option.Option<string>) =>
        Option.getOrUndefined(Option.map(value, (file) => path.resolve(file)));
      const backupDir = resolveArgument(opts.backupDir);
      const skipBuild = resolveArgument(opts.skipBuild);
      const baseParent = yield* fs.realPath(paths.home);
      if (baseParent !== paths.home) return yield* failure("verify home path", paths.home);
      yield* fs.makeDirectory(paths.base, { recursive: true, mode: 0o700 });
      if ((yield* fs.realPath(paths.base)) !== paths.base)
        return yield* failure("verify R3 home", paths.base);

      if (!opts.worker && !opts.dryRun && !opts.check) {
        const log = path.join(paths.base, "update.log");
        yield* guardPath(log);
        const label = `com.rohit3a.r3code.update.${yield* Clock.currentTimeMillis}.${process.pid}`;
        const args = opts.rollback
          ? ["--rollback", ...(backupDir ? [backupDir] : [])]
          : [
              "--yes",
              ...(opts.push ? ["--push"] : []),
              ...Option.match(opts.tag, { onNone: () => [], onSome: (tag) => ["--tag", tag] }),
              ...Option.match(opts.channel, {
                onNone: () => [],
                onSome: (channel) => ["--channel", channel],
              }),
              ...(skipBuild ? ["--skip-build", skipBuild] : []),
            ];
        const script = path.join(root, "scripts", "r3-update.ts");
        if (host.platform === "mac") {
          yield* command(
            "/bin/launchctl",
            launchR3UpdaterArgs({
              label,
              log,
              home: paths.home,
              path: env.PATH ?? "/usr/bin:/bin",
              ...(signingIdentity ? { signingIdentity } : {}),
              node,
              script,
              args,
            }),
          );
        } else {
          const unitArgs = launchR3UpdaterLinuxArgs({
            unit: label,
            log,
            home: paths.home,
            path: env.PATH ?? "/usr/bin:/bin",
            env,
            node,
            script,
            args,
          });
          if (!unitArgs) return yield* failure("start R3 updater", "unsupported path characters");
          yield* command("systemd-run", unitArgs);
        }
        return yield* Console.log(`R3 updater started. See ${paths.status} and ${log}.`);
      }

      yield* guardPath(paths.lock);
      yield* holdLock(paths.lock);
      if ((yield* fs.exists(paths.state)) && (yield* fs.realPath(paths.state)) !== paths.state) {
        return yield* failure("verify R3 state path", paths.state);
      }
      yield* Effect.forEach([paths.status, paths.release, paths.journal], guardPath, {
        discard: true,
      });
      if (opts.check) {
        const installed = yield* host.inspect(host.app);
        const found = yield* findRelease({ root, channel, tag, installed });
        yield* writeJson(paths.release, found.current ? null : found.release);
        return yield* Console.log(
          formatJson({ ...found, autoInstall: config?.autoInstall ?? false }),
        );
      }

      const startedAt = DateTime.formatIso(yield* DateTime.now);
      let status: UpdateStatus = {
        phase: "checking",
        targetTag: tag ?? null,
        startedAt,
        updatedAt: startedAt,
        backupPath: null,
        error: null,
        rolledBack: false,
        dryRun: opts.dryRun,
        workerPid: process.pid,
      };
      const report: Report = Effect.fn("r3Update.report")(function* (phase, patch) {
        status = { ...status, ...patch, phase, updatedAt: DateTime.formatIso(yield* DateTime.now) };
        yield* writeJson(paths.status, status);
      });
      yield* report("checking");

      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          if (!opts.dryRun && (yield* recover(host, paths, report))) {
            return yield* failure(
              "recover R3 update",
              "the previous app was restored; retry when ready",
            );
          }
          if (opts.rollback) {
            return yield* restore({
              host,
              paths,
              report,
              backupPath: backupDir,
              automatic: false,
            });
          }
          const installed = opts.forRelease ? undefined : yield* host.inspect(host.app);
          if (yield* git(root, "diff", "--name-only", "--diff-filter=U")) {
            return yield* failure(
              "verify updater checkout",
              "finish the open checkout merge before starting another update",
            );
          }
          const found = yield* findRelease({
            root,
            channel,
            tag,
            installed,
            exactChannel: opts.forRelease,
          });
          if (found.current && tag === undefined && !opts.forRelease) {
            if (opts.push) {
              if (
                !installed ||
                !found.installedCommit ||
                !(yield* host.health(paths.state, installed))
              ) {
                return yield* failure(
                  "publish installed R3 source",
                  "the installed build or its healthy server could not be verified",
                );
              }
              yield* pushHealthySync(root, found.installedCommit);
            }
            yield* writeJson(paths.release, null);
            return yield* report("complete", { targetTag: found.release.tag });
          }
          const installedTag = installed && `v${installed.version}`;
          if (
            installedTag &&
            compareReleaseTags(
              found.release.tag,
              planR3Release(installedTag)?.upstreamTag ?? installedTag,
            ) < 0
          ) {
            return yield* failure(
              "select update release",
              "use --rollback to restore an older release",
            );
          }
          if (!opts.forRelease && !found.current) yield* writeJson(paths.release, found.release);
          yield* report("merging", { targetTag: found.release.tag });
          const prepared = yield* prepare({
            root,
            paths,
            release: found,
            report,
            pnpm: config?.pnpm ?? (yield* command("/usr/bin/which", ["pnpm"])),
            skipBuild,
            signingIdentity,
            forRelease: opts.forRelease,
            platform: host.platform,
          });
          yield* report("smoke", {
            ...(host.platform === "mac"
              ? { dmg: prepared.artifact }
              : { artifact: prepared.artifact }),
            sourceCommit: prepared.head,
          });
          const bundle = yield* host.openArtifact(prepared.artifact);
          if (
            !sameRelease(bundle.version, found.release.tag) ||
            !/^[0-9a-f]{12,40}$/.test(bundle.commit) ||
            !prepared.head.startsWith(bundle.commit)
          ) {
            return yield* failure(
              "verify build provenance",
              `expected ${found.release.tag} from ${prepared.head}, got ${bundle.version} from ${bundle.commit}`,
            );
          }
          yield* host.smokeTest(bundle, paths.home);
          yield* rememberArtifact(prepared);
          yield* report("ready");
          if (opts.dryRun || !installed) return;
          yield* install({
            host,
            paths,
            report,
            current: installed,
            next: bundle,
            tag: found.release.tag,
            stateMigrationsChanged: prepared.changedMigrations,
          });
          const pnpm = config?.pnpm ?? (yield* command("/usr/bin/which", ["pnpm"]));
          yield* writeJson(paths.config, {
            repo: prepared.worktree,
            node,
            pnpm,
            path: updaterPath(node, pnpm),
            channel,
            autoInstall: config?.autoInstall ?? false,
            ...(signingIdentity ? { signingIdentity } : {}),
          });
          yield* writeJson(paths.release, null);
          if (opts.push) {
            const pushed = yield* pushHealthySync(root, prepared.head).pipe(Effect.exit);
            if (pushed._tag === "Failure") {
              yield* report("complete", { error: Cause.pretty(pushed.cause) });
              return yield* Console.error(status.error);
            }
          }
          yield* report("complete");
          yield* pruneLeftovers({
            root,
            paths,
            keepTag: found.release.tag,
            keepDmg: prepared.artifact,
          }).pipe(Effect.ignore({ log: true }));
        }),
      ).pipe(Effect.exit);
      if (result._tag === "Failure") {
        const error = Cause.pretty(result.cause);
        const recovery =
          opts.dryRun || opts.rollback || status.rolledBack
            ? undefined
            : yield* recover(host, paths, report).pipe(Effect.exit);
        const recoveryError =
          recovery?._tag === "Failure" ? `\nRecovery failed: ${Cause.pretty(recovery.cause)}` : "";
        yield* report(status.phase === "conflicts" ? "conflicts" : "failed", {
          error: error + recoveryError,
          rolledBack: status.rolledBack || (recovery?._tag === "Success" && recovery.value),
        });
        yield* Console.error(status.error);
        process.exitCode = 1;
      }
      yield* Console.log(formatJson(status));
    }),
  ),
).pipe(Command.withDescription("Prepare, install, or restore a local R3 Code desktop build."));

import { compareReleaseTags } from "./r3-update/upstream.ts";

if (import.meta.main) {
  Command.run(cli, { version: "1.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        FetchHttpClient.layer,
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" }),
      ),
    ),
    NodeRuntime.runMain,
  );
}
