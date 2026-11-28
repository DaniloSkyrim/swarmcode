import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { R3_RELEASE_TEAM } from "@t3tools/shared/r3ReleaseFeed";
import { failure, run } from "../r3-update/io.ts";

const requiredSigningVariables = [
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "ASC_KEY_ID",
  "ASC_ISSUER_ID",
  "ASC_PRIVATE_KEY",
] as const;

const signingVariables = new Set<string>([
  ...requiredSigningVariables,
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "CSC_NAME",
  "CSC_KEYCHAIN",
  "CSC_IDENTITY_AUTO_DISCOVERY",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
  "APPLE_KEYCHAIN",
  "APPLE_KEYCHAIN_PROFILE",
  "R3_CODESIGN_IDENTITY",
  "R3_CODESIGN_IDENTITY_HASH",
]);

export const withoutAppleSigning = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !signingVariables.has(name)));

export const withoutGitHubAuth = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const {
    GH_TOKEN: _ghToken,
    GITHUB_TOKEN: _gitHubToken,
    GH_ENTERPRISE_TOKEN: _ghEnterpriseToken,
    GITHUB_ENTERPRISE_TOKEN: _gitHubEnterpriseToken,
    ...clean
  } = env;
  return clean;
};

export const withAppleSigning = Effect.fn("r3Release.withAppleSigning")(function* <A, E, R>(
  env: NodeJS.ProcessEnv,
  build: (signing: {
    readonly buildEnv: NodeJS.ProcessEnv;
    readonly notaryArgs: ReadonlyArray<string>;
  }) => Effect.Effect<A, E, R>,
) {
  const missing = requiredSigningVariables.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    return yield* failure("configure R3 signing", `set ${missing.join(", ")}`);
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "r3-signing-" });
      const key = path.join(directory, "AuthKey.p8");
      yield* fs.writeFileString(key, env.ASC_PRIVATE_KEY ?? "", { mode: 0o600, flag: "wx" });
      return yield* build({
        buildEnv: {
          ...withoutGitHubAuth(withoutAppleSigning(env)),
          CSC_LINK: env.APPLE_CERTIFICATE,
          CSC_KEY_PASSWORD: env.APPLE_CERTIFICATE_PASSWORD,
          APPLE_API_KEY: key,
          APPLE_API_KEY_ID: env.ASC_KEY_ID,
          APPLE_API_ISSUER: env.ASC_ISSUER_ID,
          T3CODE_APPLE_TEAM_ID: R3_RELEASE_TEAM,
          CSC_IDENTITY_AUTO_DISCOVERY: "true",
          T3CODE_DESKTOP_VERBOSE: "false",
          DEBUG: "",
          NODE_DEBUG: "",
        },
        notaryArgs: [
          "--key",
          key,
          "--key-id",
          env.ASC_KEY_ID ?? "",
          "--issuer",
          env.ASC_ISSUER_ID ?? "",
        ],
      });
    }),
  );
});

/** Replaces every signing value, and each line of multi-line ones, so a log tail is safe to show. */
export const redactSigning = (text: string, env: NodeJS.ProcessEnv) => {
  const secrets = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (!signingVariables.has(name) || !value || value.length < 4) continue;
    secrets.add(value);
    for (const line of value.split(/\r?\n/)) if (line.trim().length >= 8) secrets.add(line.trim());
  }
  let redacted = text;
  for (const secret of [...secrets].toSorted((a, b) => b.length - a.length)) {
    redacted = redacted.split(secret).join("[redacted]");
  }
  return redacted;
};

export const runSignedBuilder = Effect.fn("r3Release.runSignedBuilder")(function* (
  node: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  // Builder and notarization diagnostics can include signing arguments. Only a redacted tail of a
  // failed build is shown.
  const operation = "build the Developer ID-signed and notarized R3 Code app";
  const result = yield* run(node, args, { cwd, env, isolated: true }).pipe(
    Effect.mapError(() => failure(operation, "could not run desktop builder")),
  );
  if (result.code !== 0) {
    const tail = redactSigning(`${result.stdout}\n${result.stderr}`, env)
      .split("\n")
      .filter((line) => line.trim() && !/^\s+at /.test(line))
      .slice(-40)
      .join("\n");
    return yield* failure(operation, `desktop builder exited with code ${result.code}\n${tail}`);
  }
});

const decodeNotaryResult = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ status: Schema.Literal("Accepted") })),
);

export const notarizeDmg = Effect.fn("r3Release.notarizeDmg")(function* (
  dmg: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
) {
  const operation = "notarize the R3 Code DMG";
  const result = yield* run(
    "/usr/bin/xcrun",
    ["notarytool", "submit", dmg, "--wait", "--output-format", "json", ...args],
    { env, isolated: true },
  ).pipe(Effect.mapError(() => failure(operation, "could not run notarytool")));
  if (result.code !== 0) {
    return yield* failure(operation, `notarytool exited with code ${result.code}`);
  }
  yield* decodeNotaryResult(result.stdout).pipe(
    Effect.mapError(() => failure(operation, "Apple did not accept the DMG")),
  );
});
