import { BOT_FLEET_LIMIT, FACTORY_BURST_LIMIT, FACTORY_DAILY_LIMIT } from "./BotStore.ts";

export const botDesignGuide = `# Designing R3 bots

A bot is a persistent teammate. It has a standing persona, a main chat (a pinned thread named after it), and its own memory and playbooks. A thread is one conversation, not a bot. A playbook is a repeatable procedure, not a schedule.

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
- **defaultRuntimeMode** is optional. Leave it unset so the bot's main chat and routines follow the environment's default mode, like any thread. Set a narrower mode only when the user asks for one. The factory cannot set a mode broader than the calling thread's.
- **skillNames** lists skill names for reference. R3 displays these names and does not automatically load the skills into turns. Put any essential procedure in the role prompt or a playbook.
- **connectedAppIds** names explicitly granted apps. Ask for the minimum access and state read and write boundaries in the prompt. **browserProfileId** is a single assigned profile, or null for no dedicated assignment. Omit both on a new bot unless the task needs them.
- **mainThreadId** is the bot's main chat, where it works and where others send it work. R3 creates and pins it, and it is configurable through the Bots UI. The factory never rewires it.
- **id**, **identityHash**, **memoryRoot**, **createdAt**, **updatedAt**, and **archivedAt** are managed by R3. **provenance** records who created the bot and when. **canCreateBots** is an explicit user-controlled grant, enabled initially only for Hatch. **template** identifies a built-in template installed through the UI. Activity and identity drift are computed from current state.

## Working with a fleet

- **Main chat and delegated work.** A bot works in its main chat (use bot_open to open it if needed). For a distinct task it delegates from its main chat with delegate_task. A delegated thread, and whatever that thread delegates in turn, belongs to the bot and lists under it in the Bots tree. A thread started any other way is an ordinary thread, not the bot's. When delegated work is finished, settle it with t3_thread_organize (\`settle\`) so the tree lists only live work; \`unsettle\` brings it back.
- **Memory.** IDENTITY.md is sourced from rolePrompt. Change it with bot_update or the Bots editor. MEMORY.md is durable working memory. Put longer material in topics/<slug>.md. Read before overwriting. Pass expectedSha256 to bot_memory_write to catch concurrent updates. Keep temporary outputs, credentials, and copied private transcripts out of durable memory.
- **Playbooks.** Use a short Markdown playbook for each repeatable procedure. Give it a unique slug, title, optional description, and content with inputs, steps, outputs, and stop conditions. Seed them with bot_create or manage them later in the Bots workspace. In bot contexts use bot_playbook_list and bot_playbook_save. A playbook can be run on demand or used as a scheduled prompt.
- **Asking another bot.** To give another bot work, send it to that bot's main chat with t3_thread_send; bot_list gives each bot's mainThreadId. Include concise context, the expected output, and when to stop. Avoid circles and ping-pong. Use the @handle mention picker to reference another bot in chat. A mention gives context and does not by itself delegate work.
- **Scheduled routines.** When the user asks for a cadence for a new bot, add a playbook and pass routines in the same bot_create call. Agree the time with the user in the design. A routine posts its playbook into the bot's main chat, and each run starts a fresh session there in the main chat's mode. For an existing bot's own schedule, call schedule_task from its main chat with bindToCurrentThread and freshSession. The user can change schedules on the bot's page. A routine that reviews or monitors should produce only actionable proposals and stay quiet otherwise. Never treat the schedule as approval to act on its findings.

## Factory limits

bot_create always asks the user to approve the design, whatever the thread's runtime mode, and creates nothing when they decline. bot_update follows the provider and runtime mode. Only a regular live thread or an explicitly granted bot can use them. Each thread can create ${FACTORY_BURST_LIMIT} bots per hour. Past that, the approval prompt tells the user the thread is over its limit, and only the user's own thread or a factory bot's main thread can still ask, in a turn the user started. No thread creates more than ${FACTORY_DAILY_LIMIT} bots in 24 hours, and an environment holds at most ${BOT_FLEET_LIMIT} bots, including archived bots. You may assign only existing projects. A bot may pass along only its own explicit app and browser-profile grants. A regular thread has no bot-specific grants to transfer. The user can assign access through the Bots UI. Only the user can grant factory access, install a template, or delete a bot. A factory bot can update or archive bots it created that lack the factory grant.

From an interactive turn in its main chat, or in a thread that chat delegated, on its home environment, a bot can use bot_update on its own ID. It can edit name, handle, title, description, rolePrompt, preferredModelSelection, and avatar. Use the Bots UI to change a bot's own grants, main thread, or archive state.

## Worked examples

**Mention Scout (@mention-scout).** One job is to find new unanswered mentions in a named channel. Use the granted channel's read tools. The role prompt says, "Give a dry two-line summary with links for each actionable mention. Skip anything already answered. Stay silent when none qualify." Anti-jobs are posting, replying, and reading other channels. Schedule a weekday scan only if requested.

**Reply Drafter (@reply-drafter).** One job is to draft a response to the message explicitly handed to it. Send the message and desired outcome to its main chat. Use a warm, plain voice. No app grant is needed when the caller provides the source. Anti-jobs are sending the reply, triaging the inbox, and making commitments on the user's behalf. Run on demand.

**CI Repair (@ci-repair).** One job is to repair a reproducible failing check in one assigned repository. Read the failure, identify the smallest fix, remove redundant code where possible, and rerun the original check through the normal entry point. Give the change and observed test result in two lines. Anti-jobs are feature requests, broad refactors, commits or pushes without a request, and claiming success without a passing check. No connected apps or browser profile are needed.
`;
