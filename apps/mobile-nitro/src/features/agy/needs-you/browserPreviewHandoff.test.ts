import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveBrowserPreviewParams,
  resolvePreviewStreamTarget,
} from "./browserPreviewHandoff.logic.ts";

const envId = EnvironmentId.make("env-host");
const threadId = ThreadId.make("thread-99");

describe("BrowserPreview Auth Handoff standalone tab resolution", () => {
  it("resolves thread-backed PreviewStream targets preserving backward compatibility", () => {
    expect(
      resolvePreviewStreamTarget({
        threadId,
        tabId: "tab-1",
      }),
    ).toEqual({
      threadId: "thread-99",
      tabId: "tab-1",
      isStandalone: false,
    });
  });

  it("resolves standalone auth-handoff PreviewStream targets when threadId is null", () => {
    expect(
      resolvePreviewStreamTarget({
        threadId: null,
        previewTabId: "  tab-auth-7  ",
      }),
    ).toEqual({
      threadId: null,
      tabId: "tab-auth-7",
      isStandalone: true,
    });

    expect(
      resolvePreviewStreamTarget({
        threadId: null,
        tabId: "",
        previewTabId: null,
      }),
    ).toEqual({
      threadId: null,
      tabId: null,
      isStandalone: false,
    });
  });

  it("resolves BrowserPreviewScreen inspector and route params for both thread and standalone modes", () => {
    const standaloneInspector = resolveBrowserPreviewParams(
      {
        environmentId: envId,
        threadId: null,
        previewTabId: "tab-2fa",
        initialUrl: "https://accounts.example.com/2fa",
      },
      undefined,
    );
    expect(standaloneInspector).toEqual({
      environmentId: envId,
      threadId: null,
      initialTabId: "tab-2fa",
      standaloneTabId: "tab-2fa",
      initialUrl: "https://accounts.example.com/2fa",
    });

    const threadRoute = resolveBrowserPreviewParams(undefined, {
      environmentId: envId,
      threadId,
      tabId: "tab-thread",
    });
    expect(threadRoute).toEqual({
      environmentId: envId,
      threadId,
      initialTabId: "tab-thread",
      standaloneTabId: null,
      initialUrl: "",
    });
  });

  it("drops non-HTTP(S) schemes from initialUrl and returns null standaloneTabId when blank", () => {
    for (const unsafeUrl of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "not a valid url",
    ]) {
      const resolved = resolveBrowserPreviewParams(
        {
          environmentId: envId,
          threadId: null,
          previewTabId: "   ",
          initialUrl: unsafeUrl,
        },
        undefined,
      );
      expect(resolved.standaloneTabId).toBeNull();
      expect(resolved.initialTabId).toBeNull();
      expect(resolved.initialUrl).toBe("");
    }

    const httpResolved = resolveBrowserPreviewParams(
      {
        environmentId: envId,
        threadId: "   " as ThreadId,
        previewTabId: "tab-http",
        initialUrl: "http://localhost:3000/login",
      },
      undefined,
    );
    expect(httpResolved.threadId).toBeNull();
    expect(httpResolved.standaloneTabId).toBe("tab-http");
    expect(httpResolved.initialUrl).toBe("http://localhost:3000/login");
  });
});
