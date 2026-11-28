import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { R3_RELEASE_REPOSITORY } from "@t3tools/shared/r3ReleaseFeed";
import { command, failure, run } from "../r3-update/io.ts";
import type { Manifest } from "./artifacts.ts";
import { planR3Release, type R3ReleasePlan } from "./model.ts";

const repository = `github.com/${R3_RELEASE_REPOSITORY}`;
const repoArgs = ["--repo", repository];
const Repository = Schema.fromJsonString(
  Schema.Struct({
    visibility: Schema.Literal("PUBLIC"),
    defaultBranchRef: Schema.Struct({ name: Schema.NonEmptyString }),
  }),
);
const Release = Schema.fromJsonString(
  Schema.Struct({
    tagName: Schema.String,
    isDraft: Schema.Boolean,
    isPrerelease: Schema.Boolean,
    url: Schema.String,
    body: Schema.String,
    assets: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        size: Schema.Int,
        digest: Schema.NullOr(Schema.String),
        state: Schema.String,
      }),
    ),
  }),
);
const ReleaseList = Schema.fromJsonString(
  Schema.Array(
    Schema.Array(
      Schema.Struct({
        tag_name: Schema.String,
        draft: Schema.Boolean,
        prerelease: Schema.Boolean,
      }),
    ),
  ),
);
const decodeRepository = Schema.decodeEffect(Repository);
const decodeRelease = Schema.decodeEffect(Release);
const decodeReleaseList = Schema.decodeEffect(ReleaseList);
const sourceMarker = (manifest: Manifest) => `<!-- r3-source: ${manifest.sourceCommit} -->`;

const gh = (env: NodeJS.ProcessEnv, ...args: ReadonlyArray<string>) =>
  command("gh", args, { env, isolated: true });

export const checkReleaseRepository = Effect.fn("r3Release.checkRepository")(function* (
  env: NodeJS.ProcessEnv,
) {
  const raw = yield* gh(
    env,
    "repo",
    "view",
    repository,
    "--json",
    "visibility,defaultBranchRef",
  ).pipe(
    Effect.mapError(() =>
      failure(
        "open R3 releases repository",
        `could not access ${repository}; create it as a public repository with an initial commit and check GitHub CLI authentication`,
      ),
    ),
  );
  const info = yield* decodeRepository(raw).pipe(
    Effect.mapError(() =>
      failure(
        "verify R3 releases repository",
        `${repository} must be public and have a default branch`,
      ),
    ),
  );
  return info.defaultBranchRef.name;
});

const findRelease = Effect.fn("r3Release.findGitHubRelease")(function* (
  tag: string,
  env: NodeJS.ProcessEnv,
) {
  const result = yield* run(
    "gh",
    ["release", "view", tag, ...repoArgs, "--json", "tagName,isDraft,isPrerelease,url,body,assets"],
    { env, isolated: true },
  );
  if (result.code === 0) return yield* decodeRelease(result.stdout);
  if (result.stderr.trim() === "release not found") return undefined;
  return yield* failure("read R3 GitHub release", result.stderr.trim() || `exit ${result.code}`);
});

export function missingDraftAssets(
  release: typeof Release.Type,
  manifest: Manifest,
  plan: R3ReleasePlan,
) {
  if (
    release.tagName !== manifest.tag ||
    release.isPrerelease !== plan.prerelease ||
    !release.body.includes(sourceMarker(manifest))
  ) {
    throw failure("verify R3 release provenance", `${plan.tag} has different release metadata`);
  }
  for (const remote of release.assets) {
    const local = manifest.assets.find(({ name }) => remote.name === name);
    if (
      !local ||
      remote.state !== "uploaded" ||
      local.size !== remote.size ||
      local.digest !== remote.digest
    ) {
      throw failure(
        "verify R3 release asset",
        `${remote.name} differs from the locally verified asset`,
      );
    }
  }
  return manifest.assets.filter(({ name }) => !release.assets.some((asset) => asset.name === name));
}

const getMissingAssets = (release: typeof Release.Type, manifest: Manifest, plan: R3ReleasePlan) =>
  Effect.try({
    try: () => missingDraftAssets(release, manifest, plan),
    catch: (cause) => failure("verify GitHub release", cause),
  });

const ensureNewerRelease = Effect.fn("r3Release.ensureNewerRelease")(function* (
  plan: R3ReleasePlan,
  env: NodeJS.ProcessEnv,
) {
  const raw = yield* gh(
    env,
    "api",
    "--hostname",
    "github.com",
    "--paginate",
    "--slurp",
    `repos/${R3_RELEASE_REPOSITORY}/releases?per_page=100`,
  );
  const pages = yield* decodeReleaseList(raw);
  const newer = pages.flat().find((release) => {
    const existing = planR3Release(release.tag_name);
    return (
      !release.draft &&
      release.prerelease === plan.prerelease &&
      existing?.channel === plan.channel &&
      compareSemverVersions(existing.version, plan.version) >= 0
    );
  });
  if (newer)
    return yield* failure(
      "verify release order",
      `${newer.tag_name} is already published on ${plan.channel}`,
    );
});

export const draftRelease = Effect.fn("r3Release.draft")(function* (input: {
  readonly plan: R3ReleasePlan;
  readonly manifest: Manifest;
  readonly output: string;
  readonly target: string;
  readonly notes: string | undefined;
  readonly env: NodeJS.ProcessEnv;
}) {
  const { plan, manifest, output, target, notes, env } = input;
  const path = yield* Path.Path;
  let release = yield* findRelease(plan.tag, env);
  if (release && !release.isDraft)
    return yield* failure("draft R3 release", `${plan.tag} is already published`);
  if (!release) {
    yield* ensureNewerRelease(plan, env);
    const body = [
      sourceMarker(manifest),
      `Source: https://github.com/rohit3a/t3code/commit/${manifest.sourceCommit}`,
      `Upstream: https://github.com/pingdotgg/t3code/releases/tag/${plan.upstreamTag}`,
      notes?.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
    yield* gh(
      env,
      "release",
      "create",
      plan.tag,
      ...repoArgs,
      "--draft",
      "--latest=false",
      "--target",
      target,
      "--title",
      `R3 Code ${plan.version}`,
      "--notes",
      body,
      ...(plan.prerelease ? ["--prerelease"] : []),
    );
    release = yield* findRelease(plan.tag, env);
    if (!release?.isDraft) return yield* failure("read created R3 draft", plan.tag);
  }
  const missing = yield* getMissingAssets(release, manifest, plan);
  if (missing.length) {
    yield* gh(
      env,
      "release",
      "upload",
      plan.tag,
      ...repoArgs,
      ...missing.map(({ name }) => path.join(output, name)),
    );
  }
  const uploaded = yield* findRelease(plan.tag, env);
  if (!uploaded?.isDraft || (yield* getMissingAssets(uploaded, manifest, plan)).length > 0) {
    return yield* failure("verify uploaded R3 draft", plan.tag);
  }
  return uploaded.url;
});

export const publishRelease = Effect.fn("r3Release.publish")(function* (
  plan: R3ReleasePlan,
  manifest: Manifest,
  env: NodeJS.ProcessEnv,
) {
  const release = yield* findRelease(plan.tag, env);
  if (!release || (yield* getMissingAssets(release, manifest, plan)).length > 0) {
    return yield* failure(
      "publish verified R3 draft",
      `draft ${plan.tag} is missing verified assets`,
    );
  }
  if (!release.isDraft) return release.url;
  yield* ensureNewerRelease(plan, env);
  yield* gh(
    env,
    "release",
    "edit",
    plan.tag,
    ...repoArgs,
    "--draft=false",
    `--latest=${!plan.prerelease}`,
  );
  const published = yield* findRelease(plan.tag, env);
  if (
    !published ||
    published.isDraft ||
    (yield* getMissingAssets(published, manifest, plan)).length > 0
  ) {
    return yield* failure("verify published R3 release", plan.tag);
  }
  return published.url;
});
