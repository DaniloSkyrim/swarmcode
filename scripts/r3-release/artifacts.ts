// @effect-diagnostics nodeBuiltinImport:off - Stream release asset hashes without buffering the installers.
import * as NodeCrypto from "node:crypto";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { readR3ReleaseFeed, R3_RELEASE_TEAM } from "@t3tools/shared/r3ReleaseFeed";
import { command, failure, readJson, writeJson } from "../r3-update/io.ts";
import { inspectBundle, mountDmg, type Bundle } from "../r3-update/macos.ts";
import { releaseAssetNames, type R3ReleasePlan } from "./model.ts";

const manifestName = "r3-release.json";
const sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const Manifest = Schema.Struct({
  tag: Schema.String,
  sourceCommit: sha,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      digest: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/)),
      size: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
});
export type Manifest = typeof Manifest.Type;

const Metadata = fromYaml(
  Schema.Struct({
    version: Schema.String,
    path: Schema.String,
    sha512: Schema.String,
    files: Schema.Array(
      Schema.Struct({
        url: Schema.String,
        sha512: Schema.String,
        size: Schema.Int,
      }),
    ),
  }),
);

const hashFile = Effect.fn("r3Release.hashFile")(function* (
  file: string,
  algorithm: "sha256" | "sha512",
  encoding: "hex" | "base64",
) {
  const fs = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash(algorithm);
  yield* fs.stream(file).pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
  return hash.digest(encoding);
});

const inventory = Effect.fn("r3Release.inventory")(function* (output: string, plan: R3ReleasePlan) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.forEach(releaseAssetNames(plan), (name) =>
    Effect.gen(function* () {
      const file = path.join(output, name);
      const info = yield* fs.stat(file);
      const size = Number(info.size);
      if (info.type !== "File" || size <= 0 || (yield* fs.realPath(file)) !== file) {
        return yield* failure("verify release asset", file);
      }
      return { name, size, digest: `sha256:${yield* hashFile(file, "sha256", "hex")}` };
    }),
  );
});

const verifyApp = Effect.fn("r3Release.verifyApp")(function* (
  bundle: Bundle,
  plan: R3ReleasePlan,
  commit: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (
    bundle.version !== plan.version ||
    !/^[0-9a-f]{12,40}$/.test(bundle.commit) ||
    !commit.startsWith(bundle.commit)
  ) {
    return yield* failure("verify R3 app provenance", `expected ${plan.version} from ${commit}`);
  }
  const raw = yield* fs.readFileString(
    path.join(bundle.bundle, "Contents", "Resources", "app-update.yml"),
  );
  if (!(yield* readR3ReleaseFeed(raw)))
    return yield* failure("verify packaged update feed", bundle.bundle);
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${R3_RELEASE_TEAM}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;
  yield* command("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    // `=` marks inline requirement text; without it codesign reads a requirement file path.
    `-R=${requirement}`,
    bundle.bundle,
  ]);
  yield* command("/usr/sbin/spctl", ["-a", "-vvv", "-t", "exec", bundle.bundle]);
  yield* command("/usr/bin/xcrun", ["stapler", "validate", bundle.bundle]);
});

export const verifyReleaseArtifacts = Effect.fn("r3Release.verifyArtifacts")(function* (
  output: string,
  plan: R3ReleasePlan,
  sourceCommit: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dmg = path.join(output, plan.dmg);
  const zip = path.join(output, plan.zip);
  yield* command("/usr/bin/codesign", ["--verify", "--strict", dmg]);
  yield* command("/usr/sbin/spctl", [
    "-a",
    "-vvv",
    "-t",
    "open",
    "--context",
    "context:primary-signature",
    dmg,
  ]);
  yield* command("/usr/bin/xcrun", ["stapler", "validate", dmg]);
  yield* Effect.scoped(
    mountDmg(dmg).pipe(Effect.flatMap((bundle) => verifyApp(bundle, plan, sourceCommit))),
  );

  const expanded = yield* fs.makeTempDirectoryScoped({ prefix: "r3-release-zip-" });
  yield* command("/usr/bin/ditto", ["-x", "-k", zip, expanded]);
  const bundle = yield* fs.realPath(path.join(expanded, "R3 Code.app"));
  yield* verifyApp(yield* inspectBundle(bundle), plan, sourceCommit);

  const metadata = yield* fs
    .readFileString(path.join(output, plan.metadata))
    .pipe(Effect.flatMap(Schema.decodeEffect(Metadata)));
  const [file] = metadata.files;
  const hash = yield* hashFile(zip, "sha512", "base64");
  const size = Number((yield* fs.stat(zip)).size);
  if (
    metadata.version !== plan.version ||
    metadata.path !== plan.zip ||
    metadata.sha512 !== hash ||
    metadata.files.length !== 1 ||
    file?.url !== plan.zip ||
    file.sha512 !== hash ||
    file.size !== size
  ) {
    return yield* failure("verify electron-updater metadata", plan.metadata);
  }
  const manifest = { tag: plan.tag, sourceCommit, assets: yield* inventory(output, plan) };
  yield* writeJson(path.join(output, manifestName), manifest);
  return manifest;
}, Effect.scoped);

export const readVerifiedArtifacts = Effect.fn("r3Release.readVerifiedArtifacts")(function* (
  output: string,
  plan: R3ReleasePlan,
) {
  const path = yield* Path.Path;
  const manifest = yield* readJson(Manifest, path.join(output, manifestName));
  if (!manifest || manifest.tag !== plan.tag) {
    return yield* failure("load verified release artifacts", `expected ${plan.tag} in ${output}`);
  }
  const assets = yield* inventory(output, plan);
  if (
    assets.length !== manifest.assets.length ||
    assets.some((asset, index) => {
      const saved = manifest.assets[index];
      return (
        asset.name !== saved?.name || asset.size !== saved.size || asset.digest !== saved.digest
      );
    })
  ) {
    return yield* failure("verify signed release inventory", `assets changed in ${output}`);
  }
  return manifest;
});
