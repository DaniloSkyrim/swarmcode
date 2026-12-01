import type {
  BotBeeArchetype,
  BotPlaybook,
  BotSummary,
  BotTemplate,
  ModelSelection,
  RuntimeMode,
} from "@t3tools/contracts";
import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRight,
  BookOpen,
  Cpu,
  FolderGit2,
  Globe2,
  MessageSquarePlus,
  Play,
  Plug,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import { BOT_RUNTIME_MODE_LABELS } from "./botRuntimeModes";
import { BOT_BEE_ARCHETYPE_LABELS, compactModelLabel } from "./BotWorkspaceHeader";
import type { BotConnectedAppItem, BotWorkspaceProject } from "./BotWorkspaceRightPanel";

export interface BotStarterPrompt {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly prompt: string;
}

const ARCHETYPE_TAGLINES: Readonly<Record<BotBeeArchetype, string>> = {
  worker: msg("Ready to build, refactor, and ship changes across your repositories.", {
    $context: "bot empty hero tagline",
  }),
  scout: msg("Ready to explore codebases, verify browser flows, and surface edge cases.", {
    $context: "bot empty hero tagline",
  }),
  queen: msg("Ready to coordinate plans, break down work, and delegate across your hive.", {
    $context: "bot empty hero tagline",
  }),
  guard: msg("Ready to review changes, check safety boundaries, and audit regressions.", {
    $context: "bot empty hero tagline",
  }),
  alchemist: msg("Ready to design new bots, experiment with workflows, and refine your fleet.", {
    $context: "bot empty hero tagline",
  }),
  pollinator: msg("Ready to triage updates, coordinate handoffs, and keep projects moving.", {
    $context: "bot empty hero tagline",
  }),
};

const HATCH_STARTERS: ReadonlyArray<BotStarterPrompt> = [
  {
    id: "hatch-design-bot",
    label: msg("Design a specialist bot", { $context: "bot starter prompt" }),
    description: msg("Walk through a role, tools, and safe defaults for a new bot.", {
      $context: "bot starter prompt description",
    }),
    prompt: "Help me design a new specialist bot for my workflow. Ask a few quick questions first.",
  },
  {
    id: "hatch-friction-scan",
    label: msg("Scan for workflow friction", { $context: "bot starter prompt" }),
    description: msg("Find repetitive tasks we can turn into playbooks or schedules.", {
      $context: "bot starter prompt description",
    }),
    prompt:
      "Run a quick friction scan on my current projects and suggest high-leverage bots or playbooks.",
  },
  {
    id: "hatch-audit-fleet",
    label: msg("Review my bot setup", { $context: "bot starter prompt" }),
    description: msg("Check roles, memory, and tool bindings for gaps.", {
      $context: "bot starter prompt description",
    }),
    prompt:
      "Review our current bot roster and suggest improvements to roles, schedules, or playbooks.",
  },
];

const ARCHETYPE_STARTERS: Readonly<Record<BotBeeArchetype, ReadonlyArray<BotStarterPrompt>>> = {
  worker: [
    {
      id: "worker-status",
      label: msg("Inspect recent changes", { $context: "bot starter prompt" }),
      description: msg("Summarize active branches, recent commits, and open work.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Inspect the current repository state and summarize recent changes and any pending issues.",
    },
    {
      id: "worker-fix",
      label: msg("Triage a bug or failing check", { $context: "bot starter prompt" }),
      description: msg("Locate root causes and propose a clean, tested fix.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Check for any failing tests or type errors and outline the fastest clean fix.",
    },
    {
      id: "worker-plan",
      label: msg("Plan a feature implementation", { $context: "bot starter prompt" }),
      description: msg("Map touched files, edge cases, and verification steps.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Help me plan the next feature cleanly. Ask which part of the codebase we are targeting.",
    },
  ],
  scout: [
    {
      id: "scout-audit",
      label: msg("Explore a codebase area", { $context: "bot starter prompt" }),
      description: msg("Trace data flow, call sites, and architectural boundaries.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Help me map out an unfamiliar part of the project. Ask which feature or module to inspect.",
    },
    {
      id: "scout-qa",
      label: msg("Run a QA walkthrough", { $context: "bot starter prompt" }),
      description: msg("Check edge cases, regressions, and interactive flows.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Prepare a focused QA checklist for our latest changes and identify risky edge cases.",
    },
    {
      id: "scout-deps",
      label: msg("Find rough edges", { $context: "bot starter prompt" }),
      description: msg("Surface broken links, TODOs, or stale assumptions.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Scan the project for broken wiring, stale assumptions, or rough UX edges worth fixing.",
    },
  ],
  queen: [
    {
      id: "queen-plan",
      label: msg("Break down a milestone", { $context: "bot starter prompt" }),
      description: msg("Split a larger goal into clear, parallel workstreams.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Help me break down our next milestone into clear, independent tasks with acceptance criteria.",
    },
    {
      id: "queen-brief",
      label: msg("Draft a status brief", { $context: "bot starter prompt" }),
      description: msg("Summarize progress, blockers, and next decisions.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Compile a concise status brief of active work, open risks, and recommended next steps.",
    },
    {
      id: "queen-delegate",
      label: msg("Coordinate a handoff", { $context: "bot starter prompt" }),
      description: msg("Scope a task clearly for another bot or project thread.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Help me scope a clean task brief that we can delegate to a specialist thread or bot.",
    },
  ],
  guard: [
    {
      id: "guard-review",
      label: msg("Review uncommitted diff", { $context: "bot starter prompt" }),
      description: msg("Check correctness, edge cases, and security assumptions.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Review the current diff for bugs, security risks, and missing test coverage.",
    },
    {
      id: "guard-perms",
      label: msg("Audit safety boundaries", { $context: "bot starter prompt" }),
      description: msg("Inspect permissions, secrets handling, and input checks.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Audit our recent changes for permission gaps, secret exposure, or unsafe defaults.",
    },
    {
      id: "guard-release",
      label: msg("Pre-release sanity check", { $context: "bot starter prompt" }),
      description: msg("Verify checks, migrations, and rollback readiness.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Run a pre-release readiness review and flag anything that should be verified before shipping.",
    },
  ],
  alchemist: [
    {
      id: "alchemist-prototype",
      label: msg("Prototype a new workflow", { $context: "bot starter prompt" }),
      description: msg("Turn an idea into a concrete playbook or prototype.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Let's prototype a new workflow or automation. Ask me what outcome I want to achieve.",
    },
    {
      id: "alchemist-refine",
      label: msg("Refine prompts and playbooks", { $context: "bot starter prompt" }),
      description: msg("Tighten instructions for reliability and speed.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Review my current role and memory notes and suggest sharper, more reliable playbooks.",
    },
    {
      id: "alchemist-explore",
      label: msg("Compare design options", { $context: "bot starter prompt" }),
      description: msg("Weigh trade-offs across 2 or 3 crisp approaches.", {
        $context: "bot starter prompt description",
      }),
      prompt:
        "Help me compare architectural or UX options with clear trade-offs and a recommendation.",
    },
  ],
  pollinator: [
    {
      id: "pollinator-triage",
      label: msg("Triage inbox and updates", { $context: "bot starter prompt" }),
      description: msg("Prioritize what needs a response first.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Summarize what needs attention right now and propose a prioritized action list.",
    },
    {
      id: "pollinator-release-notes",
      label: msg("Draft release summary", { $context: "bot starter prompt" }),
      description: msg("Turn recent changes into clear user-facing notes.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Draft concise, clear release notes summarizing the latest completed work.",
    },
    {
      id: "pollinator-followup",
      label: msg("Prepare a follow-up update", { $context: "bot starter prompt" }),
      description: msg("Outline next steps, owners, and open questions.", {
        $context: "bot starter prompt description",
      }),
      prompt: "Help me write a concise follow-up update with clear next steps and open questions.",
    },
  ],
};

function botStarterPromptsFor(
  archetype: BotBeeArchetype,
  template?: BotTemplate | undefined,
): ReadonlyArray<BotStarterPrompt> {
  if (template === "hatch") return HATCH_STARTERS;
  return ARCHETYPE_STARTERS[archetype];
}

export interface BotEmptyChatHeroProps {
  readonly bot: BotSummary;
  readonly projects: readonly BotWorkspaceProject[];
  readonly connectedApps: readonly BotConnectedAppItem[];
  readonly playbooks: readonly BotPlaybook[];
  readonly effectiveModelSelection: ModelSelection | null | undefined;
  readonly effectiveRuntimeMode: RuntimeMode | null;
  readonly onRunPlaybook: (playbook: BotPlaybook) => void;
  readonly onSendPrompt: (prompt: string) => void;
  readonly onOpenAccessTab: () => void;
  readonly onOpenBrowserTab: () => void;
}

export function BotEmptyChatHero({
  bot,
  projects,
  connectedApps,
  playbooks,
  effectiveModelSelection,
  effectiveRuntimeMode,
  onRunPlaybook,
  onSendPrompt,
  onOpenAccessTab,
  onOpenBrowserTab,
}: BotEmptyChatHeroProps) {
  const gt = useGT();
  const messages = useMessages();
  const personality = resolveBotBeePersonality(bot);
  const archetypeLabel = messages(BOT_BEE_ARCHETYPE_LABELS[personality.archetype]);
  const tagline =
    bot.description?.trim() ||
    bot.title?.trim() ||
    messages(ARCHETYPE_TAGLINES[personality.archetype]);

  const assignedProjects =
    bot.assignedProjectIds.length === 0
      ? []
      : projects.filter((project) => bot.assignedProjectIds.includes(project.id));
  const projectsLabel =
    bot.assignedProjectIds.length === 0
      ? gt("All projects")
      : assignedProjects.length === 0
        ? gt("{count, plural, one {{count} project} other {{count} projects}}", {
            count: bot.assignedProjectIds.length,
          })
        : assignedProjects.length <= 2
          ? assignedProjects.map((project) => project.title).join(", ")
          : gt("{first}, {second} +{rest}", {
              first: assignedProjects[0]?.title ?? "",
              second: assignedProjects[1]?.title ?? "",
              rest: assignedProjects.length - 2,
            });

  const modelLabel = compactModelLabel(effectiveModelSelection) ?? gt("Default model");
  const runtimeLabel =
    effectiveRuntimeMode !== null
      ? messages(BOT_RUNTIME_MODE_LABELS[effectiveRuntimeMode])
      : gt("Workspace default");

  const grantedAppIds = new Set(bot.connectedAppIds);
  const grantedApps = connectedApps.filter((app) => grantedAppIds.has(app.id));
  const grantedNeedsSetup = grantedApps.filter((app) => app.status === "needs_config").length;
  const appsCount = bot.connectedAppIds.length;

  const topPlaybooks = playbooks.slice(0, 4);
  const starters = botStarterPromptsFor(personality.archetype, bot.template).slice(
    0,
    topPlaybooks.length > 0 ? Math.max(0, 4 - topPlaybooks.length) : 3,
  );

  return (
    <section
      aria-label={gt("Welcome to {name}", { name: bot.name })}
      className="scrollbar-gutter-both max-h-[48vh] shrink-0 overflow-y-auto border-b border-border bg-card/40 px-4 py-5 sm:px-6"
    >
      <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
        <BotBeeAvatar
          activity={bot.activity}
          archivedAt={bot.archivedAt}
          bot={bot}
          interactive
          playOnMount
          size={84}
          tier="hero"
        />

        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <h2 className="text-lg font-semibold text-foreground">{bot.name}</h2>
          <span className="text-sm text-muted-foreground">@{bot.handle}</span>
          <Badge size="sm" variant="secondary">
            {archetypeLabel}
          </Badge>
        </div>

        {bot.title && bot.description ? (
          <p className="mt-1 text-xs font-medium text-muted-foreground">{bot.title}</p>
        ) : null}
        <p className="mt-1.5 max-w-lg text-sm text-muted-foreground">{tagline}</p>

        <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
          <Button onClick={onOpenAccessTab} size="xs" variant="outline">
            <FolderGit2 aria-hidden />
            <span className="max-w-44 truncate">{projectsLabel}</span>
          </Button>
          <Button onClick={onOpenAccessTab} size="xs" variant="outline">
            <Cpu aria-hidden />
            <span className="max-w-44 truncate">
              {gt("{model} · {runtime}", { model: modelLabel, runtime: runtimeLabel })}
            </span>
          </Button>
          {appsCount > 0 ? (
            <Button onClick={onOpenAccessTab} size="xs" variant="outline">
              <Plug aria-hidden />
              <span>
                {gt("{count, plural, one {{count} app} other {{count} apps}}", {
                  count: appsCount,
                })}
              </span>
              {grantedNeedsSetup > 0 ? (
                <Badge size="sm" variant="warning">
                  <T>Needs setup</T>
                </Badge>
              ) : null}
            </Button>
          ) : null}
          {bot.browserProfileId !== null ? (
            <Button onClick={onOpenBrowserTab} size="xs" variant="outline">
              <Globe2 aria-hidden />
              <T>Browser ready</T>
            </Button>
          ) : null}
        </div>

        <div className="mt-5 w-full space-y-2.5 text-left">
          {topPlaybooks.length > 0 ? (
            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <BookOpen aria-hidden className="size-3.5" />
                <T>Quick playbooks</T>
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {topPlaybooks.map((playbook) => (
                  <button
                    className="group flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5 text-left outline-none transition-colors hover:border-ring/50 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    key={playbook.id}
                    onClick={() => onRunPlaybook(playbook)}
                    type="button"
                  >
                    <Play aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {playbook.title}
                      </span>
                      {playbook.description ? (
                        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                          {playbook.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {starters.length > 0 ? (
            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <MessageSquarePlus aria-hidden className="size-3.5" />
                <T>Try asking</T>
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {starters.map((starter) => (
                  <button
                    className="group flex cursor-pointer flex-col justify-between gap-1.5 rounded-lg border border-border bg-background px-3 py-2.5 text-left outline-none transition-colors hover:border-ring/50 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    key={starter.id}
                    onClick={() => onSendPrompt(starter.prompt)}
                    type="button"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {messages(starter.label)}
                      </span>
                      <ArrowUpRight
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
                      />
                    </div>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {messages(starter.description)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
