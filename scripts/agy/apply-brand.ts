#!/usr/bin/env node
// Release only: rebrands the checkout as Swarmcode, as TRADEMARK.md requires of a published
// fork. Never commit its output. See docs/agy-fork.md#branding.
// Usage: node scripts/agy/apply-brand.ts [--check]  (--check only verifies the targets)
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const NAME = "Swarmcode";
const APP_ID = "io.github.daniloskyrim.swarmcode";
const NSIS_SHORTCUT_DESCRIPTION_MAX_LENGTH = 259;
const NSIS_SHORTCUT_DESCRIPTION = `${NAME} is an unofficial fork of T3 Code, not affiliated with T3 Tools, Inc. An open-source desktop app for coding agents that works with your existing agent subscriptions.`;
const rebrand = (text: string) => text.replaceAll("T3 Code", NAME);
const rebrandAll = (text: string) => text.replaceAll("T3 Code", NAME).replaceAll("R3 Code", NAME);

// UI copy that names the app. These files hold identifiers instead (legacy profile names,
// the CLI shim marker), so they keep the upstream name.
const COPY_ROOTS = [
  "apps/web/src",
  "apps/desktop/src",
  "apps/mobile/src",
  "packages/client-runtime/src",
];
const COPY_KEEP = new Set([
  "apps/desktop/src/app/DesktopUserData.ts",
  "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
  "apps/desktop/src/app/DesktopCliShim.ts",
]);
// Catalog keys hash the English text, so renamed copy gets new keys; the old translations
// are carried over to them after each app's own generator runs.
const CATALOGS = [
  // R3 Code keeps its strings' translations in an overlay merged over the catalogs at runtime.
  {
    app: "apps/web",
    generator: ["node_modules/gt/bin/main.js", "generate"],
    overlay: "src/r3/i18n",
  },
  { app: "apps/desktop", generator: ["node_modules/gt/bin/main.js", "generate"] },
  { app: "apps/mobile", generator: ["node_modules/gt/bin/main.js", "generate"] },
];
const Catalog = Schema.Record(Schema.String, Schema.Unknown);
const decodeCatalog = Schema.decodeUnknownEffect(Schema.fromJsonString(Catalog));
const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(Catalog, { space: 2 }));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const WORDMARK_FILE = "apps/web/src/components/T3Wordmark.tsx";
const BEE_MARK = `import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 16 16" fill="currentColor" shapeRendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
      <path opacity="0.45" d="M9 3h3v1h-3zM8 4h4v1h-4zM8 5h7v1h-7zM8 6h7v1h-7zM8 7h7v1h-7zM13 8h2v1h-2z" />
      <path d="M2 4h1v1h-1zM6 4h1v1h-1zM2 5h1v1h-1zM6 5h1v1h-1zM3 6h1v1h-1zM5 6h1v1h-1zM3 7h3v1h-3zM2 8h6v1h-6zM9 8h2v1h-2zM12 8h1v1h-1zM1 9h7v1h-7zM9 9h2v1h-2zM12 9h2v1h-2zM1 10h1v1h-1zM3 10h5v1h-5zM9 10h2v1h-2zM12 10h2v1h-2zM1 11h7v1h-7zM9 11h2v1h-2zM12 11h4v1h-4zM2 12h6v1h-6zM9 12h2v1h-2zM12 12h2v1h-2zM3 13h5v1h-5zM9 13h2v1h-2zM12 13h1v1h-1z" />
    </svg>
  );
}
`;

const MOBILE_WORDMARK_FILE = "apps/mobile/src/components/T3Wordmark.tsx";
const MOBILE_BEE_MARK = `import type { ColorValue } from "react";
import { SwarmcodeBeeIcon } from "../features/threads/SwarmcodeBeeIcon";

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return <SwarmcodeBeeIcon size={Math.round(props.height * 1.25)} />;
}
`;

// Boot splash in apps/web/index.html: the bee in a honeycomb hex over a violet night glow.
// Static except a one-shot entrance; no looping animation (AGENTS.md).
const SPLASH_BEE = ["swarmcode-bee.svg", "apps/web/public/swarmcode-bee.svg"] as const;
const SPLASH_MARKUP = `<div id="sc-splash-mark">
            <svg class="sc-hex" viewBox="0 0 24 24" aria-hidden="true">
              <defs>
                <linearGradient id="sc-hex-fill" x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stop-color="#3c2473" /><stop offset="0.55" stop-color="#24164a" /><stop offset="1" stop-color="#140d2b" />
                </linearGradient>
                <linearGradient id="sc-hex-stroke" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stop-color="#ffee8c" stop-opacity="0.9" /><stop offset="0.5" stop-color="#ffce2e" stop-opacity="0.6" /><stop offset="1" stop-color="#a78bfa" stop-opacity="0.7" />
                </linearGradient>
                <radialGradient id="sc-hex-glow" cx="12" cy="12" r="9" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stop-color="#ffce2e" stop-opacity="0.3" /><stop offset="1" stop-color="#ffce2e" stop-opacity="0" />
                </radialGradient>
              </defs>
              <path d="M10.8 1.5a2.4 2.4 0 0 1 2.4 0l7.3 4.2a2.4 2.4 0 0 1 1.2 2.08v8.44a2.4 2.4 0 0 1-1.2 2.08l-7.3 4.2a2.4 2.4 0 0 1-2.4 0l-7.3-4.2a2.4 2.4 0 0 1-1.2-2.08V7.78A2.4 2.4 0 0 1 3.5 5.7z" fill="url(#sc-hex-fill)" stroke="url(#sc-hex-stroke)" stroke-width="0.6" />
              <circle cx="12" cy="12" r="8.5" fill="url(#sc-hex-glow)" />
            </svg>
            <img id="boot-shell-logo" src="/swarmcode-bee.svg" alt="${NAME}" />
            <i class="sc-star" style="top: 2px; right: -14px"></i>
            <i class="sc-star" style="bottom: 10px; left: -18px; transform: scale(0.7)"></i>
            <i class="sc-star" style="top: 30px; left: -30px; transform: scale(0.5); opacity: 0.6"></i>
          </div>
          <div id="sc-splash-word" aria-hidden="true"><span class="sc-swarm">Swarm</span><span class="sc-code">code</span></div>`;
const SPLASH_STYLE = `    <style>
      #boot-shell::before,
      #boot-shell::after {
        content: "";
        position: absolute;
        inset: 0;
        pointer-events: none;
      }
      #boot-shell::before {
        background:
          radial-gradient(circle at 50% 44%, rgba(255, 206, 46, 0.14) 0, rgba(255, 206, 46, 0) 18%),
          radial-gradient(ellipse 60% 55% at 50% 46%, rgba(124, 58, 237, 0.34) 0, rgba(76, 29, 149, 0.14) 45%, rgba(20, 13, 43, 0) 100%);
      }
      #boot-shell::after {
        opacity: 0.09;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='100'%3E%3Cpath d='M28 66L0 50V16L28 0l28 16v34L28 66v34' fill='none' stroke='%23ffce2e' stroke-width='1'/%3E%3C/svg%3E");
        background-position: center;
        -webkit-mask-image: radial-gradient(circle at 50% 46%, #000 0, transparent 42vmin);
        mask-image: radial-gradient(circle at 50% 46%, #000 0, transparent 42vmin);
      }
      html:not(.dark) #boot-shell::before {
        background:
          radial-gradient(circle at 50% 44%, rgba(245, 158, 11, 0.12) 0, rgba(245, 158, 11, 0) 18%),
          radial-gradient(ellipse 60% 55% at 50% 46%, rgba(139, 92, 246, 0.16) 0, rgba(139, 92, 246, 0) 100%);
      }
      html:not(.dark) #boot-shell::after {
        opacity: 0.14;
      }
      #boot-shell:has(> #boot-error)::before,
      #boot-shell:has(> #boot-error)::after {
        display: none;
      }
      #boot-shell-card {
        width: auto;
        height: auto;
        flex-direction: column;
        gap: 20px;
        animation: sc-rise 520ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
      }
      #sc-splash-mark {
        position: relative;
        display: grid;
        place-items: center;
        width: 112px;
        height: 112px;
        filter: drop-shadow(0 0 22px rgba(255, 206, 46, 0.22)) drop-shadow(0 10px 24px rgba(20, 13, 43, 0.5));
      }
      .sc-hex {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
      }
      #boot-shell-logo {
        position: relative;
        width: 66px;
        height: 66px;
        transform: rotate(-6deg);
        filter: drop-shadow(0 2px 2px rgba(0, 0, 0, 0.5));
      }
      .sc-star {
        position: absolute;
        width: 12px;
        height: 12px;
        background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 3 3' shape-rendering='crispEdges'%3E%3Cpath d='M1 0h1v1H1zM0 1h1v1H0zM2 1h1v1H2zM1 2h1v1H1z' fill='%23c9a7ff'/%3E%3Cpath d='M1 1h1v1H1z' fill='%23ffee8c'/%3E%3C/svg%3E") center / contain no-repeat;
      }
      #sc-splash-word {
        display: flex;
        align-items: baseline;
        font: 600 26px/1 -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif;
        letter-spacing: -0.02em;
      }
      .sc-swarm {
        background: linear-gradient(180deg, #fff7cc 0%, #f7c532 52%, #d99b08 100%);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        filter: drop-shadow(0 0 10px rgba(247, 197, 50, 0.3));
      }
      .sc-code {
        margin-left: 2px;
        font: 500 21px/1 ui-monospace, "Cascadia Code", "SF Mono", Consolas, monospace;
        color: #d6f0ff;
      }
      html:not(.dark) .sc-swarm {
        background-image: linear-gradient(180deg, #8e5d00 0%, #7b4f00 100%);
        filter: none;
      }
      html:not(.dark) .sc-code {
        color: #5b21b6;
      }
      #boot-shell-progress {
        margin-top: 14px;
      }
      @keyframes sc-rise {
        from {
          opacity: 0;
          transform: translateY(8px) scale(0.97);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        #boot-shell-card {
          animation: none;
        }
      }
    </style>`;

const ICONS: ReadonlyArray<readonly [source: string, targets: ReadonlyArray<string>]> = [
  [
    "swarmcode-1024.png",
    [
      "assets/nightly/nightly-macos-1024.png",
      "assets/nightly/nightly-universal-1024.png",
      "assets/prod/black-macos-1024.png",
      "assets/prod/black-universal-1024.png",
      "apps/mobile/assets/android-icon-foreground.png",
    ],
  ],
  [
    "swarmcode-ios-1024.png",
    ["assets/nightly/nightly-ios-1024.png", "assets/prod/black-ios-1024.png"],
  ],
  [
    "swarmcode-512.png",
    [
      "assets/nightly/nightly-web-icon-512x512.png",
      "assets/prod/t3-black-web-icon-512x512.png",
      "apps/web/public/icon-512x512.png",
    ],
  ],
  [
    "swarmcode-192.png",
    [
      "assets/nightly/nightly-web-icon-192x192.png",
      "assets/prod/t3-black-web-icon-192x192.png",
      "apps/web/public/icon-192x192.png",
    ],
  ],
  [
    "swarmcode-apple-touch-180.png",
    [
      "assets/nightly/nightly-web-apple-touch-180.png",
      "assets/prod/t3-black-web-apple-touch-180.png",
      "apps/web/public/apple-touch-icon.png",
    ],
  ],
  [
    "swarmcode-favicon-32.png",
    [
      "assets/nightly/nightly-web-favicon-32x32.png",
      "assets/prod/t3-black-web-favicon-32x32.png",
      "apps/web/public/favicon-32x32.png",
    ],
  ],
  [
    "swarmcode-favicon-16.png",
    [
      "assets/nightly/nightly-web-favicon-16x16.png",
      "assets/prod/t3-black-web-favicon-16x16.png",
      "apps/web/public/favicon-16x16.png",
    ],
  ],
  [
    "swarmcode-favicon.ico",
    [
      "assets/nightly/nightly-web-favicon.ico",
      "assets/prod/t3-black-web-favicon.ico",
      "apps/web/public/favicon.ico",
    ],
  ],
  [
    "swarmcode-windows.ico",
    ["assets/nightly/nightly-windows.ico", "assets/prod/t3-black-windows.ico"],
  ],
];

const edits = (
  repository: string,
): ReadonlyArray<{
  readonly file: string;
  readonly replace: ReadonlyArray<readonly [from: string | RegExp, to: string]>;
}> => [
  {
    file: "scripts/build-desktop-artifact.ts",
    replace: [
      [`const DESKTOP_APP_ID = "com.t3tools.t3code";`, `const DESKTOP_APP_ID = "${APP_ID}";`],
      [`? "T3 Code (Nightly)"`, `? "${NAME} (Nightly)"`],
      [`(desktopPackageJson.productName ?? "T3 Code")`, `"${NAME}"`],
      [
        `artifactName: "T3-Code-\${version}-\${arch}.\${ext}"`,
        `artifactName: "${NAME}-\${version}-\${arch}.\${ext}"`,
      ],
      // NSIS writes this into the Start menu shortcut's comment; past 259 chars Windows
      // corrupts the .lnk, which blanks the icon in Start and Task Manager.
      [
        `"T3 Code is an open-source desktop app for coding agents. Work with your existing agent subscriptions, review code changes, and run commands in your projects. Connect from desktop, web, or mobile to continue working remotely."`,
        JSON.stringify(NSIS_SHORTCUT_DESCRIPTION),
      ],
      // The package name is the install folder; "t3code" would share the official app's.
      [
        `    name: "t3code",\n    // Electron names`,
        `    name: "swarmcode",\n    // Electron names`,
      ],
      [`: "https://t3.codes",`, `: "https://github.com/${repository}",`],
      [`: "T3 Tools",`, `: "${NAME} contributors",`],
    ],
  },
  {
    file: "apps/desktop/src/app/DesktopEnvironment.ts",
    replace: [
      [
        `appId: "com.t3tools.t3code", // r3-compat: allow (official flavor identity)
    baseName: "T3 Code",`,
        `appId: "${APP_ID}",
    baseName: "${NAME}",`,
      ],
    ],
  },
  {
    file: "apps/desktop/src/app/DesktopStartupRecovery.ts",
    replace: [
      [
        `const RELEASES_URL = "https://github.com/pingdotgg/t3code/releases";`,
        `const RELEASES_URL = "https://github.com/${repository}/releases";`,
      ],
    ],
  },
  // Releases here are nightly only, and desktop-settings.json is shared with T3 Code. Pin
  // the channel in DesktopUpdates without touching DesktopAppSettings so saving window
  // bounds or other settings here never overwrites the official app's saved channel.
  {
    file: "apps/desktop/src/updates/DesktopUpdates.ts",
    replace: [
      [
        `      const settings = yield* desktopSettings.get;`,
        `      const settings = { ...(yield* desktopSettings.get), updateChannel: "nightly" as const };`,
      ],
      [
        `      if (Option.isSome(channelBlockedReason(nextChannel))) {
        return yield* new DesktopUpdateChannelManagedError({
          channel: nextChannel,
          policyMessage: policy.message ?? "Your administrator manages T3 Code updates.",`,
        `      if (nextChannel !== "nightly" || Option.isSome(channelBlockedReason(nextChannel))) {
        return yield* new DesktopUpdateChannelManagedError({
          channel: nextChannel,
          policyMessage:
            nextChannel !== "nightly"
              ? "${NAME} publishes nightly builds only."
              : (policy.message ?? "Your administrator manages ${NAME} updates."),`,
      ],
      [
        `        yield* desktopSettings.setUpdateChannel(nextChannel).pipe(
          Effect.onError(() => Ref.set(releaseFloorRef, previousFloor)),
          Effect.mapError(
            (cause) => new DesktopUpdateChannelPersistenceError({ channel: nextChannel, cause }),
          ),
        );`,
        `        void previousFloor;`,
      ],
    ],
  },
  {
    file: "apps/web/src/branding.ts",
    replace: [
      [`?.baseName ?? "T3 Code";`, `?.baseName ?? "${NAME}";`],
      [`: "https://t3.codes/download";`, `: "https://github.com/${repository}/releases";`],
    ],
  },
  {
    file: "apps/web/index.html",
    replace: [
      ["<title>T3 Code</title>", `<title>${NAME}</title>`],
      [`aria-label="T3 Code splash screen"`, `aria-label="${NAME} splash screen"`],
      [`<img id="boot-shell-logo" src="/apple-touch-icon.png" alt="T3 Code" />`, SPLASH_MARKUP],
      [
        `    <!-- vite.config.ts stamps the web build's channel into this title. -->`,
        `${SPLASH_STYLE}\n    <!-- vite.config.ts stamps the web build's channel into this title. -->`,
      ],
      [
        `          const themeId =\n            storedTheme === null ? "" : (LEGACY_THEME_IDS[storedTheme] ?? storedTheme);`,
        `          const themeId =\n            storedTheme === null ? "swarmcode" : (LEGACY_THEME_IDS[storedTheme] ?? storedTheme);`,
      ],
      [
        `          const theme = isKnownTheme && storedTheme ? storedTheme : "system";`,
        `          const theme = isKnownTheme && storedTheme ? storedTheme : "swarmcode";`,
      ],
      [
        `                : theme === "system"\n                  ? "system"`,
        `                : theme === "system" || (storedTheme === null && theme === "swarmcode")\n                  ? "system"`,
      ],
      [
        `          const hasSelection = halfThemeId !== null || (isKnownTheme && storedTheme !== null);`,
        `          const hasSelection = halfThemeId !== null || effectiveIsThemed || (isKnownTheme && storedTheme !== null);`,
      ],
    ],
  },
  {
    file: "apps/web/src/hooks/useTheme.ts",
    replace: [
      [
        `const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {\n  theme: "system",`,
        `const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {\n  theme: "swarmcode",`,
      ],
      [
        `function readStoredFollowSystem(theme: Theme): boolean {\n  if (typeof window === "undefined") return theme === "system";`,
        `function readStoredFollowSystem(theme: Theme): boolean {\n  if (typeof window === "undefined") return theme === "system" || theme === DEFAULT_THEME_SNAPSHOT.theme;`,
      ],
      [
        `  return theme === "system";\n}`,
        `  return theme === "system" || theme === DEFAULT_THEME_SNAPSHOT.theme;\n}`,
      ],
    ],
  },
  {
    file: "apps/web/src/components/swarm/SwarmAppearanceControls.tsx",
    replace: [
      [`themeState.theme !== "system" ||`, `themeState.theme !== "swarmcode" ||`],
      [`  setTheme("system");`, `  setTheme("swarmcode");`],
    ],
  },
  {
    file: "apps/web/src/components/settings/ThemePreviewCircles.tsx",
    replace: [[`label: "T3 Code",`, `label: "Neutral",`]],
  },
  {
    file: "packages/shared/src/mobileTheme.ts",
    replace: [[`label: "T3 Code" },`, `label: "Neutral" },`]],
  },
  {
    file: "apps/web/src/components/SidebarStageBackdrop.tsx",
    replace: [
      [
        `import { primaryServerConfigAtom } from "../state/server";`,
        `import { primaryServerConfigAtom } from "../state/server";\nimport { SwarmHoneycombArt } from "./swarm/SwarmHoneycombArt";`,
      ],
      [`<NightlySkyArt />`, `<SwarmHoneycombArt />`],
      [`<NightlySkyArt compact />`, `<SwarmHoneycombArt compact />`],
    ],
  },
  {
    file: "apps/web/src/components/NoProjectsHero.tsx",
    replace: [
      [
        `import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";`,
        `import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";\nimport { SwarmcodeEmblem } from "./swarm/SwarmcodeBrandMark";`,
      ],
      [
        `<EmptyHeader className="max-w-none">\n              <EmptyTitle>`,
        `<EmptyHeader className="max-w-none">\n              <EmptyMedia>\n                <SwarmcodeEmblem className="size-14" />\n              </EmptyMedia>\n              <EmptyTitle>`,
      ],
    ],
  },
  {
    file: "apps/web/src/components/HostedEmptyState.tsx",
    replace: [
      [
        `import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";`,
        `import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";\nimport { SwarmcodeEmblem } from "./swarm/SwarmcodeBrandMark";`,
      ],
      [
        `<EmptyHeader>\n            <EmptyTitle>`,
        `<EmptyHeader>\n            <EmptyMedia>\n              <SwarmcodeEmblem className="size-14" />\n            </EmptyMedia>\n            <EmptyTitle>`,
      ],
    ],
  },
  {
    file: "apps/desktop/src/window/DesktopWindow.ts",
    replace: [
      [
        `return shouldUseDarkColors ? "#000000" : "#ffffff";`,
        `return shouldUseDarkColors ? "#100f18" : "#fafafd";`,
      ],
      [
        `const accent = shouldUseDarkColors ? "#f8fafc" : "#1f2937";`,
        `const accent = shouldUseDarkColors ? "#f7c532" : "#8e5d00";`,
      ],
    ],
  },
  {
    file: "apps/web/public/manifest.webmanifest",
    replace: [
      [`"name": "T3 Code"`, `"name": "${NAME}"`],
      [`"short_name": "T3 Code"`, `"short_name": "${NAME}"`],
    ],
  },
  {
    file: "apps/web/src/components/sidebar/SidebarChrome.tsx",
    // Patterns, not text: forks (R3 Code) wrap this mark, so match its whole import and body.
    replace: [
      [
        /import \{[^}]*\} from "\.\.\/T3Wordmark";/,
        `import { SwarmcodeBrandMark } from "../swarm/SwarmcodeBrandMark";`,
      ],
      [
        /function SidebarBrandMark\(\{ onBackdrop \}: \{ onBackdrop: boolean \}\) \{\n[\s\S]*?\n\}\n/,
        `function SidebarBrandMark({ onBackdrop }: { onBackdrop: boolean }) {
  return <SwarmcodeBrandMark onBackdrop={onBackdrop} />;
}
`,
      ],
    ],
  },
  {
    file: "apps/web/src/components/ui/standalone-page.tsx",
    replace: [
      [
        `<span className="text-lg font-medium tracking-tight">Code</span>`,
        `<span className="text-lg font-medium tracking-tight">${NAME}</span>`,
      ],
    ],
  },
  {
    file: "apps/mobile/app.config.ts",
    replace: [
      [`androidAdaptiveBackgroundColor: "#000000",`, `androidAdaptiveBackgroundColor: "#1a1033",`],
      [`appName: "T3 Code Dev",`, `appName: "${NAME} Dev",`],
      [`scheme: "t3code-dev",`, `scheme: "swarmcode-dev",`],
      [`androidPackage: "com.t3tools.t3code.dev",`, `androidPackage: "${APP_ID}.dev",`],
      [`appName: "T3 Code Preview",`, `appName: "${NAME} Preview",`],
      [`scheme: "t3code-preview",`, `scheme: "swarmcode-preview",`],
      [`androidPackage: "com.t3tools.t3code.preview",`, `androidPackage: "${APP_ID}.preview",`],
      [`appName: "T3 Code",`, `appName: "${NAME}",`],
      [`scheme: "t3code",`, `scheme: "swarmcode",`],
      [`androidPackage: "com.t3tools.t3code",`, `androidPackage: "${APP_ID}",`],
      [`slug: "t3-code",`, `slug: "swarmcode",`],
      [
        `package: variant.androidPackage,`,
        `package: variant.androidPackage,\n    ...(process.env.T3CODE_ANDROID_VERSION_CODE ? { versionCode: Number(process.env.T3CODE_ANDROID_VERSION_CODE) } : {}),`,
      ],
      [
        `description: "Subscription quotas from your connected T3 Code environments.",`,
        `description: "Subscription quotas from your connected ${NAME} environments.",`,
      ],
      [
        `description: "Shows the current state of active T3 Code agents.",`,
        `description: "Shows the current state of active ${NAME} agents.",`,
      ],
      [
        `microphonePermission: "Allow T3 Code to use your microphone for voice input.",`,
        `microphonePermission: "Allow ${NAME} to use your microphone for voice input.",`,
      ],
      [
        `cameraPermission: "Allow T3 Code to access your camera so you can scan pairing QR codes.",`,
        `cameraPermission: "Allow ${NAME} to access your camera so you can scan pairing QR codes.",`,
      ],
    ],
  },
  {
    file: "apps/web/src/components/bots/BotEcosystemTab.tsx",
    replace: [[`R3 Code does not load these skills`, `${NAME} does not load these skills`]],
  },
  {
    file: "apps/web/src/components/bots/BotMemoryTab.tsx",
    replace: [
      [`IDENTITY.md was changed outside R3 Code`, `IDENTITY.md was changed outside ${NAME}`],
    ],
  },
  {
    file: "apps/server/src/bots/BotConnectedAppsService.ts",
    replace: [
      [
        `return env["T3CODE_APP_FLAVOR"]?.trim().toLowerCase() === "r3" ? "R3 Code" : "T3 Code";`,
        `return env["T3CODE_APP_FLAVOR"]?.trim().toLowerCase() === "r3" ? "R3 Code" : "${NAME}";`,
      ],
      [`appName = "T3 Code",`, `appName = "${NAME}",`],
    ],
  },
  {
    file: "apps/server/src/bots/BotMemoryService.ts",
    replace: [
      [
        `(yield* HostProcess.Environment).T3CODE_APP_FLAVOR === "r3" ? "R3 Code" : "T3 Code";`,
        `(yield* HostProcess.Environment).T3CODE_APP_FLAVOR === "r3" ? "R3 Code" : "${NAME}";`,
      ],
    ],
  },
  {
    file: "apps/mobile/src/components/CompactBrandTitle.tsx",
    replace: [[`const WORDMARK_SUFFIX = "Code";`, `const WORDMARK_SUFFIX = "${NAME}";`]],
  },
];

class AgyBrandCheckFailed extends Schema.TaggedError<AgyBrandCheckFailed>()("AgyBrandCheckFailed", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return [
      `Swarmcode rebrand cannot apply (${this.problems.length}):`,
      ...this.problems.map((problem) => `  - ${problem}`),
      "Upstream moved a branded spot; update scripts/agy/apply-brand.ts to match.",
    ].join("\n");
  }
}

const applyBrand = Effect.fn("applyBrand")(function* (checkOnly: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repository = yield* Config.String("GITHUB_REPOSITORY").pipe(
    Config.withDefault("DaniloSkyrim/swarmcode"),
  );
  const root = path.resolve(import.meta.dirname, "..", "..");
  const problems: string[] = [];
  const rewrites: Array<readonly [string, string]> = [];

  for (const { file, replace } of edits(repository)) {
    const source = yield* fs.readFileString(path.join(root, file)).pipe(Effect.option);
    if (source._tag === "None") {
      problems.push(`missing file: ${file}`);
      continue;
    }
    let next = source.value;
    for (const [from, to] of replace) {
      const found = typeof from === "string" ? next.includes(from) : from.test(next);
      if (found)
        next = typeof from === "string" ? next.replaceAll(from, to) : next.replace(from, to);
      else if (!next.includes(to)) problems.push(`${file}: no longer contains ${from}`);
    }
    if (next !== source.value) rewrites.push([file, next]);
  }
  for (const [source, targets] of ICONS) {
    for (const file of [`scripts/agy/brand/${source}`, ...targets]) {
      if (!(yield* fs.exists(path.join(root, file)))) problems.push(`missing icon file: ${file}`);
    }
  }
  if (!(yield* fs.exists(path.join(root, "scripts/agy/brand", SPLASH_BEE[0])))) {
    problems.push(`missing splash bee: scripts/agy/brand/${SPLASH_BEE[0]}`);
  }
  const wordmark = yield* fs.readFileString(path.join(root, WORDMARK_FILE)).pipe(Effect.option);
  if (wordmark._tag === "None" || !wordmark.value.includes("export function T3Wordmark(")) {
    problems.push(`${WORDMARK_FILE} no longer exports T3Wordmark`);
  }
  const mobileWordmark = yield* fs
    .readFileString(path.join(root, MOBILE_WORDMARK_FILE))
    .pipe(Effect.option);
  if (
    mobileWordmark._tag === "None" ||
    !mobileWordmark.value.includes("export function T3Wordmark(")
  ) {
    problems.push(`${MOBILE_WORDMARK_FILE} no longer exports T3Wordmark`);
  }
  for (const file of [
    ...COPY_ROOTS,
    ...CATALOGS.map(({ app }) => `${app}/src/i18n/translations/en.json`),
    ...CATALOGS.flatMap(({ app, generator }) =>
      generator[0] !== undefined && !generator[0].startsWith("node_modules/")
        ? [`${app}/${generator[0]}`]
        : [],
    ),
  ]) {
    if (!(yield* fs.exists(path.join(root, file)))) problems.push(`missing: ${file}`);
  }

  if (NSIS_SHORTCUT_DESCRIPTION.length > NSIS_SHORTCUT_DESCRIPTION_MAX_LENGTH) {
    problems.push(
      `NSIS shortcut description is ${NSIS_SHORTCUT_DESCRIPTION.length} chars (max ${NSIS_SHORTCUT_DESCRIPTION_MAX_LENGTH}).`,
    );
  }
  if (problems.length > 0) return yield* new AgyBrandCheckFailed({ problems });
  if (checkOnly) return yield* Effect.log("Swarmcode rebrand targets ok.");

  const catalogDir = (app: string) => path.join(root, app, "src/i18n/translations");
  const readCatalogs = Effect.fn("readCatalogs")(function* (app: string) {
    const catalogs = new Map<string, Record<string, unknown>>();
    for (const file of yield* fs.readDirectory(catalogDir(app))) {
      if (!file.endsWith(".json")) continue;
      const text = yield* fs.readFileString(path.join(catalogDir(app), file));
      catalogs.set(file, { ...(yield* decodeCatalog(text)) });
    }
    return catalogs;
  });
  const before = new Map<string, Map<string, Record<string, unknown>>>();
  for (const { app, overlay } of CATALOGS) {
    const catalogs = yield* readCatalogs(app);
    const overlayDir = overlay === undefined ? undefined : path.join(root, app, overlay);
    if (overlayDir !== undefined && (yield* fs.exists(overlayDir))) {
      for (const file of yield* fs.readDirectory(overlayDir)) {
        if (!file.endsWith(".json")) continue;
        const extra = yield* decodeCatalog(yield* fs.readFileString(path.join(overlayDir, file)));
        catalogs.set(file, { ...catalogs.get(file), ...extra });
      }
    }
    before.set(app, catalogs);
  }

  for (const [file, text] of rewrites) {
    yield* fs.writeFileString(path.join(root, file), text);
  }
  for (const [source, targets] of ICONS) {
    for (const target of targets) {
      yield* fs.copyFile(path.join(root, "scripts/agy/brand", source), path.join(root, target));
    }
  }
  yield* fs.copyFile(
    path.join(root, "scripts/agy/brand", SPLASH_BEE[0]),
    path.join(root, SPLASH_BEE[1]),
  );
  yield* fs.writeFileString(path.join(root, WORDMARK_FILE), BEE_MARK);
  yield* fs.writeFileString(path.join(root, MOBILE_WORDMARK_FILE), MOBILE_BEE_MARK);

  let copyFiles = 0;
  for (const dir of COPY_ROOTS) {
    for (const entry of yield* fs.readDirectory(path.join(root, dir), { recursive: true })) {
      const file = `${dir}/${entry.replaceAll("\\", "/")}`;
      if (
        !/\.tsx?$/.test(file) ||
        /\.(test|browser)\.tsx?$/.test(file) ||
        file.includes("/node_modules/") ||
        COPY_KEEP.has(file)
      ) {
        continue;
      }
      const text = yield* fs.readFileString(path.join(root, file));
      if (!text.includes("T3 Code")) continue;
      yield* fs.writeFileString(path.join(root, file), rebrand(text));
      copyFiles += 1;
    }
  }

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let carried = 0;
  let untranslated = 0;
  for (const { app, generator, overlay } of CATALOGS) {
    // Filtered CI jobs only install the workspace they build (desktop/web vs mobile).
    // Check node_modules/gt rather than generator[0] alone because apps/desktop's wrapper script is checked in.
    const hasGt = yield* fs.exists(path.join(root, app, "node_modules/gt/package.json"));
    const [script] = generator;
    const hasGenerator = script !== undefined && (yield* fs.exists(path.join(root, app, script)));
    if (!hasGt || !hasGenerator) {
      yield* Effect.log(`Skipping ${app} i18n generator (workspace dependencies not installed).`);
      continue;
    }
    const exitCode = yield* spawner
      .spawn(
        ChildProcess.make("node", generator, {
          cwd: path.join(root, app),
          stdout: "inherit",
          stderr: "inherit",
        }),
      )
      .pipe(
        Effect.flatMap((child) => child.exitCode),
        Effect.map(Number),
        Effect.scoped,
      );
    if (exitCode !== 0) {
      return yield* new AgyBrandCheckFailed({
        problems: [`${app}: i18n generator exited with ${exitCode}`],
      });
    }

    const old = before.get(app) ?? new Map<string, Record<string, unknown>>();
    const after = yield* readCatalogs(app);
    const oldEn = old.get("en.json") ?? {};
    const newEn = after.get("en.json") ?? {};
    const oldKeyByText = new Map<string, string>();
    for (const [key, value] of Object.entries(oldEn)) {
      if (!(key in newEn)) oldKeyByText.set(rebrandAll(yield* encodeJson(value)), key);
    }
    for (const [file, catalog] of after) {
      const previous = old.get(file) ?? {};
      if (file !== "en.json") {
        for (const key of Object.keys(catalog)) {
          if (key in previous) continue;
          const oldKey = oldKeyByText.get(yield* encodeJson(newEn[key]));
          if (oldKey !== undefined && oldKey in previous) {
            catalog[key] = previous[oldKey];
            carried += 1;
          } else {
            untranslated += 1;
          }
        }
      }
      yield* fs.writeFileString(
        path.join(catalogDir(app), file),
        rebrandAll(`${yield* encodeCatalog(catalog)}\n`),
      );
    }
    const overlayDir = overlay === undefined ? undefined : path.join(root, app, overlay);
    if (overlayDir !== undefined && (yield* fs.exists(overlayDir))) {
      for (const file of yield* fs.readDirectory(overlayDir)) {
        if (!file.endsWith(".json")) continue;
        const overlayPath = path.join(overlayDir, file);
        const text = yield* fs.readFileString(overlayPath);
        const next = rebrandAll(text);
        if (next !== text) yield* fs.writeFileString(overlayPath, next);
      }
    }
  }

  yield* Effect.log(
    `Rebranded as ${NAME}: ${rewrites.length} branded files, ${copyFiles} copy files, ` +
      `${carried} translations carried to new keys (${untranslated} left in English), ` +
      `links to ${repository}.`,
  );
});

if (import.meta.main) {
  applyBrand(process.argv.includes("--check")).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
