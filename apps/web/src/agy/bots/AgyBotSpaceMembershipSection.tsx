import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AgySpace, BotId, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, LayersIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useAgyBotsV2Available, useAgySpaces, useUpsertAgySpace } from "~/state/agyBotsV2";

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyBotSpaceMembershipSectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
}

export function AgyBotSpaceMembershipSection({
  environmentId,
  botId,
}: AgyBotSpaceMembershipSectionProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const available = useAgyBotsV2Available(environmentId);
  const spacesQuery = useAgySpaces(environmentId, { includeArchived: false });
  const upsertSpace = useUpsertAgySpace(environmentId);
  const [busySpaceId, setBusySpaceId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  if (!available || environmentId === null || botId === null) return null;

  const spaces = spacesQuery.data?.spaces ?? [];
  const memberCount = spaces.filter((space) => space.memberBotIds.includes(botId)).length;

  const toggleMembership = async (space: AgySpace) => {
    setBusySpaceId(space.id);
    setErrorText(null);
    const isMember = space.memberBotIds.includes(botId);
    const nextMembers = isMember
      ? space.memberBotIds.filter((id) => id !== botId)
      : [...space.memberBotIds, botId];

    const result = await upsertSpace.run({
      id: space.id,
      name: space.name,
      description: space.description,
      icon: space.icon,
      projectIds: [...space.projectIds],
      memberBotIds: nextMembers,
      sharedContext: space.sharedContext,
    });
    setBusySpaceId(null);
    if (result._tag === "Failure") {
      setErrorText(
        errorMessageOf(squashAtomCommandFailure(result), gt`Failed to update space membership.`),
      );
    }
  };

  return (
    <section className="space-y-2.5 rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold text-foreground">{gt`Shared Spaces`}</h3>
          <Badge variant="secondary" size="sm">
            {memberCount}
          </Badge>
        </div>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            void navigate({ to: "/spaces" });
          }}
        >
          {gt`Manage`}
          <ArrowUpRightIcon aria-hidden />
        </Button>
      </div>

      {errorText !== null ? (
        <Alert variant="error">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {spaces.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {gt`No Shared Spaces exist on this environment yet.`}
        </p>
      ) : (
        <div className="space-y-1.5">
          {spaces.map((space) => {
            const isMember = space.memberBotIds.includes(botId);
            const busy = busySpaceId === space.id;
            return (
              <div
                key={space.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">
                    {space.icon ? `${space.icon} ${space.name}` : space.name}
                  </p>
                  <p className="truncate text-2xs text-muted-foreground">
                    <T>
                      <Var>{space.memberBotIds.length}</Var> bots · <Var>{space.artifactCount}</Var>{" "}
                      files
                    </T>
                  </p>
                </div>
                <Button
                  size="xs"
                  variant={isMember ? "secondary" : "outline"}
                  disabled={busy || !upsertSpace.allowed}
                  onClick={() => {
                    void toggleMembership(space);
                  }}
                >
                  {isMember ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
                  {isMember ? gt`Leave` : gt`Join`}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
