import { R3MoveInRecord, type DesktopUpdateState } from "@t3tools/contracts";
import {
  R3_HOME_NAME,
  R3_NEWER_DATA_MESSAGE,
  R3_NEWER_SOURCE_MESSAGE,
} from "@t3tools/shared/r3StateHome";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { findInstalledT3, launchInstalledT3 } from "./installedT3.ts";
import {
  buildR3ScreenHtml,
  r3ScreenAction,
  r3ScreenTitle,
  type R3Screen,
  type R3ScreenAction,
} from "./moveInScreensHtml.ts";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger("r3-move-in-screens");

const decodeRecord = Schema.decodeEffect(Schema.fromJsonString(R3MoveInRecord));

const failureSays = (failure: BackendStartupFailure, text: string) =>
  failure.output.includes(text) || failure.reason.includes(text);

export const isNewerDataRefusal = (failure: BackendStartupFailure) =>
  failureSays(failure, R3_NEWER_DATA_MESSAGE);

/** Whose newer data the backend refused: R3's own old folder, or T3 Code's shared data. */
export const newerDataWrittenBy = (failure: BackendStartupFailure): "t3" | "r3" =>
  failureSays(failure, R3_NEWER_SOURCE_MESSAGE) ? "r3" : "t3";

/** The command that stops T3 Code's own background service, which `t3 service install` sets up. */
export function t3ServiceStopCommand(platform: NodeJS.Platform): string {
  switch (platform) {
    case "linux":
      return "systemctl --user stop t3code.service";
    case "darwin":
      return "launchctl bootout gui/$(id -u)/com.t3tools.t3code.service"; // r3-compat: allow (T3 Code's own service)
    default:
      return "t3 service uninstall";
  }
}

/** R3's old data is still waiting to move into this home, so the backend imports it before it serves. */
const isMoveInPending = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const { path } = environment;
  if (environment.appFlavor !== "r3") return false;
  if (environment.stateDir !== path.join(environment.homeDirectory, ".t3", "userdata")) {
    return false;
  }
  const source = path.join(environment.homeDirectory, R3_HOME_NAME, "userdata", "statev2.sqlite");
  if (!(yield* fs.exists(source).pipe(Effect.orElseSucceed(() => false)))) return false;
  const record = yield* fs
    .readFileString(path.join(environment.stateDir, "r3-move-in.json"))
    .pipe(Effect.flatMap(decodeRecord), Effect.option);
  return Option.match(record, { onNone: () => true, onSome: ({ status }) => status !== "done" });
});

interface OpenScreen {
  readonly window: Electron.BrowserWindow;
  readonly render: (screen: R3Screen) => void;
}

const openScreen = Effect.fn("r3.moveInScreens.open")(function* (
  screen: R3Screen,
  onAction: (action: R3ScreenAction) => void,
  options: { readonly closable?: boolean } = {},
) {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const shouldUseDarkColors = yield* (yield* ElectronTheme.ElectronTheme).shouldUseDarkColors;
  const window = yield* electronWindow.create(
    {
      width: 560,
      height: screen._tag === "Importing" ? 300 : 380,
      minWidth: 420,
      minHeight: 260,
      show: false,
      center: true,
      closable: options.closable ?? true,
      title: r3ScreenTitle(screen),
      autoHideMenuBar: true,
      backgroundColor: shouldUseDarkColors ? "#000000" : "#ffffff",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        javascript: false,
      },
    },
    { auxiliary: true },
  );
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    const action = r3ScreenAction(url);
    if (action !== undefined) onAction(action);
  });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });
  let rendered = "";
  const render = (next: R3Screen) => {
    if (window.isDestroyed()) return;
    const html = buildR3ScreenHtml(next);
    if (html === rendered) return;
    rendered = html;
    window.setTitle(r3ScreenTitle(next));
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  };
  render(screen);
  return { window, render } satisfies OpenScreen;
});

const closeScreen = (screen: OpenScreen) =>
  Effect.sync(() => {
    if (screen.window.isDestroyed()) return;
    screen.window.setClosable(true);
    screen.window.close();
  });

/**
 * Shows the import's progress while the backend moves R3's old data in. The window closes once
 * the backend is ready, or fails and the recovery window takes over.
 */
export const showImportProgressIfPending: Effect.Effect<
  void,
  never,
  | DesktopEnvironment.DesktopEnvironment
  | DesktopState.DesktopState
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow
  | FileSystem.FileSystem
  | Scope.Scope
> = Effect.gen(function* () {
  if (!(yield* isMoveInPending)) return;
  const { databaseMigrationProgress, primaryBackendStartup } = yield* DesktopState.DesktopState;
  const screen = yield* openScreen({ _tag: "Importing", progress: null }, () => {}, {
    closable: false,
  });
  yield* logInfo("r3 move-in progress shown");
  const poll = yield* Ref.get(databaseMigrationProgress).pipe(
    Effect.tap((progress) => Effect.sync(() => screen.render({ _tag: "Importing", progress }))),
    Effect.repeat(Schedule.spaced("1 second")),
    Effect.forkScoped,
  );
  yield* SubscriptionRef.changes(primaryBackendStartup).pipe(
    Stream.filter((startup) => startup._tag !== "Starting"),
    Stream.take(1),
    Stream.runDrain,
    Effect.andThen(Fiber.interrupt(poll)),
    Effect.andThen(closeScreen(screen)),
    Effect.forkScoped,
  );
}).pipe(Effect.catch((error) => logWarning("could not show the R3 move-in progress", { error })));

/**
 * Waits for T3 Code to let go of the shared home, or for the user to quit. True once it is free.
 * R3 and T3 now share `~/.t3`, so this replaces upstream's dead-end error box for R3.
 */
export const awaitT3Quit = Effect.fn("r3.moveInScreens.awaitT3Quit")(function* (
  owner: Option.Option<DesktopHomeOwner.HomeOwner>,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const runFork = Effect.runForkWith(
    yield* Effect.context<DesktopEnvironment.DesktopEnvironment | Path.Path>(),
  );
  const done = yield* Deferred.make<boolean>();
  const serviceCommand = Option.exists(owner, (value) => value.serviceManaged === true)
    ? t3ServiceStopCommand(environment.platform)
    : null;
  const freed = DesktopHomeOwner.isHomeOwnershipLocked().pipe(
    Effect.tap((locked) => (locked ? Effect.void : Deferred.succeed(done, true))),
  );
  let screen: OpenScreen | undefined;
  const onAction = (action: R3ScreenAction) => {
    if (action === "quit") runFork(Deferred.succeed(done, false));
    if (action !== "retry") return;
    runFork(
      freed.pipe(
        Effect.tap((locked) =>
          Effect.sync(() => {
            if (locked) screen?.render({ _tag: "T3Open", serviceCommand, stillOpen: true });
          }),
        ),
      ),
    );
  };
  screen = yield* openScreen({ _tag: "T3Open", serviceCommand, stillOpen: false }, onAction);
  screen.window.once("closed", () => runFork(Deferred.succeed(done, false)));
  yield* logInfo("r3 waiting for T3 Code to quit", { owner: Option.getOrNull(owner) });
  yield* freed.pipe(Effect.repeat(Schedule.spaced("2 seconds")), Effect.forkScoped);
  const result = yield* Deferred.await(done);
  yield* closeScreen(screen);
  return result;
}, Effect.scoped);

/**
 * The screen for data a newer T3 Code wrote: update R3 now, or open T3 Code meanwhile. Never a
 * read-only or "open anyway" mode, since this build can't know what the newer schema means.
 */
export const makeNewerDataScreen = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const electronApp = yield* ElectronApp.ElectronApp;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const installed = findInstalledT3({
    platform: environment.platform,
    home: environment.homeDirectory,
    env: process.env,
  });
  const { latest, changes } = yield* updates.subscribe;
  const updateRef = yield* Ref.make<DesktopUpdateState>(latest);
  const requestedRef = yield* Ref.make(false);
  const writtenByRef = yield* Ref.make<"t3" | "r3">("t3");
  const screenRef = yield* Ref.make(Option.none<OpenScreen>());

  const render = Effect.gen(function* () {
    const screen = yield* Ref.get(screenRef);
    if (Option.isNone(screen)) return;
    screen.value.render({
      _tag: "NewerData",
      update: yield* Ref.get(updateRef),
      updateRequested: yield* Ref.get(requestedRef),
      writtenBy: yield* Ref.get(writtenByRef),
      canOpenT3: installed !== null,
    });
  });

  const update = Effect.gen(function* () {
    yield* Ref.set(requestedRef, true);
    yield* render;
    let { state } = yield* updates.check("r3-newer-data");
    if (state.status === "available" || state.status === "downloading") {
      state = (yield* updates.download).state;
    }
    if (state.downloadedVersion !== null) yield* updates.installPrepared(state.downloadedVersion);
  });

  const runAction = Effect.fn("r3.moveInScreens.newerDataAction")(function* (
    action: R3ScreenAction,
  ) {
    yield* logInfo("r3 newer data action", { action });
    switch (action) {
      case "update":
        return yield* update;
      case "open-t3":
        if ((yield* Ref.get(writtenByRef)) !== "t3") return;
        if (installed !== null && launchInstalledT3(installed, process.env)) {
          yield* electronApp.quit;
        }
        return;
      case "quit":
        return yield* electronApp.quit;
      case "retry":
        return;
    }
  });

  yield* changes.pipe(
    Stream.runForEach((state) => Ref.set(updateRef, state).pipe(Effect.andThen(render))),
    Effect.forkScoped,
  );

  const show = Effect.fn("r3.moveInScreens.showNewerData")(
    function* (writtenBy: "t3" | "r3") {
      yield* Ref.set(writtenByRef, writtenBy);
      const existing = yield* Ref.get(screenRef);
      if (Option.isSome(existing) && !existing.value.window.isDestroyed()) {
        yield* render;
        yield* (yield* ElectronWindow.ElectronWindow).reveal(existing.value.window);
        return;
      }
      const screen = yield* openScreen(
        {
          _tag: "NewerData",
          update: yield* Ref.get(updateRef),
          updateRequested: yield* Ref.get(requestedRef),
          writtenBy,
          canOpenT3: installed !== null,
        },
        (action) => runFork(runAction(action)),
      );
      screen.window.once("closed", () => runFork(Ref.set(screenRef, Option.none())));
      yield* Ref.set(screenRef, Option.some(screen));
      yield* logWarning("r3 refused newer data", { writtenBy, t3Installed: installed !== null });
    },
    Effect.catch((error) => logWarning("could not show the R3 newer data screen", { error })),
  );

  return { show };
});
