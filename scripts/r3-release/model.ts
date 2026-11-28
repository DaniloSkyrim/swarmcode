export function planR3Release(tag: string) {
  const match =
    /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:(-nightly\.[1-9]\d{7}\.(?:0|[1-9]\d*))\.r3|-r3)\.([1-9]\d*)$/.exec(
      tag,
    );
  if (
    !match?.[5] ||
    tag.length > 128 ||
    match.slice(1, 4).some((part) => !Number.isSafeInteger(Number(part)))
  ) {
    return undefined;
  }

  const [, major, minor, patch, nightly] = match;
  const revision = match[5];
  const version = tag.slice(1);
  const channel = nightly ? "nightly" : "latest";
  const stem = `R3-Code-${version}-arm64`;
  return {
    tag,
    version,
    upstreamTag: `v${major}.${minor}.${patch}${nightly ?? ""}`,
    revision,
    channel,
    prerelease: channel === "nightly",
    dmg: `${stem}.dmg`,
    zip: `${stem}.zip`,
    blockmap: `${stem}.zip.blockmap`,
    metadata: `${channel}-mac.yml`,
  } as const;
}

export type R3ReleasePlan = NonNullable<ReturnType<typeof planR3Release>>;

export const releaseAssetNames = (plan: R3ReleasePlan) => [
  plan.dmg,
  plan.zip,
  plan.blockmap,
  plan.metadata,
];
