import * as Electron from "electron";

type Concealable = Pick<
  Electron.BrowserWindow,
  "show" | "showInactive" | "focus" | "maximize" | "setOpacity" | "setIgnoreMouseEvents"
> & { readonly setFocusable?: (focusable: boolean) => void };

/**
 * Keeps a window of the updater's smoke launch off screen. The renderer still loads, so the
 * launch exercises the same startup, but the window never shows or takes focus.
 */
export function concealWindow(window: Concealable) {
  const noop = () => {};
  window.show = noop;
  window.showInactive = noop;
  window.focus = noop;
  window.maximize = noop;
  // A window created already visible is shown before it can be patched.
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.setFocusable?.(false);
}

/** The updater checks the backend headlessly, so its smoke launch has no Dock icon or windows. */
export function concealSmokeLaunch(
  app: Pick<Electron.App, "on" | "whenReady" | "dock" | "focus"> & {
    readonly setActivationPolicy?: (policy: "regular" | "accessory" | "prohibited") => void;
  } = Electron.app,
) {
  // Revealing a window calls `app.focus({ steal: true })` on macOS, which would take focus.
  app.focus = () => {};
  app.on("browser-window-created", (_event, window) => concealWindow(window));
  app.dock?.hide();
  void app.whenReady().then(() => {
    app.setActivationPolicy?.("accessory");
    app.dock?.hide();
  });
}
