import {
  resolveBrowserProfiles,
  type BotCreateInput,
  type BotUpdateInput,
  type ProjectId,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  botConnectedAppsCatalogAtom,
  useCreateBot,
  useCreateBrowserProfileForBot,
} from "../../state/bots";
import { useEnvironmentQuery } from "../../state/query";
import { BotEditorDialog } from "../bots/BotEditorDialog";
import { toastManager } from "../ui/toast";

export function SidebarBotEditor({
  open,
  onClose,
  projects,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
}) {
  const router = useRouter();
  const gt = useGT();
  const createBot = useCreateBot();
  const createBrowserProfileForBot = useCreateBrowserProfileForBot();
  const browserProfiles = useClientSettings((settings) =>
    resolveBrowserProfiles(settings.browserProfiles),
  );
  const botConnectedAppsQuery = useEnvironmentQuery(botConnectedAppsCatalogAtom);
  const botConnectedApps = botConnectedAppsQuery.data?.apps ?? [];
  return (
    <BotEditorDialog
      browserProfiles={browserProfiles}
      connectedApps={botConnectedApps.map((app) => ({
        id: app.id,
        name: app.name,
        description: app.description,
        status: app.status,
      }))}
      mode="create"
      onClose={onClose}
      onCreateBrowserProfile={createBrowserProfileForBot}
      onSubmit={(input: BotCreateInput | BotUpdateInput) => {
        if ("id" in input) return;
        void createBot(input).then((result) => {
          if (result._tag !== "Success") {
            if (result._tag === "Failure") {
              toastManager.add({
                type: "error",
                title: gt("Could not create bot"),
                description: thrownErrorMessage(squashAtomCommandFailure(result)),
              });
            }
            return;
          }
          const created = (result.value as { bot?: { id?: string } } | undefined)?.bot;
          if (created?.id !== undefined) {
            void router.navigate({ to: "/bots/$botId", params: { botId: created.id } });
          }
        });
      }}
      open={open}
      projects={projects.map((project) => ({ id: project.id, title: project.title }))}
    />
  );
}
