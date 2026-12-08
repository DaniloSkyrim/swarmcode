import type {
  BotConnectedAppCatalogEntryContract,
  BotId,
  BotSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useBotConnectedAppsCatalog,
  useConfigureBotConnectedApp,
  useHasAgyBotsV2Capability,
  useSpaces,
  useTestBotConnectedApp,
  useUpdateBot,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, prompt, promptSecrets } from "../../../ui/uikit.ts";
import { ActionChip, InlineBanner, SectionCard, StatusPill } from "./NitroBotsUi.tsx";

export interface NitroBotAppsSpacesSectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly bot: BotSummary | null;
  readonly onOpenSpaces?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId?: BotId;
  }) => void;
}

export function NitroBotAppsSpacesSection(props: NitroBotAppsSpacesSectionProps) {
  const m = useMessages();
  const theme = useTheme();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);

  const appsQuery = useBotConnectedAppsCatalog(props.environmentId);
  const spacesQuery = useSpaces(props.environmentId, { botId: props.botId }, hasV2);
  const updateBot = useUpdateBot(props.environmentId);
  const configureApp = useConfigureBotConnectedApp(props.environmentId);
  const testApp = useTestBotConnectedApp(props.environmentId);

  const [busyAppId, setBusyAppId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const apps = appsQuery.data?.apps ?? [];
  const spaces = spacesQuery.data?.spaces ?? [];
  const assignedIds = new Set(props.bot?.connectedAppIds ?? []);

  const handleToggleAssigned = async (app: BotConnectedAppCatalogEntryContract) => {
    if (!props.bot || !updateBot.allowed || busyAppId !== null) return;
    setBusyAppId(app.id);
    setErrorBanner(null);
    const nextIds = assignedIds.has(app.id)
      ? props.bot.connectedAppIds.filter((id) => id !== app.id)
      : [...props.bot.connectedAppIds, app.id];
    const result = await updateBot.run({ id: props.botId, connectedAppIds: nextIds });
    setBusyAppId(null);
    const err = extractAgyCommandError(result);
    if (err !== null) setErrorBanner(err);
  };

  const handleConfigure = async (app: BotConnectedAppCatalogEntryContract) => {
    if (!configureApp.allowed || busyAppId !== null) return;
    const mcpUrl = await prompt({
      title: m(msg`Configure ${{ name: app.name }} MCP URL`),
      initialValue: app.configuredUrl ?? "",
      confirmText: m(msg("Next")),
    });
    if (mcpUrl === undefined) return;
    const secrets = await promptSecrets({
      title: m(msg`${{ name: app.name }} API Key`),
      message: m(msg("Leave blank to keep existing key or use unauthenticated MCP.")),
      fields: [
        {
          label: m(msg("API key")),
          placeholder: m(msg("API key or bearer token")),
          secure: true,
        },
      ],
      confirmText: m(msg("Save")),
    });
    if (secrets === undefined) return;
    const apiKey = secrets[0]?.trim() ?? "";
    setBusyAppId(app.id);
    setErrorBanner(null);
    const result = await configureApp.run({
      appId: app.id,
      ...(mcpUrl.trim().length > 0 ? { mcpUrl: mcpUrl.trim() } : {}),
      ...(apiKey.length > 0 ? { apiKey } : {}),
    });
    setBusyAppId(null);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setErrorBanner(err);
      return;
    }
    setStatusMessage(m(msg`Updated configuration for ${{ name: app.name }}.`));
  };

  const handleTest = async (app: BotConnectedAppCatalogEntryContract) => {
    if (!testApp.allowed || busyAppId !== null) return;
    setBusyAppId(app.id);
    setErrorBanner(null);
    setStatusMessage(null);
    const result = await testApp.run({ appId: app.id });
    setBusyAppId(null);
    if (result._tag === "Success") {
      if (result.value.ok) {
        setStatusMessage(
          m(
            msg`${{ name: app.name }} connected · ${{ tools: result.value.toolCount }} tools (${{ ms: Math.round(result.value.latencyMs) }}ms)`,
          ),
        );
      } else {
        alert(
          m(msg`${{ name: app.name }} test failed`),
          result.value.error ?? m(msg("Could not reach connected app.")),
        );
      }
      return;
    }
    setErrorBanner(extractAgyCommandError(result));
  };

  return (
    <View layout={{ gap: 12 }}>
      {errorBanner ? <InlineBanner tone="danger" message={errorBanner} /> : null}
      {statusMessage ? <InlineBanner tone="done" message={statusMessage} /> : null}

      <SectionCard
        title={m(msg("Connected apps"))}
        subtitle={m(
          msg("Enable MCP apps, configure credentials, and verify live tool connectivity."),
        )}
      >
        {appsQuery.isPending && apps.length === 0 ? (
          <ActivityIndicator />
        ) : apps.length === 0 ? (
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("No connected apps available on this machine."))}
          </Text>
        ) : (
          apps.map((app) => {
            const assigned = assignedIds.has(app.id);
            const busy = busyAppId === app.id;
            return (
              <View
                key={app.id}
                layout={{
                  gap: 8,
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 10,
                  paddingBottom: 10,
                  borderWidth: 1,
                }}
                style={{
                  background: theme.card,
                  borderColor: assigned ? theme.primary : theme.borderSubtle,
                  cornerRadius: 14,
                }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                      {app.name}
                    </Text>
                    <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                      {app.description}
                    </Text>
                  </View>
                  <StatusPill
                    label={
                      app.status === "connected"
                        ? m(msg("Connected"))
                        : app.status === "needs_config"
                          ? m(msg("Needs setup"))
                          : m(msg("Available"))
                    }
                    tone={
                      app.status === "connected"
                        ? "done"
                        : app.status === "needs_config"
                          ? "warning"
                          : "muted"
                    }
                  />
                </View>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <ActionChip
                    label={assigned ? m(msg("Assigned")) : m(msg("Assign to bot"))}
                    icon={assigned ? "checkmark.circle" : "plus"}
                    selected={assigned}
                    disabled={busy || !updateBot.allowed}
                    onPress={() => void handleToggleAssigned(app)}
                  />
                  <ActionChip
                    label={m(msg("Configure"))}
                    icon="key"
                    disabled={busy || !configureApp.allowed}
                    onPress={() => void handleConfigure(app)}
                  />
                  <ActionChip
                    label={busy ? m(msg("Testing...")) : m(msg("Test"))}
                    icon="cable.connector"
                    disabled={busy || !testApp.allowed}
                    onPress={() => void handleTest(app)}
                  />
                </View>
              </View>
            );
          })
        )}
      </SectionCard>

      {hasV2 ? (
        <SectionCard
          title={m(msg`Shared Spaces (${{ count: spaces.length }})`)}
          subtitle={m(msg("Collaborate across bots with shared context and artifacts."))}
          trailing={
            props.onOpenSpaces ? (
              <ActionChip
                label={m(msg("Open Spaces"))}
                icon="square.3.layers.3d"
                onPress={() =>
                  props.onOpenSpaces?.({
                    environmentId: props.environmentId,
                    botId: props.botId,
                  })
                }
              />
            ) : undefined
          }
        >
          {spaces.length === 0 ? (
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("This bot is not assigned to any shared Space yet."))}
            </Text>
          ) : (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {spaces.map((space) => (
                <ActionChip
                  key={space.id}
                  label={`${space.name} (${space.artifactCount})`}
                  icon="folder"
                  onPress={() =>
                    props.onOpenSpaces?.({
                      environmentId: props.environmentId,
                      botId: props.botId,
                    })
                  }
                />
              ))}
            </View>
          )}
        </SectionCard>
      ) : null}
    </View>
  );
}
