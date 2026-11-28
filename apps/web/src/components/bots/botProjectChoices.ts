import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

export interface BotProjectChoice {
  readonly id: ProjectId;
  readonly title: string;
}

/**
 * The projects a bot can be assigned or start work in: the real projects on the bot's own
 * server. The built-in "No project" scratch home is not one, and neither is another machine's.
 */
export function botProjectChoices(
  projects: ReadonlyArray<Pick<EnvironmentProject, "id" | "title" | "environmentId" | "isScratch">>,
  environmentId: EnvironmentId | null,
): BotProjectChoice[] {
  return projects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .map((project) => ({ id: project.id, title: project.title }));
}
