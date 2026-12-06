import { T3Voice } from "app-t3voice";
import { Atom } from "effect/reactivity";
import { Appearance } from "nitro-ui-renderer";

import { applyLanguage } from "../i18n/messages.ts";
import { t3Platform } from "../platform/native.ts";
import { applyLoadedConnectionTraces, setConnectionTracesEnabled } from "./connectionTraces.ts";
import {
  decodePreferences,
  DEFAULT_PREFERENCES,
  encodePreferences,
  type Preferences,
} from "./preferences.logic.ts";
import { appAtomRegistry } from "./registry.ts";

/**
 * The RN app keeps these in its own SQLite store, not in client-runtime, so the trial keeps them as
 * a file beside its environment caches. Clearing client storage leaves it alone.
 */
const PREFERENCES_FILE = "preferences.json";

export const preferencesAtom = Atom.make<Preferences>(DEFAULT_PREFERENCES).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:preferences"),
);

export const preferencesLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:preferences-loaded"),
);

/** The device's languages in preference order, for the "system" language setting. */
function systemLocales(): ReadonlyArray<string> {
  const locales: string[] = [];
  try {
    locales.push(...new T3Voice().preferredLocales());
  } catch {}
  // Android's T3Voice lists none; Hermes reports the device locale.
  try {
    locales.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {}
  return locales;
}

let loaded: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();
let hasLoaded = false;
let pendingBeforeLoad: Partial<Preferences> = {};

function flushPreferences(next: Preferences): Promise<void> {
  writes = writes
    .catch(() => undefined)
    .then(() => t3Platform().writeCacheFile(PREFERENCES_FILE, encodePreferences(next)));
  return writes;
}

/** Reads the saved preferences and applies the theme. Call once at app start. */
export function loadPreferences(): Promise<void> {
  loaded ??= t3Platform()
    .readCacheFile(PREFERENCES_FILE)
    .catch(() => undefined)
    .then((raw) => {
      const fromDisk = raw === undefined ? DEFAULT_PREFERENCES : decodePreferences(raw);
      const pending = pendingBeforeLoad;
      const hasPending = Object.keys(pending).length > 0;
      pendingBeforeLoad = {};
      hasLoaded = true;
      const merged = hasPending ? { ...fromDisk, ...pending } : fromDisk;
      if (merged !== DEFAULT_PREFERENCES || hasPending) {
        appAtomRegistry.set(preferencesAtom, merged);
      }
      Appearance.setColorScheme(merged.theme);
      applyLoadedConnectionTraces(merged.connectionTracesEnabled);
      void applyLanguage(merged.language, systemLocales());
      appAtomRegistry.set(preferencesLoadedAtom, true);
      if (hasPending) {
        return flushPreferences(merged);
      }
    });
  return loaded;
}

export function readPreferences(): Preferences {
  return appAtomRegistry.get(preferencesAtom);
}

/** Applies `patch` now and writes the file after any earlier save. */
export function savePreferences(patch: Partial<Preferences>): Promise<void> {
  const next = { ...readPreferences(), ...patch };
  appAtomRegistry.set(preferencesAtom, next);
  if (patch.theme !== undefined) Appearance.setColorScheme(patch.theme);
  if (patch.language !== undefined) void applyLanguage(patch.language, systemLocales());
  if (patch.connectionTracesEnabled !== undefined) {
    setConnectionTracesEnabled(patch.connectionTracesEnabled);
  }
  if (!hasLoaded) {
    pendingBeforeLoad = { ...pendingBeforeLoad, ...patch };
    return loadPreferences();
  }
  return flushPreferences(next);
}

/** Resets in-memory load state for unit tests. */
export function resetPreferencesForTesting(): void {
  loaded = undefined;
  writes = Promise.resolve();
  hasLoaded = false;
  pendingBeforeLoad = {};
  appAtomRegistry.set(preferencesAtom, DEFAULT_PREFERENCES);
  appAtomRegistry.set(preferencesLoadedAtom, false);
}
