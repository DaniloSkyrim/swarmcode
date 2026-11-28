import { fromYaml } from "../schemaYaml.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const R3_RELEASE_OWNER = "rohit3a";
const R3_RELEASE_REPO = "r3-code-releases";
export const R3_RELEASE_REPOSITORY = `${R3_RELEASE_OWNER}/${R3_RELEASE_REPO}`;
export const R3_RELEASE_TEAM = "BHAM5T9649";

export function r3ReleaseFeed(channel: "latest" | "nightly") {
  return {
    provider: "github",
    owner: R3_RELEASE_OWNER,
    repo: R3_RELEASE_REPO,
    channel,
    releaseType: channel === "nightly" ? "prerelease" : "release",
  } as const;
}

function isR3ReleaseFeed(config: Readonly<Record<string, unknown>>): boolean {
  return (
    config.provider === "github" &&
    config.owner === R3_RELEASE_OWNER &&
    config.repo === R3_RELEASE_REPO &&
    config.host === undefined &&
    config.protocol === undefined &&
    config.private === undefined &&
    config.token === undefined
  );
}

const decodeUpdateFeed = Schema.decodeEffect(
  fromYaml(Schema.Record(Schema.String, Schema.Unknown)),
);
export const readR3ReleaseFeed = (raw: string) =>
  decodeUpdateFeed(raw).pipe(
    Effect.map(isR3ReleaseFeed),
    Effect.orElseSucceed(() => false),
  );
