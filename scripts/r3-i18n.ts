#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import config from "../apps/web/gt.config.json" with { type: "json" };
import { vitePlusCommand } from "./check-changed-command.ts";

const OVERLAY_DIR = "src/r3/i18n";
// Only keys exclusive to these sources go into the overlay automatically.
const FORK_SOURCES = [
  "src/r3/**",
  "src/components/r3/**",
  "src/components/bots/**",
  "src/components/sidebar/SidebarBot*.tsx",
  "src/components/chat/composerMentionProviders.ts",
  "src/routes/_chat.bots.*.tsx",
  "src/state/bots.ts",
  "../../packages/client-runtime/src/state/bots.ts",
];

class CatalogError extends Schema.TaggedError<CatalogError, { readonly brand: unique symbol }>()(
  "CatalogError",
  {
    message: Schema.String,
  },
) {}

const CatalogJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown), {
  space: 2,
});
type Catalog = typeof CatalogJson.Type;
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const readCatalog = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeCatalog));
});

const scan = Effect.fn("r3I18n.scan")(function* (app: string, src: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const executable = yield* HostProcess.ExecutablePath;
  const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "r3-i18n-" });
  const configPath = path.join(tmp, "gt.config.json");
  yield* fs.writeFileString(
    configPath,
    yield* encodeConfig({
      ...config,
      src,
      locales: [],
      files: { gt: { output: path.join(tmp, "[locale].json") } },
    }),
  );
  const child = yield* spawner.spawn(
    ChildProcess.make(
      executable,
      ["node_modules/gt/bin/main.js", "generate", "--config", configPath],
      {
        cwd: app,
        stderr: "pipe",
      },
    ),
  );
  const [output, errors, code] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (code !== 0) {
    return yield* new CatalogError({ message: `gt generate failed:\n${output}${errors}` });
  }
  return yield* readCatalog(path.join(tmp, `${config.defaultLocale}.json`));
}, Effect.scoped);

export function reconcile(
  source: Catalog,
  current: Catalog,
  other: Catalog,
  english: boolean,
): Catalog {
  // Retain the catalog's order when GT changes the order of files in its scan.
  const keys = new Set([...Object.keys(current), ...Object.keys(source)]);
  return Object.fromEntries(
    [...keys]
      .filter((key) => Object.hasOwn(source, key))
      .map((key) => [key, english ? source[key] : (current[key] ?? other[key] ?? source[key])]),
  );
}

/**
 * Preserve upstream catalog keys that R3 replaces in UI components with R3
 * overlay strings so upstream translation files stay untouched and merge cleanly.
 */
export function mergePreservedUpstreamCatalog(
  upstreamSource: Catalog,
  existingUpstream: Catalog,
  overlaySource: Catalog,
): Catalog {
  const keys = new Set([...Object.keys(existingUpstream), ...Object.keys(upstreamSource)]);
  return Object.fromEntries(
    [...keys]
      .filter((key) => !Object.hasOwn(overlaySource, key))
      .map((key) => [
        key,
        Object.hasOwn(upstreamSource, key) ? upstreamSource[key] : existingUpstream[key],
      ]),
  );
}

const formatWrittenCatalogs = Effect.fn("r3I18n.formatWrittenCatalogs")(function* (
  repoRoot: string,
  files: ReadonlyArray<string>,
) {
  if (files.length === 0) return;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const [command, args] = vitePlusCommand(["fmt", ...files], platform);
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      cwd: repoRoot,
      stderr: "pipe",
    }),
  );
  const [output, errors, code] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (code !== 0) {
    return yield* new CatalogError({ message: `vp fmt failed:\n${output}${errors}` });
  }
}, Effect.scoped);

const updateCatalogs = Effect.fn("r3I18n.updateCatalogs")(function* (check: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const app = path.resolve(repoRoot, "apps/web");
  const upstreamDir = path.dirname(config.files.gt.output);
  const [all, upstream, existingUpstream, existingOverlay] = yield* Effect.all(
    [
      scan(app, config.src),
      scan(app, [...config.src, ...FORK_SOURCES.map((glob) => `!${glob}`)]),
      readCatalog(path.join(app, upstreamDir, `${config.defaultLocale}.json`)),
      readCatalog(path.join(app, OVERLAY_DIR, `${config.defaultLocale}.json`)),
    ],
    { concurrency: "unbounded" },
  );

  const upstreamSource: Record<string, unknown> = {};
  const overlaySource: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(all)) {
    // Existing overlay entries also identify R3 copy embedded in shared UI.
    const overlay =
      !Object.hasOwn(upstream, key) ||
      (Object.hasOwn(existingOverlay, key) && !Object.hasOwn(existingUpstream, key));
    (overlay ? overlaySource : upstreamSource)[key] = value;
  }

  const expectedUpstreamSource = mergePreservedUpstreamCatalog(
    upstreamSource,
    existingUpstream,
    overlaySource,
  );

  const problems: string[] = [];
  const writtenFiles: string[] = [];
  for (const locale of [config.defaultLocale, ...config.locales]) {
    const baseFile = path.join(app, upstreamDir, `${locale}.json`);
    const overlayFile = path.join(app, OVERLAY_DIR, `${locale}.json`);
    const [base, overlayExists] = yield* Effect.all([
      readCatalog(baseFile),
      fs.exists(overlayFile),
    ]);
    const overlay = overlayExists ? yield* readCatalog(overlayFile) : {};
    const english = locale === config.defaultLocale;
    for (const [file, current, expected, exists] of [
      [baseFile, base, reconcile(expectedUpstreamSource, base, overlay, english), true],
      [overlayFile, overlay, reconcile(overlaySource, overlay, base, english), overlayExists],
    ] as const) {
      if (exists && Equal.equals(current, expected)) continue;
      if (check) {
        const changed = Object.keys(expected).filter(
          (key) => !Equal.equals(current[key], expected[key]),
        );
        const stale = Object.keys(current).filter((key) => !Object.hasOwn(expected, key));
        problems.push(
          `${path.relative(app, file)}: ${changed.length} missing or changed keys, ${stale.length} stale keys`,
        );
      } else {
        yield* fs.writeFileString(file, `${yield* encodeCatalog(expected)}\n`);
        writtenFiles.push(file);
      }
    }
  }
  if (problems.length > 0) {
    return yield* new CatalogError({
      message: `${problems.join("\n")}\nRun \`vp run i18n:generate\` in apps/web.`,
    });
  }
  if (!check && writtenFiles.length > 0) {
    yield* formatWrittenCatalogs(repoRoot, writtenFiles);
  }
  yield* Console.log(
    check ? "Web i18n catalogs match the source." : "Generated web i18n catalogs.",
  );
});

const command = Command.make(
  "r3-i18n",
  { check: Flag.Boolean("check").pipe(Flag.withDefault(false)) },
  ({ check }) => updateCatalogs(check),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
