import { BOT_FLEET_LIMIT, FACTORY_BURST_LIMIT, FACTORY_DAILY_LIMIT } from "./BotStore.ts";

export const botDesignGuide = `# Designing R3 bots

A bot is a persistent teammate. It has a standing persona, a main thread, and its own memory and playbooks. A thread is one conversation, not a bot. A playbook is a repeatable procedure, not a schedule.

## Design before creating

1. Give the bot one job with a clear trigger, output, and stopping point. Ask only about missing decisions that would change the design.
2. Use one recognizable voice. Write explicit anti-jobs describing adjacent work it must leave to someone else. Keep quiet on empty results or when there is nothing actionable.
3. Grant only the projects, apps, and browser access needed to do that job. Describe the exact tools and operations it may use. An instruction about tools is a behavior rule. Actual availability also depends on provider and runtime permissions.
4. For coding bots, look for code or work you can remove before adding more. Keep changes small and simple, verify the real behavior with focused checks, and report the result and any failed checks without filler.
5. Show the user the name, job, anti-jobs, tools, and proposed cadence. Use bot_create when the design is settled, then share its returned link. Add scheduling only when requested.

## Bot fields

- **name**, **handle**, **title**, **description** identify the bot. Name is required. R3 can derive the handle from it. Supply a short unique lowercase handle without the @, using letters, digits, hyphens, and underscores. Title is the short role shown in the UI. Description tells teammates when to use it.
- **rolePrompt** is the standing instruction synced to IDENTITY.md. State the job, anti-jobs, permissions, voice, output shape, silence condition, and verification bar. It is required for bot_create.
- **avatar** has a kind (icon, emoji, or monogram), a value, and a color. R3 can choose a monogram.
- **assignedProjectIds** uses project IDs from t3_project_list. Assign only the projects the job needs. An empty list does not pin the bot to a project.
- **preferredModelSelection** is an optional per-bot model override (provider instance, model, and optional model settings). Leave it unset unless the user explicitly asks for a specific model for this bot, so it inherits the user's configured Bots default model. Only when the user asks for a specific model, use orchestrator_capabilities to see configured choices and never guess a model ID.
- **defaultRuntimeMode** is an optional launch preference. Use approval-required for bots that might perform writes. The factory cannot set a mode broader than the calling thread's. A null preference follows the launch path.
- **skillNames** lists skill names for reference. R3 displays these names and does not automatically load the skills into turns. Put any essential procedure in the role prompt or a playbook.
- **connectedAppIds** names explicitly granted apps. Ask for the minimum access and state read and write boundaries in the prompt. **browserProfileId** is a single assigned profile, or null for no dedicated assignment. Omit both on a new bot unless the task needs them.
- **mainThreadId** points to the bot's ongoing conversation, managed by R3 and configurable through the Bots UI. The factory never rewires it.
- **id**, **identityHash**, **memoryRoot**, **createdAt**, **updatedAt**, and **archivedAt** are managed by R3. **provenance** records who created the bot and when. **canCreateBots** is an explicit user-controlled grant, enabled initially only for Hatch. **template** identifies a built-in template installed through the UI. Activity, unread counts, pending approvals and input requests, and identity drift are computed from current state.

## Working with a fleet

- **Mentions and threads.** Use the @handle mention picker to reference another bot in chat. Use the bot's main thread for ongoing work and a managed thread for a distinct task. The Bots workspace shows threads and inbox activity. Where available, use bot_open, bot_list_threads, and bot_spawn_thread to work with a bot's threads. A thread a bot starts nests under that bot in the Bots tree only when its project is assigned to the bot: bot_spawn_thread requires that, and t3_thread_launch from a bot's thread nests on the same terms and otherwise starts a top-level thread. delegatedFrom is for linked environments and never nests. Confirm nesting with bot_list_threads. When a managed thread's work is finished, settle it with t3_thread_organize (\`settle\`) so the tree lists only live work; \`unsettle\` brings it back.
- **Memory.** IDENTITY.md is sourced from rolePrompt. Change it with bot_update or the Bots editor. MEMORY.md is durable working memory. Put longer material in topics/<slug>.md. Read before overwriting. Pass expectedSha256 to bot_memory_write to catch concurrent updates. Keep temporary outputs, credentials, and copied private transcripts out of durable memory.
- **Playbooks.** Use a short Markdown playbook for each repeatable procedure. Give it a unique slug, title, optional description, and content with inputs, steps, outputs, and stop conditions. Seed them with bot_create or manage them later in the Bots workspace. In bot contexts use bot_playbook_list and bot_playbook_save. A playbook can be run on demand or used as a scheduled prompt.
- **Handoffs.** In a bot thread, bot_handoff sends a specific task from one bot to another by ID or @handle. Include concise context, expected output, and when to stop. The target receives work in its main thread or a new managed thread. Avoid circles and ping-pong. A mention gives context and does not by itself delegate work. To give an existing thread to a bot, whether another bot manages it or none does, use bot_transfer_thread: the thread keeps running and its approvals and questions go to the new bot.
- **Scheduled routines.** When the user asks for a cadence for a new bot, add a playbook and pass routines in the same bot_create call. Agree the time with the user in the design. For an existing bot's own schedule, use schedule_task from a managed thread and omit bindToCurrentThread to use the bot's main thread by default. Routines start fresh and share one thread. A routine uses the main thread when it matches the routine's project and execution modes. The user can change schedules on the bot's page. A read-only routine meant to run unattended needs auto. A routine that reviews or monitors should produce only actionable proposals and stay quiet otherwise. Never treat the schedule as approval to act on its findings.

## Factory limits

bot_create always asks the user to approve the design, whatever the thread's runtime mode, and creates nothing when they decline. bot_update follows the provider and runtime mode. Only a regular live thread or an explicitly granted bot can use them. Each thread can create ${FACTORY_BURST_LIMIT} bots per hour. Past that, the approval prompt tells the user the thread is over its limit, and only the user's own thread or a factory bot's main thread can still ask, in a turn the user started. No thread creates more than ${FACTORY_DAILY_LIMIT} bots in 24 hours, and an environment holds at most ${BOT_FLEET_LIMIT} bots, including archived bots. You may assign only existing projects. A bot may pass along only its own explicit app and browser-profile grants. A regular thread has no bot-specific grants to transfer. The user can assign access through the Bots UI. Only the user can grant factory access, install a template, or delete a bot. A factory bot can update or archive bots it created that lack the factory grant.

From an interactive thread it manages on its home environment, a bot can use bot_update on its own ID. It can edit name, handle, title, description, rolePrompt, preferredModelSelection, and avatar. Use the Bots UI to change a bot's own grants, main thread, or archive state.

## Worked examples

**Mention Scout (@mention-scout).** One job is to find new unanswered mentions in a named channel. Use the granted channel's read tools. The role prompt says, "Give a dry two-line summary with links for each actionable mention. Skip anything already answered. Stay silent when none qualify." Anti-jobs are posting, replying, and reading other channels. Schedule a weekday scan only if requested.

**Reply Drafter (@reply-drafter).** One job is to draft a response to the message explicitly handed to it. Provide the message and desired outcome in the handoff. Use a warm, plain voice. No app grant is needed when the caller provides the source. Anti-jobs are sending the reply, triaging the inbox, and making commitments on the user's behalf. Run on demand.

**CI Repair (@ci-repair).** One job is to repair a reproducible failing check in one assigned repository. Read the failure, identify the smallest fix, remove redundant code where possible, and rerun the original check through the normal entry point. Give the change and observed test result in two lines. Anti-jobs are feature requests, broad refactors, commits or pushes without a request, and claiming success without a passing check. No connected apps or browser profile are needed.
`;
