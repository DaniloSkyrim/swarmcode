import type {
  BotConnectedAppAuthHeaderContract,
  BotConnectedAppConfigureInput,
  BotConnectedAppScopeContract,
  BotConnectedAppSetupRecipeContract,
  BotConnectedAppStatusContract,
  BotConnectedAppTestInput,
  BotConnectedAppTestResult,
  BotSummary,
  ProjectId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import {
  Blocks,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Cpu,
  FolderGit2,
  Github,
  Mail,
  MessagesSquare,
  Notebook,
  Pencil,
  Plug,
  Plus,
  Settings2,
  ShieldCheck,
  SquareKanban,
  X,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

import { BOT_RUNTIME_MODE_LABELS } from "./botRuntimeModes";
import type {
  BotConnectedAppItem,
  BotWorkspaceActionResult,
  BotWorkspaceProject,
} from "./BotWorkspaceRightPanel";

export interface BotEcosystemTabProps {
  readonly bot: BotSummary;
  readonly projects: readonly BotWorkspaceProject[];
  readonly connectedApps: readonly BotConnectedAppItem[];
  readonly loading?: boolean | undefined;
  readonly onToggleProject?:
    | ((projectId: ProjectId, assigned: boolean) => BotWorkspaceActionResult)
    | undefined;
  /** The model and effort picker for the bot's own model. */
  readonly preferredModelPicker?: ReactNode | undefined;
  readonly onAddSkill?: ((name: string) => BotWorkspaceActionResult) | undefined;
  readonly onRemoveSkill?: ((name: string) => BotWorkspaceActionResult) | undefined;
  readonly onSetConnectedAppGranted?:
    | ((appId: string, granted: boolean) => BotWorkspaceActionResult)
    | undefined;
  readonly onSetConnectedAppScope?:
    | ((appId: string, scope: BotConnectedAppScopeContract) => BotWorkspaceActionResult)
    | undefined;
  readonly onConfigureApp?:
    | ((input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult)
    | undefined;
  readonly onTestApp?:
    | ((input: BotConnectedAppTestInput) => Promise<BotConnectedAppTestResult>)
    | undefined;
  readonly onOpenIntegrationsSettings?: (() => void) | undefined;
  readonly onEditBot?: (() => void) | undefined;
}

const APP_STATUS_LABELS: Record<BotConnectedAppStatusContract, string> = {
  connected: msg("Connected"),
  available: msg("Available"),
  needs_config: msg("Needs setup"),
};

const APP_SCOPE_LABELS: Record<BotConnectedAppScopeContract, string | Msg> = {
  read: msg({ context: "connected app scope" })`Read-only`,
  write: msg({ context: "connected app scope" })`Read and write`,
};

function ConnectedAppIcon({ icon }: { readonly icon: string | null | undefined }) {
  switch (icon) {
    case "blocks":
      return <Blocks aria-hidden className="size-4" />;
    case "calendar-days":
      return <CalendarDays aria-hidden className="size-4" />;
    case "github":
      return <Github aria-hidden className="size-4" />;
    case "mail":
      return <Mail aria-hidden className="size-4" />;
    case "messages-square":
      return <MessagesSquare aria-hidden className="size-4" />;
    case "notebook":
      return <Notebook aria-hidden className="size-4" />;
    case "playbooks":
      return <BookOpen aria-hidden className="size-4" />;
    case "settings":
      return <Settings2 aria-hidden className="size-4" />;
    case "square-kanban":
      return <SquareKanban aria-hidden className="size-4" />;
    default:
      return <Plug aria-hidden className="size-4" />;
  }
}

function statusVariant(status: BotConnectedAppStatusContract) {
  if (status === "connected") return "success" as const;
  if (status === "available") return "info" as const;
  return "warning" as const;
}

function scopeVariant(scope: BotConnectedAppScopeContract) {
  return scope === "write" ? ("warning" as const) : ("outline" as const);
}

export function buildConnectedAppSetupSnippet(
  setup: BotConnectedAppSetupRecipeContract,
): string | null {
  const sections: string[] = [];
  if (setup.mcpServer) {
    const headers = Object.fromEntries(
      setup.mcpServer.headers.map((header) => [header.name, `\${${header.valueFromEnvVar}}`]),
    );
    sections.push(
      [
        "# MCP server JSON",
        JSON.stringify(
          {
            mcpServers: {
              [setup.mcpServer.name]: {
                transport: setup.mcpServer.transport,
                url: setup.mcpServer.url,
                ...(setup.mcpServer.headers.length > 0 ? { headers } : {}),
              },
            },
          },
          null,
          2,
        ),
      ].join("\n"),
    );
  }
  if (setup.envVars.length > 0) {
    sections.push(
      [
        "# Environment variables",
        ...setup.envVars.flatMap((envVar) => [
          `# ${envVar.required ? "required" : "optional"}${envVar.secret ? " secret" : ""}: ${envVar.description}`,
          `${envVar.name}=`,
        ]),
      ].join("\n"),
    );
  }
  return sections.length > 0 ? sections.join("\n\n") : null;
}

export function BotConnectedAppSetupActions({
  setup,
  onOpenIntegrationsSettings,
}: {
  readonly setup: BotConnectedAppSetupRecipeContract;
  readonly onOpenIntegrationsSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const snippet = buildConnectedAppSetupSnippet(setup);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "connected app setup snippet",
      unavailableMessage: msg(
        "Clipboard API is unavailable while copying the connected app setup snippet.",
      ),
      failureMessage: msg("Failed to copy the connected app setup snippet to the clipboard."),
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy setup snippet`,
        description: error.message,
      });
    },
  });

  return (
    <>
      <Button
        disabled={snippet === null}
        onClick={() => {
          if (snippet !== null) copyToClipboard(snippet);
        }}
        size="xs"
        variant="outline"
      >
        {isCopied ? <Check /> : <Copy />}
        {isCopied ? gt`Copied` : gt`Copy setup snippet`}
      </Button>
      <Button
        disabled={!onOpenIntegrationsSettings}
        onClick={() => onOpenIntegrationsSettings?.()}
        size="xs"
        variant="outline"
      >
        <Settings2 aria-hidden />
        <T>Open settings</T>
      </Button>
    </>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildBotConnectedAppQuickConnectInput({
  appId,
  mcpUrl,
  apiKey,
  authHeader,
}: {
  readonly appId: string;
  readonly mcpUrl: string;
  readonly apiKey: string;
  readonly authHeader?: BotConnectedAppAuthHeaderContract | undefined;
}): BotConnectedAppConfigureInput {
  const url = mcpUrl.trim();
  const secret = apiKey.trim();
  return {
    appId,
    ...(url.length === 0 ? {} : { mcpUrl: url }),
    ...(secret.length === 0 ? {} : { apiKey: secret }),
    ...(authHeader === undefined ? {} : { authHeader }),
  };
}

export function botConnectedAppQuickConnectAction({
  action,
  appId,
  mcpUrl,
  apiKey,
  authHeader,
  onConfigureApp,
}: {
  readonly action: "save" | "disconnect";
  readonly appId: string;
  readonly mcpUrl: string;
  readonly apiKey: string;
  readonly authHeader?: BotConnectedAppAuthHeaderContract | undefined;
  readonly onConfigureApp?:
    | ((input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult)
    | undefined;
}): BotWorkspaceActionResult {
  if (!onConfigureApp) return;
  return onConfigureApp(
    action === "disconnect"
      ? { appId, clear: true }
      : buildBotConnectedAppQuickConnectInput({ appId, mcpUrl, apiKey, authHeader }),
  );
}

export function BotConnectedAppQuickConnectForm({
  app,
  onConfigureApp,
  onTestApp,
}: {
  readonly app: BotConnectedAppItem;
  readonly onConfigureApp?:
    | ((input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult)
    | undefined;
  readonly onTestApp?:
    | ((input: BotConnectedAppTestInput) => Promise<BotConnectedAppTestResult>)
    | undefined;
}) {
  const gt = useGT();
  const [mcpUrl, setMcpUrl] = useState(app.configuredUrl ?? app.setup?.mcpServer?.url ?? "");
  const [apiKey, setApiKey] = useState("");
  const [authHeader, setAuthHeader] = useState<BotConnectedAppAuthHeaderContract>(
    app.authHeader ?? (app.id === "composio" ? "x-consumer-api-key" : "authorization"),
  );
  const [pendingAction, setPendingAction] = useState<"save" | "disconnect" | "test" | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<BotConnectedAppTestResult | null>(null);
  const connected = app.status === "connected";
  const endpointPlaceholder =
    app.configuredUrl ?? app.setup?.mcpServer?.url ?? "https://example.com/mcp";

  const run = (action: "save" | "disconnect") => {
    if (!onConfigureApp || pendingAction !== null) return;
    setPendingAction(action);
    setLocalError(null);
    setTestResult(null);
    void Promise.resolve(
      botConnectedAppQuickConnectAction({
        action,
        appId: app.id,
        mcpUrl,
        apiKey,
        authHeader,
        onConfigureApp,
      }),
    )
      .then(() => {
        if (action === "save") setApiKey("");
      })
      .catch((error: unknown) => {
        setLocalError(errorMessage(error));
      })
      .finally(() => {
        setPendingAction(null);
      });
  };

  const runTest = () => {
    if (!onTestApp || pendingAction !== null) return;
    setPendingAction("test");
    setLocalError(null);
    setTestResult(null);
    const url = mcpUrl.trim();
    const secret = apiKey.trim();
    void onTestApp({
      appId: app.id,
      ...(url.length === 0 ? {} : { mcpUrl: url }),
      ...(secret.length === 0 ? {} : { apiKey: secret }),
      authHeader,
    })
      .then((result) => {
        setTestResult(result);
      })
      .catch((error: unknown) => {
        setLocalError(errorMessage(error));
      })
      .finally(() => {
        setPendingAction(null);
      });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    run("save");
  };

  const disconnect = () => {
    run("disconnect");
  };

  return (
    <div className="mt-3 rounded-md border border-border px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">
          <T>Connect</T>
        </p>
        {connected ? (
          <Badge size="sm" variant="success">
            <T>Connected</T>
          </Badge>
        ) : null}
      </div>
      <form className="mt-2 space-y-2" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor={`connected-app-url-${app.id}`}>
            <T>MCP endpoint URL</T>
          </Label>
          <Input
            disabled={!onConfigureApp || pendingAction !== null}
            font="mono"
            id={`connected-app-url-${app.id}`}
            inputMode="url"
            onChange={(event) => setMcpUrl(event.target.value)}
            placeholder={endpointPlaceholder}
            size="sm"
            value={mcpUrl}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`connected-app-auth-header-${app.id}`}>
            <T>Auth header</T>
          </Label>
          <Select
            disabled={!onConfigureApp || pendingAction !== null}
            onValueChange={(value) => {
              if (value === "authorization" || value === "x-consumer-api-key") {
                setAuthHeader(value);
              }
            }}
            value={authHeader}
          >
            <SelectTrigger id={`connected-app-auth-header-${app.id}`} size="sm">
              <SelectValue>
                {authHeader === "x-consumer-api-key"
                  ? // oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name and provider name stay English
                    "x-consumer-api-key (Composio)"
                  : // oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name stays English
                    "Authorization: Bearer"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name stays English */}
              <SelectItem value="authorization">Authorization: Bearer</SelectItem>
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name and provider name stay English */}
              <SelectItem value="x-consumer-api-key">x-consumer-api-key (Composio)</SelectItem>
            </SelectPopup>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`connected-app-key-${app.id}`}>
            <T>API key or token</T>
          </Label>
          <Input
            autoComplete="off"
            disabled={!onConfigureApp || pendingAction !== null}
            font="mono"
            id={`connected-app-key-${app.id}`}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={gt`Paste a new key or token`}
            size="sm"
            spellCheck={false}
            type="password"
            value={apiKey}
          />
          <p className="text-xs text-muted-foreground">
            <T>Stored in the server's secret store and never shown again.</T>
          </p>
        </div>
        {localError ? (
          <Alert variant="error">
            <AlertDescription>{localError}</AlertDescription>
          </Alert>
        ) : null}
        {testResult ? (
          <Alert variant={testResult.ok ? "success" : "error"}>
            <AlertDescription>
              {testResult.ok
                ? gt`Connected (${{ total: testResult.toolCount }} tools, ${{ readOnly: testResult.readOnlyCount }} read-only, ${{ latency: Math.round(testResult.latencyMs) }}ms)`
                : (testResult.error ?? gt`Connection test failed.`)}
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              !onConfigureApp ||
              pendingAction !== null ||
              (mcpUrl.trim().length === 0 && apiKey.trim().length === 0)
            }
            size="xs"
            type="submit"
          >
            {pendingAction === "save" ? gt`Saving…` : gt`Save connection`}
          </Button>
          {onTestApp ? (
            <Button
              disabled={pendingAction !== null || (!connected && mcpUrl.trim().length === 0)}
              onClick={runTest}
              size="xs"
              type="button"
              variant="outline"
            >
              {pendingAction === "test" ? gt`Testing…` : gt`Test connection`}
            </Button>
          ) : null}
          {connected ? (
            <Button
              disabled={!onConfigureApp || pendingAction !== null}
              onClick={disconnect}
              size="xs"
              type="button"
              variant="outline"
            >
              {pendingAction === "disconnect" ? gt`Disconnecting…` : gt`Disconnect`}
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

function EcosystemSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-28 w-full" shape="card" />
      <Skeleton className="h-28 w-full" shape="card" />
      <Skeleton className="h-40 w-full" shape="card" />
    </div>
  );
}

function connectedAppSortRank(status: BotConnectedAppStatusContract): number {
  if (status === "needs_config") return 0;
  if (status === "connected") return 1;
  return 2;
}

function ConnectedAppCard({
  app,
  botHandle,
  granted,
  scope,
  setupOpen,
  onToggleSetup,
  onSetConnectedAppGranted,
  onSetConnectedAppScope,
  onConfigureApp,
  onTestApp,
  onOpenIntegrationsSettings,
}: {
  readonly app: BotConnectedAppItem;
  readonly botHandle: string;
  readonly granted: boolean;
  readonly scope: BotConnectedAppScopeContract;
  readonly setupOpen: boolean;
  readonly onToggleSetup: () => void;
  readonly onSetConnectedAppGranted?:
    | ((appId: string, granted: boolean) => BotWorkspaceActionResult)
    | undefined;
  readonly onSetConnectedAppScope?:
    | ((appId: string, scope: BotConnectedAppScopeContract) => BotWorkspaceActionResult)
    | undefined;
  readonly onConfigureApp?:
    | ((input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult)
    | undefined;
  readonly onTestApp?:
    | ((input: BotConnectedAppTestInput) => Promise<BotConnectedAppTestResult>)
    | undefined;
  readonly onOpenIntegrationsSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();

  const changeScope = (nextScope: BotConnectedAppScopeContract) => {
    if (!onSetConnectedAppScope || nextScope === scope) return;
    if (nextScope === "write") {
      const confirmation = requestConfirmDialog(
        gt`Allow @${{ handle: botHandle }} write access to ${{ name: app.name }}?\nWrite scope lets this bot invoke non-read-only tools in ${{ name: app.name }}. Outbound or externally visible actions still require your confirmation.`,
        { variant: "destructive" },
      );
      if (!confirmation) return;
      void confirmation.then((confirmed) => {
        if (confirmed) void onSetConnectedAppScope(app.id, "write");
      });
      return;
    }
    void onSetConnectedAppScope(app.id, "read");
  };

  return (
    <article className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-start gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
          <ConnectedAppIcon icon={app.icon} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h4 className="min-w-0 truncate text-sm font-medium text-foreground">{app.name}</h4>
            <Badge size="sm" variant={statusVariant(app.status)}>
              {messages(APP_STATUS_LABELS[app.status])}
            </Badge>
            <Badge size="sm" variant={scopeVariant(scope)}>
              {messages(APP_SCOPE_LABELS[scope])}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{app.description}</p>
        </div>
        <Switch
          aria-label={gt`Grant ${{ name: app.name }} to this bot`}
          checked={granted}
          disabled={!onSetConnectedAppGranted}
          onCheckedChange={(checked) => void onSetConnectedAppGranted?.(app.id, Boolean(checked))}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {granted ? (
            app.status === "needs_config" ? (
              <span className="inline-flex items-center gap-1 text-warning-foreground">
                <CircleAlert aria-hidden className="size-3.5 text-warning" />
                <T>Granted to this bot, but host setup is still needed</T>
              </span>
            ) : (
              <T>Granted to this bot</T>
            )
          ) : (
            <T>Not granted</T>
          )}
          {granted && onSetConnectedAppScope ? (
            <Button
              onClick={() => changeScope(scope === "write" ? "read" : "write")}
              size="xs"
              type="button"
              variant={scope === "write" ? "outline" : "ghost"}
            >
              {scope === "write" ? <T>Switch to read-only</T> : <T>Allow write</T>}
            </Button>
          ) : null}
        </div>
        {app.setup ? (
          <Button aria-expanded={setupOpen} onClick={onToggleSetup} size="xs" variant="outline">
            <ChevronDown className={cn(setupOpen && "rotate-180")} />
            <T>Setup</T>
          </Button>
        ) : null}
      </div>
      {app.setup && setupOpen ? (
        <div className="mt-3 rounded-lg border border-border bg-background p-3">
          <p className="text-sm font-medium text-foreground">{app.setup.summary}</p>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
            {app.setup.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {app.setup.envVars.length > 0 ? (
            <div className="mt-3 space-y-2">
              <p className="text-xs font-medium text-foreground">
                <T>Required environment</T>
              </p>
              {app.setup.envVars.map((envVar) => (
                <div className="rounded-md border border-border px-2.5 py-2" key={envVar.name}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="text-xs text-foreground">{envVar.name}</code>
                    {envVar.required ? (
                      <Badge size="sm" variant="warning">
                        <T>required</T>
                      </Badge>
                    ) : (
                      <Badge size="sm" variant="outline">
                        <T>optional</T>
                      </Badge>
                    )}
                    {envVar.secret ? (
                      <Badge size="sm" variant="info">
                        <T>secret</T>
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{envVar.description}</p>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                <T>Secret values stay in the host environment and are never shown here.</T>
              </p>
            </div>
          ) : null}
          {app.setup.settingsPath ? (
            <p className="mt-3 text-xs text-muted-foreground">
              <T>Settings path</T> <code>{app.setup.settingsPath}</code>
            </p>
          ) : null}
          {app.setup.mcpServer ? (
            <div className="mt-3 rounded-md border border-border px-2.5 py-2">
              <p className="text-xs font-medium text-foreground">
                <T>MCP server recipe</T>
              </p>
              <div className="mt-1 space-y-1 text-xs text-muted-foreground">
                <p>
                  <T>Name</T> <code>{app.setup.mcpServer.name}</code>
                </p>
                <p>
                  <T>Transport</T> <code>{app.setup.mcpServer.transport}</code>
                </p>
                <p className="break-all">
                  <T>URL</T> <code>{app.setup.mcpServer.url}</code>
                </p>
                {app.setup.mcpServer.headers.map((header) => (
                  <p key={header.name}>
                    <T>Header</T> <code>{header.name}</code> <T>from</T>{" "}
                    <code>{header.valueFromEnvVar}</code>
                  </p>
                ))}
              </div>
            </div>
          ) : null}
          <BotConnectedAppQuickConnectForm
            app={app}
            key={`${app.id}-quick-connect`}
            onConfigureApp={onConfigureApp}
            onTestApp={onTestApp}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <BotConnectedAppSetupActions
              onOpenIntegrationsSettings={onOpenIntegrationsSettings}
              setup={app.setup}
            />
            {app.setup.docsUrl ? (
              <Button
                render={<a href={app.setup.docsUrl} rel="noreferrer noopener" target="_blank" />}
                size="xs"
                variant="outline"
              >
                <T>Open setup docs</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

export function BotEcosystemTab(props: BotEcosystemTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const [skillName, setSkillName] = useState("");
  const [skillsExpanded, setSkillsExpanded] = useState(props.bot.skillNames.length > 0);
  const [openSetupAppId, setOpenSetupAppId] = useState<string | null>(null);

  const addSkill = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = skillName.trim();
    if (name.length === 0) return;
    void props.onAddSkill?.(name);
    setSkillName("");
  };

  if (props.loading) return <EcosystemSkeleton />;

  const grantedAppIds = new Set(props.bot.connectedAppIds);
  const grantedApps = props.connectedApps
    .filter((app) => grantedAppIds.has(app.id))
    .toSorted(
      (left, right) =>
        connectedAppSortRank(left.status) - connectedAppSortRank(right.status) ||
        left.name.localeCompare(right.name),
    );
  const readyToGrantApps = props.connectedApps.filter(
    (app) => !grantedAppIds.has(app.id) && app.status !== "needs_config",
  );
  const needsSetupApps = props.connectedApps.filter(
    (app) => !grantedAppIds.has(app.id) && app.status === "needs_config",
  );
  const grantedNeedsSetupCount = grantedApps.filter((app) => app.status === "needs_config").length;
  const grantedReadyCount = grantedApps.length - grantedNeedsSetupCount;
  const runtimeModeLabel =
    props.bot.defaultRuntimeMode !== null
      ? messages(BOT_RUNTIME_MODE_LABELS[props.bot.defaultRuntimeMode])
      : gt`Workspace default`;

  const renderAppGroup = (heading: string, apps: readonly BotConnectedAppItem[]) => {
    if (apps.length === 0) return null;
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">{heading}</h4>
          <Badge size="sm" variant="outline">
            {apps.length}
          </Badge>
        </div>
        <div className="space-y-2">
          {apps.map((app) => (
            <ConnectedAppCard
              app={app}
              botHandle={props.bot.handle}
              granted={grantedAppIds.has(app.id)}
              key={app.id}
              onConfigureApp={props.onConfigureApp}
              onOpenIntegrationsSettings={props.onOpenIntegrationsSettings}
              onSetConnectedAppGranted={props.onSetConnectedAppGranted}
              onSetConnectedAppScope={props.onSetConnectedAppScope}
              onTestApp={props.onTestApp}
              onToggleSetup={() => setOpenSetupAppId(openSetupAppId === app.id ? null : app.id)}
              scope={props.bot.connectedAppScopes?.[app.id] ?? app.defaultScope}
              setupOpen={openSetupAppId === app.id}
            />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-border bg-card px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FolderGit2 aria-hidden className="size-3.5" />
            <T>Project scope</T>
          </p>
          <p className="mt-1 text-sm font-medium text-foreground">
            {props.bot.assignedProjectIds.length === 0
              ? gt`All projects`
              : gt`${plural({ count: props.bot.assignedProjectIds.length }, { one: part`${{ count: props.bot.assignedProjectIds.length }} project`, other: part`${{ count: props.bot.assignedProjectIds.length }} projects` })}`}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-card px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck aria-hidden className="size-3.5" />
            <T>Runtime mode</T>
          </p>
          <p className="mt-1 truncate text-sm font-medium text-foreground">{runtimeModeLabel}</p>
        </div>
        <div className="rounded-lg border border-border bg-card px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Plug aria-hidden className="size-3.5" />
            <T>Connected apps</T>
          </p>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="text-sm font-medium text-foreground">
              {gt`${{ count: grantedApps.length }} granted`}
            </span>
            {grantedNeedsSetupCount > 0 ? (
              <Badge size="sm" variant="warning">
                {gt`${{ count: grantedNeedsSetupCount }} need setup`}
              </Badge>
            ) : null}
          </div>
        </div>
      </div>

      <section className="rounded-lg border border-border bg-card p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <FolderGit2 aria-hidden className="size-4 text-muted-foreground" />
              <T>Access &amp; Projects</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Where this bot can work. With none chosen, it can work in any project.</T>
            </p>
          </div>
          <Badge size="sm" variant="outline">
            {props.bot.assignedProjectIds.length === 0
              ? gt`All`
              : props.bot.assignedProjectIds.length}
          </Badge>
        </div>
        <div className="mt-3 space-y-1.5">
          {props.projects.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center">
              <p className="text-sm text-muted-foreground">
                <T>No projects are available on this machine.</T>
              </p>
            </div>
          ) : (
            props.projects.map((project) => {
              const assigned = props.bot.assignedProjectIds.includes(project.id);
              return (
                <label
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors",
                    assigned
                      ? "border-border bg-accent/50"
                      : "border-transparent hover:bg-accent/50",
                  )}
                  key={project.id}
                >
                  <Checkbox
                    aria-label={gt`Assign ${{ title: project.title }}`}
                    checked={assigned}
                    onCheckedChange={(checked) =>
                      void props.onToggleProject?.(project.id, Boolean(checked))
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {project.title}
                    </span>
                    {project.environmentLabel || project.path ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {project.environmentLabel ?? project.path}
                      </span>
                    ) : null}
                  </span>
                  {assigned ? (
                    <Badge size="sm" variant="success">
                      <T>Assigned</T>
                    </Badge>
                  ) : null}
                </label>
              );
            })
          )}
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <Cpu aria-hidden className="size-4 text-muted-foreground" />
              <T>Model &amp; Runtime</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Used for the work, playbooks, and schedules this bot starts.</T>
            </p>
          </div>
          {props.onEditBot ? (
            <Button onClick={props.onEditBot} size="xs" variant="outline">
              <Pencil aria-hidden />
              <T>Edit bot</T>
            </Button>
          ) : null}
        </div>
        <div className="mt-3 space-y-3">
          <div className="space-y-1.5">
            <Label>
              <T>Model</T>
            </Label>
            {props.preferredModelPicker}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div>
              <p className="text-xs font-medium text-foreground">
                <T>Default runtime mode</T>
              </p>
              <p className="text-xs text-muted-foreground">
                <T>Applied when this bot launches new threads or scheduled runs.</T>
              </p>
            </div>
            <Badge size="sm" variant="secondary">
              {runtimeModeLabel}
            </Badge>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Plug aria-hidden className="size-4 text-muted-foreground" />
                <T>Connected apps</T>
              </h3>
              {grantedReadyCount > 0 ? (
                <Badge size="sm" variant="success">
                  {gt`${{ count: grantedReadyCount }} active`}
                </Badge>
              ) : null}
              {grantedNeedsSetupCount > 0 ? (
                <Badge size="sm" variant="warning">
                  {gt`${{ count: grantedNeedsSetupCount }} need setup`}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>
                Access is off by default. Grant only the apps this bot needs, with the narrowest
                useful scope.
              </T>
            </p>
          </div>
          {props.onOpenIntegrationsSettings ? (
            <Button onClick={props.onOpenIntegrationsSettings} size="xs" variant="outline">
              <Settings2 aria-hidden />
              <T>Integrations settings</T>
            </Button>
          ) : null}
        </div>

        {grantedNeedsSetupCount > 0 ? (
          <Alert variant="warning">
            <CircleAlert aria-hidden />
            <AlertDescription>
              <T>
                One or more granted apps still need host credentials. Open Setup on each app below
                to connect it.
              </T>
            </AlertDescription>
          </Alert>
        ) : null}

        {props.connectedApps.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center">
            <Plug className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              <T>No connected apps found</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Configured app connectors and discovered MCP servers will appear here.</T>
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {renderAppGroup(gt`Granted to this bot`, grantedApps)}
            {renderAppGroup(gt`Ready to grant`, readyToGrantApps)}
            {renderAppGroup(gt`Needs host setup`, needsSetupApps)}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                <T>Skills &amp; references</T>
              </h3>
              <Badge size="sm" variant="outline">
                {props.bot.skillNames.length}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>
                Names for reference only. Swarmcode does not load these skills for the bot; put
                anything it must follow in its role or a playbook.
              </T>
            </p>
          </div>
          <Button
            aria-expanded={skillsExpanded}
            onClick={() => setSkillsExpanded((current) => !current)}
            size="xs"
            variant="ghost"
          >
            <ChevronDown className={cn(skillsExpanded && "rotate-180")} />
            {skillsExpanded ? <T>Hide</T> : <T>Show</T>}
          </Button>
        </div>
        {skillsExpanded ? (
          <div className="mt-3 space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap gap-1.5">
              {props.bot.skillNames.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No skills assigned.</T>
                </p>
              ) : (
                props.bot.skillNames.map((skill) => (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-background py-1 pl-2.5 pr-1 text-sm text-foreground"
                    key={skill}
                  >
                    {skill}
                    <Button
                      aria-label={gt`Remove skill ${{ name: skill }}`}
                      disabled={!props.onRemoveSkill}
                      onClick={() => void props.onRemoveSkill?.(skill)}
                      size="icon-micro"
                      variant="ghost-muted"
                    >
                      <X />
                    </Button>
                  </span>
                ))
              )}
            </div>
            <form className="flex gap-2" onSubmit={addSkill}>
              <Input
                aria-label={gt`Skill name`}
                onChange={(event) => setSkillName(event.target.value)}
                placeholder={gt`code-review`}
                value={skillName}
              />
              <Button
                disabled={skillName.trim().length === 0 || !props.onAddSkill}
                size="sm"
                type="submit"
                variant="outline"
              >
                <Plus />
                <T>Add skill</T>
              </Button>
            </form>
          </div>
        ) : null}
      </section>
    </div>
  );
}
