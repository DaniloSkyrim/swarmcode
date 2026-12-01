import { ProjectId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { sameBeePersonality } from "./BotEditorDialog";
import {
  BotCapabilitiesSection,
  BotIdentitySection,
  BotRoleInstructionsSection,
  DEFAULT_BROWSER_PROFILE_VALUE,
  sortConnectedApps,
} from "./BotEditorSections";
import { BOT_STARTER_PRESETS, BotStarterGallery, findBotStarterPreset } from "./BotStarterGallery";

vi.mock("./BotModelPicker", () => ({
  BotPreferredModelPicker: () => <div data-testid="mock-model-picker" />,
}));

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const resolve = (source: string, variables?: Record<string, unknown>) => {
    const decoded = actual.decodeOptions(source);
    const base = typeof decoded?.$_source === "string" ? decoded.$_source : source;
    const values = typeof decoded?.$_source === "string" ? decoded : (variables ?? {});
    return base.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? String(values[key]) : match,
    );
  };
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: (() => resolve) as never,
    useLocale: (() => "en-US") as never,
    useMessages: (() => resolve) as never,
  };
});

describe("BotStarterGallery", () => {
  it("exposes all six curated starters with distinct bee archetypes and featured Hatch", () => {
    const keys = BOT_STARTER_PRESETS.map((preset) => preset.key);
    expect(keys).toEqual([
      "hatch",
      "repo-engineer",
      "qa-tester",
      "inbox-assistant",
      "ci-repair",
      "custom",
    ]);

    const archetypes = new Set(BOT_STARTER_PRESETS.map((preset) => preset.previewBee.archetype));
    expect(archetypes.size).toBe(6);

    const hatch = findBotStarterPreset("hatch");
    expect(hatch.featured).toBe(true);
    expect(hatch.template).toBe("hatch");
    expect(hatch.bee).toEqual({ archetype: "alchemist", wingTint: "mint" });

    const inbox = findBotStarterPreset("inbox-assistant");
    expect(inbox.defaultRuntimeMode).toBe("approval-required");

    const custom = findBotStarterPreset("custom");
    expect(custom.bee).toBeUndefined();
  });

  it("renders featured Hatch quick-launch CTA and all starter cards with their bee avatars", () => {
    const html = renderToStaticMarkup(
      <BotStarterGallery selectedKey="hatch" onSelect={vi.fn()} onQuickLaunchHatch={vi.fn()} />,
    );

    expect(html).toContain("Hatch");
    expect(html).toContain("Featured");
    expect(html).toContain("Create Hatch now");
    expect(html).toContain("Repo Engineer");
    expect(html).toContain("QA Tester");
    expect(html).toContain("Inbox Assistant");
    expect(html).toContain("CI Repair");
    expect(html).toContain("Custom");
    expect(html).toContain('data-bee-archetype="alchemist"');
    expect(html).toContain('data-bee-archetype="worker"');
    expect(html).toContain('data-bee-archetype="scout"');
    expect(html).toContain('data-bee-archetype="pollinator"');
    expect(html).toContain('data-bee-archetype="guard"');
    expect(html).toContain('data-bee-archetype="queen"');
  });
});

describe("BotEditorSections", () => {
  it("renders BotIdentitySection starring the Bee Personality Studio and mood auditions", () => {
    const html = renderToStaticMarkup(
      <BotIdentitySection
        template={null}
        name="Scout"
        handle="scout"
        title="QA tester"
        description="Checks browser flows"
        avatar={{ kind: "icon", value: "radar", color: "success" }}
        avatarColor="success"
        bee={{ archetype: "scout", wingTint: "ice" }}
        onNameChange={vi.fn()}
        onHandleChange={vi.fn()}
        onTitleChange={vi.fn()}
        onDescriptionChange={vi.fn()}
        onAvatarKindChange={vi.fn()}
        onAvatarValueChange={vi.fn()}
        onAvatarColorChange={vi.fn()}
        onBeeChange={vi.fn()}
      />,
    );

    expect(html).toContain("Bee personality");
    expect(html).toContain("Archetype");
    expect(html).toContain("Wing tint");
    expect(html).toContain("Hive cell");
    expect(html).toContain("Audition mood");
    expect(html).toContain("Idle");
    expect(html).toContain("Working");
    expect(html).toContain("Thinking");
    expect(html).toContain("Alert");
    expect(html).toContain("Celebrate");
    expect(html).toContain("Compact badge emblem");
    expect(html).toContain('id="bot-name"');
    expect(html).toContain('id="bot-handle"');
  });

  it("renders managed Hatch notice instead of raw role textarea when template is hatch", () => {
    const hatchHtml = renderToStaticMarkup(
      <BotRoleInstructionsSection isHatchTemplate rolePrompt="" onRolePromptChange={vi.fn()} />,
    );
    expect(hatchHtml).toContain("Managed Hatch instructions");
    expect(hatchHtml).not.toContain('id="bot-role-prompt"');

    const customHtml = renderToStaticMarkup(
      <BotRoleInstructionsSection
        isHatchTemplate={false}
        rolePrompt="Own QA."
        onRolePromptChange={vi.fn()}
      />,
    );
    expect(customHtml).toContain('id="bot-role-prompt"');
    expect(customHtml).toContain("CI Repair");
  });

  it("sorts connected apps by connected -> available -> needs_config and renders factory grant in edit mode", () => {
    const sorted = sortConnectedApps([
      { id: "linear", name: "Linear", status: "needs_config" },
      { id: "notion", name: "Notion", status: "available" },
      { id: "slack", name: "Slack", status: "connected" },
      { id: "github", name: "GitHub", status: "connected" },
    ]);
    expect(sorted.map((app) => app.id)).toEqual(["github", "slack", "notion", "linear"]);

    const projectId = ProjectId.make("project:main");
    const html = renderToStaticMarkup(
      <BotCapabilitiesSection
        showFactoryGrant
        canCreateBots
        onCanCreateBotsChange={vi.fn()}
        preferredModel={null}
        onPreferredModelChange={vi.fn()}
        runtimeMode="approval-required"
        onRuntimeModeChange={vi.fn()}
        browserProfileId={DEFAULT_BROWSER_PROFILE_VALUE}
        onBrowserProfileIdChange={vi.fn()}
        browserProfiles={[]}
        canCreateBrowserProfile
        projects={[{ id: projectId, title: "Core App" }]}
        assignedProjectIds={[projectId]}
        onAssignedProjectIdsChange={vi.fn()}
        connectedApps={sorted}
        connectedAppIds={["github"]}
        onConnectedAppIdsChange={vi.fn()}
      />,
    );

    expect(html).toContain("Can create bots");
    expect(html).toContain("Preferred model");
    expect(html).toContain("Runtime mode");
    expect(html).toContain("Core App");
    expect(html).toContain("GitHub");
    expect(html).toContain("Connected");
    expect(html).toContain("Needs setup");
  });

  it("compares bee personalities accurately for minimal edit diffs", () => {
    expect(sameBeePersonality(undefined, undefined)).toBe(true);
    expect(sameBeePersonality({ archetype: "worker" }, { archetype: "worker" })).toBe(true);
    expect(
      sameBeePersonality(
        { archetype: "worker", wingTint: "ice" },
        { archetype: "worker", wingTint: "ice" },
      ),
    ).toBe(true);
    expect(
      sameBeePersonality(
        { archetype: "worker", wingTint: "ice" },
        { archetype: "worker", wingTint: "honey" },
      ),
    ).toBe(false);
    expect(sameBeePersonality({ archetype: "worker" }, undefined)).toBe(false);
  });
});
