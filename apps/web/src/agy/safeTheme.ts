import { msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";

const SAFE_THEME_PARAM = "safeTheme";

function readSafeThemeFlag(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get(SAFE_THEME_PARAM) === "1";
  } catch {
    return false;
  }
}

// Read once at module load because client-side routers can strip unknown query params on navigation.
export const SAFE_THEME: boolean = readSafeThemeFlag();

export function reloadInSafeTheme(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.set(SAFE_THEME_PARAM, "1");
  window.location.assign(url.toString());
}

function exitSafeTheme(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete(SAFE_THEME_PARAM);
  window.location.assign(url.toString());
}

let safeThemeToastStarted = false;

export function startSafeThemeToast(): void {
  if (!SAFE_THEME || safeThemeToastStarted) return;
  safeThemeToastStarted = true;
  toastManager.add({
    type: "info",
    title: m(msg("Safe theme is on")),
    description: m(
      msg("Showing the default look for this session. Your saved theme is untouched."),
    ),
    timeout: 0,
    actionProps: {
      children: m(msg("Exit safe theme")),
      onClick: exitSafeTheme,
    },
  });
}
