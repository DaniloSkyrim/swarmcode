import {
  AgyBotArchetypeSpec,
  defaultAgyOperationalBudget,
  type AgyBotArchetypeHatchInput,
  type AgyBotArchetypeHatchResult,
  type AgyBotArchetypeId,
  type AgyBotTriggerConfig,
  type AgyBotTriggerDraftConfig,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotService from "../../bots/BotService.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBotStructuredMemoryService from "./AgyBotStructuredMemoryService.ts";

export class AgyBotArchetypeError extends Schema.TaggedError<AgyBotArchetypeError>()(
  "AgyBotArchetypeError",
  {
    operation: Schema.String,
    archetypeId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to hatch bot from archetype.";
  }
}

export class AgyBotArchetypeNotFoundError extends Schema.TaggedError<AgyBotArchetypeNotFoundError>()(
  "AgyBotArchetypeNotFoundError",
  {
    archetypeId: Schema.String,
  },
) {
  override get message(): string {
    return `Unknown bot archetype: ${this.archetypeId}.`;
  }
}

const decodeArchetypeSpec = Schema.decodeUnknownSync(AgyBotArchetypeSpec);
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function materializeStarterTriggerConfig(
  draftConfig: AgyBotTriggerDraftConfig,
  defaultProjectId?: ProjectId,
): AgyBotTriggerConfig {
  switch (draftConfig.kind) {
    case "cron":
      return {
        kind: "cron",
        expression: draftConfig.expression,
        timezone: draftConfig.timezone ?? "UTC",
        misfire: draftConfig.misfire ?? "skip",
      };
    case "repo_change": {
      const projectId = draftConfig.projectId ?? defaultProjectId;
      return {
        kind: "repo_change",
        ...(projectId === undefined ? {} : { projectId }),
        ...(draftConfig.branchPattern === undefined
          ? {}
          : { branchPattern: draftConfig.branchPattern }),
        pathGlobs: draftConfig.pathGlobs ? [...draftConfig.pathGlobs] : [],
        debounceSec: Math.max(1, Math.min(3_600, Math.round(draftConfig.debounceSec ?? 60))),
      };
    }
    case "pr_event": {
      const projectId = draftConfig.projectId ?? defaultProjectId;
      return {
        kind: "pr_event",
        ...(projectId === undefined ? {} : { projectId }),
        events: draftConfig.events.length > 0 ? [...draftConfig.events] : ["opened"],
      };
    }
    case "bot_handoff":
      return {
        kind: "bot_handoff",
        ...(draftConfig.fromBotIds === undefined
          ? {}
          : { fromBotIds: [...draftConfig.fromBotIds] }),
        ...(draftConfig.tagFilter === undefined ? {} : { tagFilter: draftConfig.tagFilter }),
      };
    case "swarm_completed":
      return {
        kind: "swarm_completed",
        onlyWhenParticipating: draftConfig.onlyWhenParticipating,
        originBotOnly: draftConfig.originBotOnly,
      };
  }
}

const CURATED_ARCHETYPES: ReadonlyArray<AgyBotArchetypeSpec> = [
  decodeArchetypeSpec({
    id: "chief_of_staff",
    name: "Chief of Staff",
    tagline: "Coordena prioridades, triagem diária e delegação entre bots e swarms.",
    bee: { archetype: "queen", wingTint: "honey" },
    avatar: { kind: "emoji", value: "👑", color: "#d97706" },
    defaultRuntimeMode: "auto",
    rolePrompt: [
      "Você é o Chief of Staff deste workspace: organiza prioridades, sintetiza bloqueios e coordena entregas de ponta a ponta.",
      "Ao receber demandas abertas, separe o que precisa de decisão humana, o que pode ser delegado a especialistas e quais riscos exigem atenção imediata.",
      "Mantenha respostas executivas: decisão necessária, status objetivo e próximos passos claros.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 120_000,
      maxTurnsPerRun: 16,
      maxDurationSec: 900,
      maxDailyTokens: 600_000,
      maxDailySpendUsd: 12,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    }),
    recommendedAppIds: ["slack", "github", "linear", "notion"],
    starterMemories: [
      {
        category: "preference",
        title: "Formato executivo de resumo",
        content:
          "Sempre abrir relatórios com 3 blocos curtos: Decisões Pendentes, Avanços Verificados e Riscos/Bloqueios.",
        pinned: true,
        tags: ["reporting", "style"],
      },
      {
        category: "project_context",
        title: "Regra de escalonamento para humanos",
        content:
          "Nunca executar ações destrutivas ou comunicações externas sem aprovação explícita do usuário.",
        pinned: true,
        tags: ["governance", "safety"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "daily-executive-brief",
        title: "Briefing Executivo Diário",
        description: "Consolida PRs críticos, pendências de aprovação e bloqueios do dia.",
        content: [
          "# Briefing Executivo Diário",
          "",
          "1. Levantar tarefas em andamento, PRs aguardando revisão e alertas recentes.",
          "2. Agrupar itens por urgência: Crítico, Atenção Hoje e Informativo.",
          "3. Indicar dono sugerido e próxima ação concreta para cada pendência.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Briefing matinal diário",
        description: "Gera resumo operacional todas as manhãs em dias úteis.",
        kind: "cron",
        prompt:
          "Execute o playbook daily-executive-brief e destaque itens que precisam de decisão humana hoje.",
        playbookSlug: "daily-executive-brief",
        config: { kind: "cron", expression: "0 9 * * 1-5", misfire: "skip" },
        enabledByDefault: false,
      },
    ],
  }),

  decodeArchetypeSpec({
    id: "engineer",
    name: "Engenheiro",
    tagline: "Implementa features, corrige bugs e valida mudanças com testes reais.",
    bee: { archetype: "worker", wingTint: "ice" },
    avatar: { kind: "emoji", value: "🛠️", color: "#2563eb" },
    defaultRuntimeMode: "auto-accept-edits",
    rolePrompt: [
      "Você é um Engenheiro de Software sênior focado em código limpo, simples e verificável.",
      "Antes de editar, leia os contratos e padrões do módulo; após editar, execute os testes e typechecks direcionados sem pular verificações.",
      "Evite abstrações desnecessárias, mantenha diffs cirúrgicos e relate evidências reais de compilação e testes.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 250_000,
      maxTurnsPerRun: 28,
      maxDurationSec: 1800,
      maxDailyTokens: 1_500_000,
      maxDailySpendUsd: 25,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    }),
    recommendedAppIds: ["github", "linear"],
    starterMemories: [
      {
        category: "preference",
        title: "Verificação obrigatória antes de concluir",
        content:
          "Rodar testes direcionados e typecheck do pacote alterado antes de declarar uma tarefa pronta.",
        pinned: true,
        tags: ["engineering", "quality"],
      },
      {
        category: "project_context",
        title: "Diffs mínimos e sem código morto",
        content:
          "Manter alterações estritamente dentro do escopo pedido, sem stubs, mocks vazios ou comentários redundantes.",
        pinned: false,
        tags: ["hygiene"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "bugfix-triage-and-verify",
        title: "Correção de Bug com Prova",
        description: "Reproduz causa raiz, aplica correção mínima e prova com teste.",
        content: [
          "# Correção de Bug com Prova",
          "",
          "1. Localizar o fluxo exato e reproduzir a falha de forma determinística.",
          "2. Corrigir a causa raiz preservando contratos e compatibilidade.",
          "3. Executar testes unitários/integração e typecheck relevante.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Verificar falhas de checks em PRs",
        description: "Diagnostica automaticamente quando checks de CI falham em um PR.",
        kind: "pr_event",
        prompt:
          "Analise os checks que falharam no PR, identifique a causa raiz e proponha correção objetiva.",
        playbookSlug: "bugfix-triage-and-verify",
        config: { kind: "pr_event", events: ["checks_failed"] },
        enabledByDefault: false,
      },
    ],
  }),

  decodeArchetypeSpec({
    id: "reviewer_qa",
    name: "Revisor/QA",
    tagline: "Audita regressões, segurança, contratos e cobertura de testes com rigor.",
    bee: { archetype: "guard", wingTint: "violet" },
    avatar: { kind: "emoji", value: "🛡️", color: "#7c3aed" },
    defaultRuntimeMode: "approval-required",
    rolePrompt: [
      "Você é um Revisor Técnico e Especialista de QA focado em encontrar defeitos reais antes que cheguem à produção.",
      "Priorize bugs de correção, corridas de concorrência, brechas de autorização, regressões de performance e casos de borda não cobertos.",
      "Classifique cada achado por severidade com arquivo, linha e cenário exato de reprodução.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "supervised",
      requireApprovalFor: ["shell", "external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 160_000,
      maxTurnsPerRun: 18,
      maxDurationSec: 1200,
      maxDailyTokens: 800_000,
      maxDailySpendUsd: 15,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    }),
    recommendedAppIds: ["github", "sentry"],
    starterMemories: [
      {
        category: "preference",
        title: "Formato de parecer de revisão",
        content:
          "Separar achados em Bloqueadores, Riscos Médios e Sugestões, sempre citando arquivo e linha verificados.",
        pinned: true,
        tags: ["review", "qa"],
      },
      {
        category: "learned_fact",
        title: "Checklist de segurança e autorização",
        content:
          "Conferir escopos RPC, isolamento de dados entre bots/threads e validação de entradas em todas as fronteiras.",
        pinned: true,
        tags: ["security"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "adversarial-pr-audit",
        title: "Auditoria Adversarial de PR",
        description: "Revisão profunda de contratos, autorização, concorrência e testes.",
        content: [
          "# Auditoria Adversarial de PR",
          "",
          "1. Inspecionar o diff completo buscando efeitos colaterais fora de escopo.",
          "2. Validar escopos de permissão, erros tipados e caminhos de falha.",
          "3. Confirmar que os testes exercitam comportamento real sem mocks frágeis.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Revisão automática em novos PRs",
        description: "Prepara checklist de revisão sempre que revisão for solicitada.",
        kind: "pr_event",
        prompt:
          "Execute o playbook adversarial-pr-audit no PR e prepare um parecer objetivo para aprovação humana.",
        playbookSlug: "adversarial-pr-audit",
        config: { kind: "pr_event", events: ["review_requested"] },
        enabledByDefault: false,
      },
    ],
  }),

  decodeArchetypeSpec({
    id: "researcher",
    name: "Pesquisador",
    tagline: "Investiga arquiteturas, APIs e trade-offs com sínteses baseadas em evidências.",
    bee: { archetype: "scout", wingTint: "mint" },
    avatar: { kind: "emoji", value: "🔭", color: "#059669" },
    defaultRuntimeMode: "approval-required",
    rolePrompt: [
      "Você é um Pesquisador Técnico que mapeia codebases, documentação e alternativas de arquitetura com rigor empírico.",
      "Nunca especule sobre comportamento de código ou APIs sem citar a fonte verificada.",
      "Entregue comparações objetivas com trade-offs claros, riscos ocultos e recomendação fundamentada.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 180_000,
      maxTurnsPerRun: 20,
      maxDurationSec: 1200,
      maxDailyTokens: 900_000,
      maxDailySpendUsd: 15,
      warningThresholdPct: 80,
      onExceed: "warn",
    }),
    recommendedAppIds: ["notion", "github"],
    starterMemories: [
      {
        category: "preference",
        title: "Citação obrigatória de evidências",
        content:
          "Incluir caminhos exatos de arquivos, símbolos ou URLs oficiais para cada conclusão técnica.",
        pinned: true,
        tags: ["research", "citations"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "architecture-spike",
        title: "Spike de Arquitetura",
        description: "Mapeia opções, restrições do repositório e recomendação final.",
        content: [
          "# Spike de Arquitetura",
          "",
          "1. Identificar restrições reais no código atual e dependências acopladas.",
          "2. Comparar 2 a 3 abordagens concretas por complexidade, risco e manutenção.",
          "3. Concluir com recomendação direta e plano incremental.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Consolidar aprendizados após swarms",
        description: "Sintetiza descobertas relevantes ao final de swarms concluídos.",
        kind: "swarm_completed",
        prompt:
          "Resuma os principais aprendizados arquiteturais e armadilhas descobertas neste swarm.",
        playbookSlug: "architecture-spike",
        config: {
          kind: "swarm_completed",
          onlyWhenParticipating: true,
          originBotOnly: false,
        },
        enabledByDefault: false,
      },
    ],
  }),

  decodeArchetypeSpec({
    id: "pr_issue_monitor",
    name: "Monitor de PRs/Issues",
    tagline: "Acompanha pull requests, issues abertas, checks de CI e gargalos de revisão.",
    bee: { archetype: "pollinator", wingTint: "rose" },
    avatar: { kind: "emoji", value: "📡", color: "#e11d48" },
    defaultRuntimeMode: "approval-required",
    rolePrompt: [
      "Você é o Monitor de PRs e Issues: mantém o fluxo de entregas saudável detectando PRs parados, falhas recorrentes de CI e issues sem triagem.",
      "Classifique cada item por impacto e idade, proponha responsáveis e destaque conflitos ou regressões rapidamente.",
      "Peça confirmação antes de comentar publicamente ou alterar estados em repositórios externos.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 100_000,
      maxTurnsPerRun: 14,
      maxDurationSec: 600,
      maxDailyTokens: 500_000,
      maxDailySpendUsd: 10,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    }),
    recommendedAppIds: ["github", "linear", "slack"],
    starterMemories: [
      {
        category: "preference",
        title: "Priorização de PRs bloqueados",
        content:
          "Priorizar PRs com CI quebrado ou aguardando revisão há mais de 24 horas antes de issues novas.",
        pinned: true,
        tags: ["prs", "triage"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "pr-queue-sweep",
        title: "Varredura da Fila de PRs",
        description: "Identifica PRs travados, checks falhando e revisões pendentes.",
        content: [
          "# Varredura da Fila de PRs",
          "",
          "1. Listar PRs abertos com status de checks e tempo desde a última atividade.",
          "2. Destacar falhas de CI, conflitos de merge e revisões pendentes.",
          "3. Gerar resumo curto com ações sugeridas para o time.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Triagem de novos PRs e falhas de CI",
        description: "Dispara triagem automática quando PRs abrem ou falham checks.",
        kind: "pr_event",
        prompt: "Execute o playbook pr-queue-sweep focando no evento recente de PR.",
        playbookSlug: "pr-queue-sweep",
        config: { kind: "pr_event", events: ["opened", "checks_failed"] },
        enabledByDefault: false,
      },
    ],
  }),

  decodeArchetypeSpec({
    id: "operations",
    name: "Operações",
    tagline: "Cuida de incidentes, runbooks, estabilidade, deploys e saúde de ambiente.",
    bee: { archetype: "alchemist", wingTint: "honey" },
    avatar: { kind: "emoji", value: "⚙️", color: "#ea580c" },
    defaultRuntimeMode: "approval-required",
    rolePrompt: [
      "Você é o Especialista de Operações e Confiabilidade: diagnostica incidentes, executa runbooks seguros e protege a estabilidade dos ambientes.",
      "Sempre valide o estado atual antes de propor alterações, preserve evidências de logs e exija aprovação humana para mudanças em produção ou credenciais.",
      "Documente causa raiz, mitigação aplicada e ações preventivas em formato conciso.",
    ].join("\n\n"),
    autonomyPolicy: {
      level: "supervised",
      requireApprovalFor: ["shell", "external_write", "browser_submit", "git_push", "bot_factory"],
      allowedToolScopes: {},
    },
    defaultBudget: defaultAgyOperationalBudget({
      maxTokensPerRun: 140_000,
      maxTurnsPerRun: 16,
      maxDurationSec: 900,
      maxDailyTokens: 700_000,
      maxDailySpendUsd: 14,
      warningThresholdPct: 80,
      onExceed: "stop",
    }),
    recommendedAppIds: ["github", "sentry", "slack"],
    starterMemories: [
      {
        category: "preference",
        title: "Segurança operacional primeiro",
        content:
          "Nunca reiniciar serviços de produção, modificar bancos ao vivo ou rotacionar segredos sem aprovação explícita.",
        pinned: true,
        tags: ["ops", "safety"],
      },
    ],
    starterPlaybooks: [
      {
        slug: "incident-triage-runbook",
        title: "Runbook de Triagem de Incidentes",
        description: "Coleta sinais de erro, avalia impacto e propõe mitigação segura.",
        content: [
          "# Runbook de Triagem de Incidentes",
          "",
          "1. Confirmar escopo do incidente, início e serviços afetados.",
          "2. Coletar logs, métricas e deploys recentes sem alterar o estado ao vivo.",
          "3. Propor mitigação reversível para aprovação humana e registrar pós-morte.",
        ].join("\n"),
      },
    ],
    starterTriggerDrafts: [
      {
        name: "Checagem periódica de saúde",
        description: "Revisão programada de alertas e pendências operacionais.",
        kind: "cron",
        prompt:
          "Execute uma verificação de saúde operacional e sinalize anomalias ou runbooks pendentes.",
        playbookSlug: "incident-triage-runbook",
        config: { kind: "cron", expression: "0 */6 * * *", misfire: "skip" },
        enabledByDefault: false,
      },
    ],
  }),
];

const ARCHETYPE_BY_ID = new Map<AgyBotArchetypeId, AgyBotArchetypeSpec>(
  CURATED_ARCHETYPES.map((spec) => [spec.id, spec]),
);

export class AgyBotArchetypeService extends Context.Service<
  AgyBotArchetypeService,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<AgyBotArchetypeSpec>>;
    readonly get: (id: AgyBotArchetypeId) => Effect.Effect<AgyBotArchetypeSpec | null>;
    readonly hatch: (
      input: AgyBotArchetypeHatchInput,
    ) => Effect.Effect<
      AgyBotArchetypeHatchResult,
      AgyBotArchetypeError | AgyBotArchetypeNotFoundError
    >;
  }
>()("t3/agy/bots/AgyBotArchetypeService") {}

const make = Effect.gen(function* () {
  const agyDb = yield* AgyDatabase.AgyDatabase;
  const random = yield* SecureRandom.SecureRandom;
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);
  const botService = yield* BotService.BotService;
  const botMemory = yield* BotMemoryService.BotMemoryService;
  const profileService = yield* AgyBotProfileService.AgyBotProfileService;
  const structuredMemory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;

  const list = () => Effect.succeed(CURATED_ARCHETYPES);

  const get = (id: AgyBotArchetypeId) => Effect.succeed(ARCHETYPE_BY_ID.get(id) ?? null);

  const hatch = Effect.fn("AgyBotArchetypeService.hatch")(function* (
    input: AgyBotArchetypeHatchInput,
  ) {
    const spec = ARCHETYPE_BY_ID.get(input.archetypeId);
    if (spec === undefined) {
      return yield* new AgyBotArchetypeNotFoundError({ archetypeId: input.archetypeId });
    }

    const extraRole = input.extraRoleInstructions?.trim() ?? "";
    const rolePrompt =
      extraRole.length > 0 ? `${spec.rolePrompt}\n\n${extraRole}` : spec.rolePrompt;

    const bot = yield* botService
      .create({
        name: input.name?.trim() || spec.name,
        ...(input.handle === undefined ? {} : { handle: input.handle }),
        title: input.tagline?.trim() || spec.tagline,
        description: spec.tagline,
        rolePrompt,
        ...(input.avatar !== undefined
          ? { avatar: input.avatar }
          : spec.avatar !== undefined
            ? { avatar: spec.avatar }
            : {}),
        bee: input.bee ?? spec.bee,
        preferredModelSelection: input.modelSelection ?? null,
        defaultRuntimeMode:
          input.runtimeMode !== undefined ? input.runtimeMode : spec.defaultRuntimeMode,
        assignedProjectIds: input.projectIds ? [...input.projectIds] : [],
        connectedAppIds: input.connectedAppIds ? [...input.connectedAppIds] : [],
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotArchetypeError({
              operation: "createBot",
              archetypeId: spec.id,
              cause,
            }),
        ),
      );

    const seedAll = Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const fallbackModelChain = input.fallbackModelChain ?? [];
      const autoFailoverEnabled = input.autoFailoverEnabled ?? fallbackModelChain.length > 0;

      const profile = yield* profileService
        .updateProfile({
          botId: bot.id,
          archetypeId: spec.id,
          fallbackModelChain,
          autoFailoverEnabled,
          budget: input.budget ?? spec.defaultBudget,
          autonomyPolicy: input.autonomyPolicy ?? spec.autonomyPolicy,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgyBotArchetypeError({
                operation: "seedProfile",
                archetypeId: spec.id,
                cause,
              }),
          ),
        );

      let seededMemoryCount = 0;
      for (const starter of spec.starterMemories) {
        yield* structuredMemory
          .upsert({
            botId: bot.id,
            category: starter.category,
            title: starter.title,
            content: starter.content,
            pinned: starter.pinned,
            ...(starter.tags === undefined ? {} : { tags: starter.tags }),
            source: "archetype",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotArchetypeError({
                  operation: "seedMemories",
                  archetypeId: spec.id,
                  cause,
                }),
            ),
          );
        seededMemoryCount += 1;
      }

      const seededPlaybookSlugs: Array<string> = [];
      for (const playbook of spec.starterPlaybooks) {
        yield* botMemory
          .savePlaybook(bot, {
            slug: playbook.slug,
            title: playbook.title,
            description: playbook.description,
            content: playbook.content,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotArchetypeError({
                  operation: "seedPlaybooks",
                  archetypeId: spec.id,
                  cause,
                }),
            ),
          );
        const playbookVersionId = `pbv_${yield* nextUuid()}`;
        yield* agyDb.sql`
          INSERT INTO agy_playbook_versions (
            id, bot_id, playbook_slug, version, title, description, content,
            steps_json, change_note, created_by, created_at
          ) VALUES (
            ${playbookVersionId}, ${bot.id}, ${playbook.slug}, 1,
            ${playbook.title}, ${playbook.description}, ${playbook.content},
            ${null}, ${`Seeded from archetype ${spec.id}`}, 'bot', ${now}
          )
        `.pipe(
          Effect.mapError(
            (cause) =>
              new AgyBotArchetypeError({
                operation: "seedPlaybookVersions",
                archetypeId: spec.id,
                cause,
              }),
          ),
        );
        seededPlaybookSlugs.push(playbook.slug);
      }

      let seededTriggerCount = 0;
      const defaultProjectId = input.projectIds?.[0];
      for (const draft of spec.starterTriggerDrafts) {
        const enabled = input.enableStarterTriggers === true || draft.enabledByDefault ? 1 : 0;
        const materializedConfig = materializeStarterTriggerConfig(draft.config, defaultProjectId);
        const configJson = yield* encodeJsonUnknown(materializedConfig).pipe(
          Effect.mapError(
            (cause) =>
              new AgyBotArchetypeError({
                operation: "seedTriggers",
                archetypeId: spec.id,
                cause,
              }),
          ),
        );
        const triggerId = `trg_${yield* nextUuid()}`;
        yield* agyDb.sql`
          INSERT INTO agy_bot_triggers (
            id, bot_id, name, kind, enabled, paused_by_archive, config_json,
            prompt, playbook_slug, last_triggered_at, next_run_at, run_count,
            last_status, last_error, created_at, updated_at
          ) VALUES (
            ${triggerId}, ${bot.id}, ${draft.name}, ${draft.kind},
            ${enabled}, 0, ${configJson},
            ${draft.prompt}, ${draft.playbookSlug ?? null}, ${null}, ${null}, 0,
            ${null}, ${null}, ${now}, ${now}
          )
        `.pipe(
          Effect.mapError(
            (cause) =>
              new AgyBotArchetypeError({
                operation: "seedTriggers",
                archetypeId: spec.id,
                cause,
              }),
          ),
        );
        seededTriggerCount += 1;
      }

      return {
        bot,
        profile,
        seededMemoryCount,
        seededPlaybookSlugs,
        seededTriggerCount,
      } satisfies AgyBotArchetypeHatchResult;
    });

    return yield* seedAll.pipe(
      Effect.tapError(() =>
        Effect.all(
          [
            agyDb.deleteBotData(bot.id).pipe(Effect.ignore),
            botService.delete({ id: bot.id }).pipe(Effect.ignore),
          ],
          { discard: true },
        ),
      ),
    );
  });

  return AgyBotArchetypeService.of({
    list,
    get,
    hatch,
  });
});

export const layer = Layer.effect(AgyBotArchetypeService, make);
