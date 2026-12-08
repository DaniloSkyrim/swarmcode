import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { normalizePreviewUrl, previewPdfAssetUrl } from "@t3tools/shared/preview";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as resolveNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useThreadServerBrowserTabs } from "../../state/preview.ts";
import { environmentSession } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { BrowserChrome, browserInk, RoundButton } from "./BrowserChrome.tsx";
import { BrowserTabMenu } from "./BrowserTabMenu.tsx";
import { browserTabTitle, browserTabUrl, latestBrowserTab } from "./browserTabs.ts";
import { openLocalPreview } from "./openLocalPreview.ts";
import {
  type PreviewPictureInPictureState,
  PreviewStream,
  type PreviewStreamRef,
} from "./PreviewStream.tsx";
import {
  resolveBrowserPreviewParams,
  type ResolvedBrowserPreviewTarget,
} from "../agy/needs-you/browserPreviewHandoff.logic.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";

const NO_PICTURE_IN_PICTURE: PreviewPictureInPictureState = { supported: false, active: false };

export interface BrowserPreviewInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly tabId?: string | undefined;
  /** Optional standalone server browser tab ID for auth handoff when `threadId === null`. */
  readonly previewTabId?: string | undefined;
  readonly initialUrl?: string | undefined;
  readonly onClose: () => void;
  readonly onMaximize?: ((tabId: string | null) => void) | undefined;
}

export type BrowserPreviewRouteParams =
  | DetailRoutes["ThreadBrowserPreview"]
  | {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId | null;
      readonly tabId?: string | undefined;
      readonly previewTabId?: string | undefined;
      readonly initialUrl?: string | undefined;
    };

export { resolveBrowserPreviewParams, type ResolvedBrowserPreviewTarget };

const PLACEHOLDER_THREAD_ID = "" as ThreadId;
const PLACEHOLDER_ENVIRONMENT_ID = "" as EnvironmentId;

/** apps/mobile's BrowserPreviewRouteScreen: watch and control thread or standalone server browser tabs. */
export function BrowserPreviewScreen(props?: {
  readonly inspector?: BrowserPreviewInspectorProps;
}) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const routeParams = useRoute().params as BrowserPreviewRouteParams | undefined;
  const inspector = props?.inspector;
  const resolved = resolveBrowserPreviewParams(inspector, routeParams);
  const environmentId = resolved.environmentId ?? PLACEHOLDER_ENVIRONMENT_ID;
  const hasEnvironment = resolved.environmentId !== null;
  const threadId = resolved.threadId;
  const standaloneTabId = resolved.standaloneTabId;
  const onClose = () => (inspector !== undefined ? inspector.onClose() : navigation.goBack());
  const m = useMessages();
  const theme = useTheme();
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(environmentId));
  const httpBaseUrl = prepared._tag === "Some" ? prepared.value.httpBaseUrl : null;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const [selectedTabId, setSelectedTabId] = useState(resolved.initialTabId);
  const [pictureInPicture, setPictureInPicture] = useState(NO_PICTURE_IN_PICTURE);
  const [streaming, setStreaming] = useState(false);
  const [canControl, setCanControl] = useState(false);
  const streamRef = useRef<PreviewStreamRef>(null);
  const { tabs, loaded } = useThreadServerBrowserTabs({
    environmentId,
    threadId: threadId ?? PLACEHOLDER_THREAD_ID,
    enabled: hasEnvironment && threadId !== null,
  });
  const tab =
    threadId !== null
      ? (tabs.find((entry) => entry.tabId === selectedTabId) ?? latestBrowserTab(tabs))
      : null;
  const pdfUri =
    tab?.navStatus._tag === "Success" ? previewPdfAssetUrl(tab.navStatus.url, httpBaseUrl) : null;
  const activeTabId = tab?.tabId ?? standaloneTabId;
  if (activeTabId !== null && activeTabId !== selectedTabId) {
    setPictureInPicture(NO_PICTURE_IN_PICTURE);
    setSelectedTabId(activeTabId);
  }
  // Closes the focused route through the navigator once a thread-backed view has no browser tabs left.
  useEffect(() => {
    if (threadId !== null && focused && loaded && tabs.length === 0) {
      if (inspector !== undefined) inspector.onClose();
      else navigation.goBack();
    }
  }, [threadId, focused, loaded, tabs.length, navigation, inspector]);
  const onPictureInPicture = (state: PreviewPictureInPictureState, detail?: string) => {
    setPictureInPicture({ supported: state.supported, active: state.active });
    if (detail) alert(resolveNow(msg("Picture in picture is unavailable")), detail);
  };
  const selectTab = (next: string) => {
    setPictureInPicture(NO_PICTURE_IN_PICTURE);
    setSelectedTabId(next);
  };
  const live = (focused && foreground) || pictureInPicture.active;
  const ready = streaming && canControl;
  const command: PreviewStreamRef["command"] = (input) => streamRef.current?.command(input);
  const showPictureInPicture =
    pictureInPicture.supported && (pictureInPicture.active || pdfUri === null);
  const { ink, scheme } = browserInk(theme.sheet);
  const addressUrl = tab ? browserTabUrl(tab) : resolved.initialUrl;

  return (
    <BrowserChrome
      key={activeTabId ? `address:${activeTabId}` : "address"}
      bar={{
        url: addressUrl,
        editable: ready,
        canGoBack: ready && (tab?.canGoBack ?? threadId === null),
        onClose,
        onBack: () => command({ type: "history", delta: -1 }),
        onReload: () => command({ type: "reload" }),
        onSubmit: (value) => {
          const url = normalizedOrNull(value);
          if (url === null)
            alert(
              resolveNow(msg("Could not open this address")),
              resolveNow(msg("Enter an http or https URL.")),
            );
          else command({ type: "navigate", url });
        },
        trailing: (
          <>
            {inspector?.onMaximize !== undefined ? (
              <RoundButton
                icon="arrow.up.left.and.arrow.down.right"
                ink={ink}
                scheme={scheme}
                onPress={() => inspector.onMaximize?.(activeTabId)}
              />
            ) : null}
            {showPictureInPicture ? (
              <RoundButton
                icon={pictureInPicture.active ? "pip.exit" : "pip.enter"}
                ink={ink}
                scheme={scheme}
                onPress={() => streamRef.current?.togglePictureInPicture()}
              />
            ) : null}
            {tabs.length > 1 ? (
              <RoundButton icon="square.on.square" ink={ink} scheme={scheme}>
                <MenuOverlay
                  accessibilityTitle={m(msg({ context: "browser tabs menu" })`Tabs`)}
                  items={tabs.map((entry) => ({
                    id: entry.tabId,
                    title: browserTabTitle(entry, m),
                    subtitle: browserTabUrl(entry),
                    group: "",
                    on: entry.tabId === activeTabId,
                  }))}
                  onSelect={selectTab}
                />
              </RoundButton>
            ) : null}
            {tab !== null && threadId !== null ? (
              <BrowserTabMenu
                environmentId={environmentId}
                tab={tab}
                streaming={streaming}
                ink={ink}
                scheme={scheme}
                onOpenOnDevice={(url) =>
                  openLocalPreview(navigation, { environmentId, threadId }, url)
                }
                {...(ready
                  ? {
                      onPaste: () => streamRef.current?.paste(),
                      onReleaseControl: () => command({ type: "releaseControl" }),
                    }
                  : {})}
              />
            ) : null}
          </>
        ),
      }}
    >
      {hasEnvironment && activeTabId !== null ? (
        live ? (
          <PreviewStream
            key={`stream:${activeTabId}`}
            environmentId={environmentId}
            threadId={threadId}
            tabId={activeTabId}
            {...(standaloneTabId !== null ? { previewTabId: standaloneTabId } : {})}
            pdfUri={pdfUri}
            ref={streamRef}
            interactive
            background={theme.sheet}
            onPictureInPicture={onPictureInPicture}
            onStreamingChange={setStreaming}
            onControl={(control) => setCanControl(control?.controller === "you")}
          />
        ) : (
          <View layout={{ flex: 1 }} />
        )
      ) : !hasEnvironment || (threadId === null && standaloneTabId === null) ? (
        <View
          layout={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingLeft: 24,
            paddingRight: 24,
            gap: 12,
          }}
        >
          <Text fontSize={16} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Browser tab unavailable"))}
          </Text>
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {m(msg("No live browser tab is attached to this preview."))}
          </Text>
          <Button label={m(msg("Close"))} tone="secondary" compact onPress={onClose} />
        </View>
      ) : (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          {focused && foreground ? <ActivityIndicator /> : null}
        </View>
      )}
    </BrowserChrome>
  );
}

export function useOpenBrowserPreview(environmentId: EnvironmentId, threadId: ThreadId) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return (tabId?: string) =>
    navigation.push("ThreadBrowserPreview", {
      environmentId,
      threadId,
      ...(tabId === undefined ? {} : { tabId }),
    });
}

function normalizedOrNull(value: string): string | null {
  try {
    return normalizePreviewUrl(value);
  } catch {
    return null;
  }
}
