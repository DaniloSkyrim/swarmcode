import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botProjectChoices } from "./botProjectChoices";

const local = EnvironmentId.make("environment:local");
const remote = EnvironmentId.make("environment:remote");

describe("botProjectChoices", () => {
  it("offers only real projects on the bot's own server", () => {
    const projects = [
      { id: ProjectId.make("project:app"), title: "app", environmentId: local },
      {
        id: ProjectId.make("project:scratch"),
        title: "No project",
        environmentId: local,
        isScratch: true as const,
      },
      { id: ProjectId.make("project:elsewhere"), title: "elsewhere", environmentId: remote },
      {
        id: ProjectId.make("project:remote-scratch"),
        title: "No project",
        environmentId: remote,
        isScratch: true as const,
      },
    ];

    expect(botProjectChoices(projects, local)).toEqual([
      { id: ProjectId.make("project:app"), title: "app" },
    ]);
  });

  it("offers nothing before the bot's server is known", () => {
    expect(
      botProjectChoices(
        [{ id: ProjectId.make("project:app"), title: "app", environmentId: local }],
        null,
      ),
    ).toEqual([]);
  });
});
