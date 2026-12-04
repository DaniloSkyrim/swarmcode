import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botRouteMainThreadRef } from "./botRouteThread";

const environmentId = EnvironmentId.make("local");
const bots = [
  { id: "bot-a" as BotId, environmentId, mainThreadId: ThreadId.make("thread-main") },
  { id: "bot-b" as BotId, environmentId, mainThreadId: null },
];

describe("botRouteMainThreadRef", () => {
  it("names a bot page's main chat, which the window title then names as on a thread route", () => {
    expect(botRouteMainThreadRef({ botId: "bot-a" }, bots)).toEqual(
      scopeThreadRef(environmentId, ThreadId.make("thread-main")),
    );
  });

  it("is null off a bot page, for an unknown bot, or before the bot has a main chat", () => {
    expect(botRouteMainThreadRef({}, bots)).toBeNull();
    expect(botRouteMainThreadRef({ botId: "missing" }, bots)).toBeNull();
    expect(botRouteMainThreadRef({ botId: "bot-b" }, bots)).toBeNull();
  });
});
