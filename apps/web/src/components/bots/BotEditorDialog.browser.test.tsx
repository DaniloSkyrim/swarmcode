import {
  type BotCreateInput,
  BotId,
  type BotRecord,
  type BotUpdateInput,
  ProjectId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { BotEditorDialog } from "./BotEditorDialog";

vi.mock("./BotModelPicker", () => ({ BotPreferredModelPicker: () => null }));

const at = "2026-01-01T00:00:00.000Z";
const bot: BotRecord = {
  id: BotId.make("bot:scout"),
  handle: "scout",
  name: "Scout",
  rolePrompt: "Read mentions.",
  identityHash: "1".repeat(64),
  avatar: { kind: "monogram", value: "SC", color: "accent" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  connectedAppIds: [],
  skillNames: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: "/tmp/scout",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
};

const botWithBee: BotRecord = {
  ...bot,
  id: BotId.make("bot:alchemist"),
  handle: "alchemist",
  name: "Alchemist",
  bee: { archetype: "alchemist", wingTint: "mint" },
};

it("creates Hatch through the 3-step starter wizard with signature Alchemist bee", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="create"
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: /^Hatch\b/ }));
  await userEvent.click(page.getByRole("button", { name: "Next" }));

  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Hatch");
  await expect.element(page.getByRole("textbox", { name: "Handle" })).toHaveValue("hatch");

  await userEvent.click(page.getByRole("button", { name: "Next" }));
  await userEvent.click(page.getByRole("button", { name: "Create bot" }));

  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      template: "hatch",
      handle: "hatch",
      bee: { archetype: "alchemist", wingTint: "mint" },
      preferredModelSelection: null,
    }),
  );
});

it("supports one-click Create Hatch now from Step 1 Starter Gallery", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  const onClose = vi.fn();
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="create"
      onClose={onClose}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Create Hatch now" }));

  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      template: "hatch",
      name: "Hatch",
      handle: "hatch",
      bee: { archetype: "alchemist", wingTint: "mint" },
    }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("customizes bee personality studio, auditions moods, and persists capabilities on create", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  const projectId = ProjectId.make("project:alpha");
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="create"
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[{ id: projectId, title: "Alpha Repo" }]}
      browserProfiles={[]}
      connectedApps={[
        { id: "linear", name: "Linear", status: "needs_config" },
        { id: "github", name: "GitHub", status: "connected" },
      ]}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: /^Inbox Assistant\b/ }));
  await userEvent.click(page.getByRole("button", { name: "Next" }));

  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Inbox Assistant");

  // Customize archetype, wing tint, hive cell color, and audition a Remotion mood
  await userEvent.click(page.getByRole("button", { name: "Queen" }));
  await userEvent.click(page.getByRole("button", { name: "Rose wings" }));
  await userEvent.click(page.getByRole("button", { name: "Honey hive cell" }));
  await userEvent.click(page.getByRole("button", { name: "Celebrate" }));
  await expect
    .element(page.getByRole("button", { name: "Celebrate" }))
    .toHaveAttribute("aria-pressed", "true");

  await userEvent.click(page.getByRole("button", { name: "Next" }));

  await userEvent.click(page.getByRole("checkbox", { name: "Alpha Repo" }));
  await userEvent.click(page.getByRole("checkbox", { name: /GitHub/ }));
  await userEvent.click(page.getByRole("button", { name: "Create bot" }));

  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "Inbox Assistant",
      handle: "inbox-assistant",
      defaultRuntimeMode: "approval-required",
      assignedProjectIds: [projectId],
      connectedAppIds: ["github"],
      avatar: expect.objectContaining({ color: "warning" }),
      bee: { archetype: "queen", wingTint: "rose" },
    }),
  );
});

it("blocks advancing past Identity & Bee when required fields are empty", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="create"
      initialStarter="custom"
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Next" }));
  await userEvent.click(page.getByRole("button", { name: "Next" }));

  await expect.element(page.getByText("Enter a name, a valid handle and an avatar.")).toBeVisible();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("saves an explicit factory grant on a bot from the Capabilities & Access tab", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="edit"
      initialBot={bot}
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );

  await userEvent.click(page.getByRole("tab", { name: /Capabilities & Access/ }));
  await userEvent.click(page.getByRole("checkbox", { name: /Can create bots/ }));
  await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ id: bot.id, canCreateBots: true }),
  );
});

it("omits unchanged rolePrompt and bee on edit and sends updates when changed", async () => {
  {
    const onSubmit = vi.fn<(input: BotCreateInput | BotUpdateInput) => Promise<void>>(() =>
      Promise.resolve(),
    );
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={bot}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    const nameInput = page.getByRole("textbox", { name: "Name", exact: true });
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Scout Renamed");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0]?.[0];
    expect(submitted).toEqual(expect.objectContaining({ id: bot.id, name: "Scout Renamed" }));
    expect(submitted).not.toHaveProperty("rolePrompt");
    expect(submitted).not.toHaveProperty("bee");
  }

  {
    const onSubmit = vi.fn<(input: BotCreateInput | BotUpdateInput) => Promise<void>>(() =>
      Promise.resolve(),
    );
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={bot}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    await userEvent.click(page.getByRole("tab", { name: "Instructions & Role" }));
    const roleInput = page.getByRole("textbox", { name: "Role", exact: true });
    await userEvent.clear(roleInput);
    await userEvent.type(roleInput, "Read and triage mentions.");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ id: bot.id, rolePrompt: "Read and triage mentions." }),
    );
  }
});

it("persists customized bee personality and clears bee with null when reset to Auto on edit", async () => {
  {
    const onSubmit = vi.fn(() => Promise.resolve());
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={bot}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    await userEvent.click(page.getByRole("button", { name: "Guard" }));
    await userEvent.click(page.getByRole("button", { name: "Violet wings" }));
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        id: bot.id,
        bee: { archetype: "guard", wingTint: "violet" },
      }),
    );
  }

  {
    const onSubmit = vi.fn(() => Promise.resolve());
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={botWithBee}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    await userEvent.click(page.getByRole("button", { name: "Reset to automatic bee" }));
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        id: botWithBee.id,
        bee: null,
      }),
    );
  }
});
