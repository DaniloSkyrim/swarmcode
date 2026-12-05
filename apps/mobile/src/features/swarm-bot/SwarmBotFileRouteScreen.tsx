// Fork: reads and edits one of a bot's memory files or playbooks.
import { useAtomValue } from "@effect/atom-react";
import type { BotId, BotMemoryFile, BotPlaybook, EnvironmentId } from "@t3tools/contracts";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentQuery } from "../../state/query";
import { swarmBotEnvironment, useSwarmBot } from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { SwarmBotButton } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import { slugifyBotHandle } from "./swarm-bot-logic";
import { useSwarmBotPalette } from "./swarm-bot-palette";

export type SwarmBotFileRef =
  | { readonly kind: "memory"; readonly relativePath: string | null }
  | { readonly kind: "playbook"; readonly slug: string | null };

export type SwarmBotFileTarget = {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  /** A null path or slug starts a new file. */
  readonly file: SwarmBotFileRef;
};

const IDENTITY = "IDENTITY.md";

export function SwarmBotFileRouteScreen({ route }: StaticScreenProps<SwarmBotFileTarget>) {
  const { environmentId, botId, file } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const isNew = file.kind === "memory" ? file.relativePath === null : file.slug === null;
  const playbooks = useEnvironmentQuery(
    file.kind === "playbook" && file.slug !== null
      ? swarmBotEnvironment.playbooks({ environmentId, input: { botId } })
      : null,
  );
  const playbook =
    file.kind === "playbook" && file.slug !== null
      ? (playbooks.data?.playbooks.find((candidate) => candidate.slug === file.slug) ?? null)
      : null;
  const relativePath =
    file.kind === "memory" ? file.relativePath : (playbook?.relativePath ?? null);
  const stored = useEnvironmentQuery(
    !isNew && relativePath !== null
      ? swarmBotEnvironment.memoryFile({
          environmentId,
          input: { botId, relativePath },
        })
      : null,
  );
  const ready = isNew || (stored.isSuccess && (file.kind === "memory" || playbook !== null));
  if (!ready) {
    return (
      <View
        className="flex-1 android:bg-header"
        style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
      >
        <AppBar
          title={file.kind === "memory" ? (relativePath ?? "") : (file.slug ?? "")}
          onBack={() => navigation.goBack()}
          hideBottomBorder
        />
        <ScreenContent backgroundColor={palette.ground}>
          <Text className="px-6 py-10 text-center text-sm" style={{ color: palette.inkMuted }}>
            {stored.error ?? playbooks.error ?? gt`Loading…`}
          </Text>
        </ScreenContent>
      </View>
    );
  }
  return (
    <FileEditor
      key={relativePath ?? "new"}
      environmentId={environmentId}
      botId={botId}
      kind={file.kind}
      stored={isNew ? null : (stored.data?.file ?? null)}
      playbook={playbook}
    />
  );
}

function FileEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly kind: SwarmBotFileRef["kind"];
  readonly stored: BotMemoryFile | null;
  readonly playbook: BotPlaybook | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const { bot } = useSwarmBot(props.environmentId, props.botId);
  const { stored, playbook } = props;
  const isNew = props.kind === "memory" ? stored === null : playbook === null;
  const isIdentity = stored?.relativePath === IDENTITY;
  const memory = useEnvironmentQuery(
    isIdentity
      ? swarmBotEnvironment.memory({
          environmentId: props.environmentId,
          input: { botId: props.botId },
        })
      : null,
  );
  const writeMemoryFile = useAtomCommand(swarmBotEnvironment.writeMemoryFile, {
    reportFailure: false,
  });
  const deleteMemoryFile = useAtomCommand(swarmBotEnvironment.deleteMemoryFile, {
    reportFailure: false,
  });
  const savePlaybook = useAtomCommand(swarmBotEnvironment.savePlaybook, { reportFailure: false });
  const deletePlaybook = useAtomCommand(swarmBotEnvironment.deletePlaybook, {
    reportFailure: false,
  });
  const updateBot = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const canWriteMemory = useAtomValue(
    swarmBotEnvironment.writeMemoryFile.permissionAtom(props.environmentId),
  );
  const canDeleteMemory = useAtomValue(
    swarmBotEnvironment.deleteMemoryFile.permissionAtom(props.environmentId),
  );
  const canSavePlaybook = useAtomValue(
    swarmBotEnvironment.savePlaybook.permissionAtom(props.environmentId),
  );
  const canDeletePlaybook = useAtomValue(
    swarmBotEnvironment.deletePlaybook.permissionAtom(props.environmentId),
  );
  const canUpdateBot = useAtomValue(swarmBotEnvironment.update.permissionAtom(props.environmentId));
  const canSave =
    props.kind === "playbook" ? canSavePlaybook : isIdentity ? canUpdateBot : canWriteMemory;
  const canDelete =
    !isNew &&
    (props.kind === "playbook"
      ? playbook !== null && canDeletePlaybook
      : stored?.kind === "topic" && canDeleteMemory);
  const [name, setName] = useState(playbook?.title ?? "");
  const [description, setDescription] = useState(playbook?.description ?? "");
  // memoryRead returns a playbook with its frontmatter; the list gives the body alone.
  const [content, setContent] = useState(
    props.kind === "playbook" ? (playbook?.content ?? "") : (stored?.content ?? ""),
  );
  const [saving, setSaving] = useState(false);
  const slug = slugifyBotHandle(name);
  const problem =
    isNew && slug === ""
      ? props.kind === "memory"
        ? gt`Name the note.`
        : gt`Name the playbook.`
      : null;

  const done = (saved: unknown) => {
    setSaving(false);
    if (saved !== null) navigation.goBack();
  };
  const save = async () => {
    if (saving || problem !== null || !canSave) return;
    setSaving(true);
    if (props.kind === "playbook") {
      done(
        await settleSwarmBotCommand(
          savePlaybook({
            environmentId: props.environmentId,
            input: {
              botId: props.botId,
              slug: playbook?.slug ?? slug,
              title: name.trim() || (playbook?.title ?? slug),
              description: description.trim() || null,
              content,
              expectedSha256: stored?.sha256 ?? null,
            },
          }),
          gt`Could not save the playbook`,
        ),
      );
      return;
    }
    // IDENTITY.md is the bot's role; saving it through the bot keeps the two from drifting apart.
    done(
      isIdentity
        ? await settleSwarmBotCommand(
            updateBot({
              environmentId: props.environmentId,
              input: { id: props.botId, rolePrompt: content },
            }),
            gt`Could not save the note`,
          )
        : await settleSwarmBotCommand(
            writeMemoryFile({
              environmentId: props.environmentId,
              input: {
                botId: props.botId,
                relativePath: stored?.relativePath ?? `topics/${slug}.md`,
                content,
                expectedSha256: stored?.sha256 ?? null,
              },
            }),
            gt`Could not save the note`,
          ),
    );
  };
  const restoreRole = async () => {
    if (saving || bot === null || !canUpdateBot) return;
    setSaving(true);
    done(
      await settleSwarmBotCommand(
        updateBot({
          environmentId: props.environmentId,
          input: { id: props.botId, rolePrompt: bot.rolePrompt },
        }),
        gt`Could not restore the role`,
      ),
    );
  };
  const confirmDelete = () => {
    if (saving || !canDelete) return;
    const targetName =
      props.kind === "playbook" ? (playbook?.title ?? "") : (stored?.relativePath ?? "");
    Dialog.confirm({
      title:
        props.kind === "playbook"
          ? gt`Delete playbook "${{ title: targetName }}"?`
          : gt`Delete ${{ path: targetName }}?`,
      message:
        props.kind === "playbook"
          ? gt`This permanently removes the playbook from this bot.`
          : gt`This permanently removes this topic note from this bot's memory.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        setSaving(true);
        if (props.kind === "playbook" && playbook !== null) {
          void settleSwarmBotCommand(
            deletePlaybook({
              environmentId: props.environmentId,
              input: {
                botId: props.botId,
                slug: playbook.slug,
                ...(stored?.sha256 === undefined ? {} : { expectedSha256: stored.sha256 }),
              },
            }),
            gt`Could not delete the playbook`,
          ).then(done);
          return;
        }
        if (stored !== null) {
          void settleSwarmBotCommand(
            deleteMemoryFile({
              environmentId: props.environmentId,
              input: {
                botId: props.botId,
                relativePath: stored.relativePath,
                expectedSha256: stored.sha256,
              },
            }),
            gt`Could not delete the note`,
          ).then(done);
        }
      },
    });
  };

  const title = isNew
    ? props.kind === "memory"
      ? gt`New memory note`
      : gt`New playbook`
    : props.kind === "playbook"
      ? (playbook?.title ?? "")
      : (stored?.relativePath ?? "");
  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={title}
        {...(bot ? { subtitle: `@${bot.handle}` } : {})}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <ScreenContent backgroundColor={palette.ground}>
        <ScrollView
          style={{ backgroundColor: palette.ground }}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
            padding: 16,
            paddingBottom: insets.bottom + 96,
            gap: 14,
          }}
        >
          {isIdentity ? (
            <Text className="text-sm" style={{ color: palette.inkMuted }}>
              {gt`This is the bot's role. It reads it before every turn.`}
            </Text>
          ) : null}
          {isIdentity && memory.data?.identityDrift ? (
            <View style={{ gap: 10 }}>
              <Text className="text-sm" style={{ color: palette.honeyInk }}>
                {gt`This file was changed outside Swarmcode. Save to make this text the bot's role, or restore the role it had.`}
              </Text>
              {canUpdateBot ? (
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Restore the role`}
                  disabled={saving}
                  onPress={() => void restoreRole()}
                />
              ) : null}
            </View>
          ) : null}
          {isNew || props.kind === "playbook" ? (
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={
                props.kind === "memory" ? gt`Release process` : gt`Weekly dependency check`
              }
              maxLength={160}
              accessibilityLabel={props.kind === "memory" ? gt`Note name` : gt`Playbook name`}
            />
          ) : null}
          {props.kind === "playbook" ? (
            <TextInput
              value={description}
              onChangeText={setDescription}
              placeholder={gt`When to run it, in one line`}
              accessibilityLabel={gt`Description`}
            />
          ) : null}
          {isNew && slug !== "" ? (
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {props.kind === "memory"
                ? gt`Saved as topics/${{ slug }}.md`
                : gt`Saved as playbooks/${{ slug }}.md`}
            </Text>
          ) : null}
          <TextInput
            value={content}
            onChangeText={setContent}
            multiline
            textAlignVertical="top"
            autoCapitalize="sentences"
            style={{ minHeight: 320 }}
            placeholder={
              props.kind === "memory"
                ? gt`What the bot should remember.`
                : gt`The steps the bot follows when it runs this playbook.`
            }
            accessibilityLabel={gt`Content`}
          />
          {problem !== null && name.length > 0 ? (
            <Text className="text-sm" style={{ color: palette.nectar }}>
              {problem}
            </Text>
          ) : null}
          {canSave ? (
            <SwarmBotButton
              label={gt`Save`}
              disabled={problem !== null}
              loading={saving}
              onPress={() => void save()}
            />
          ) : null}
          {canDelete ? (
            <SwarmBotButton
              tone="quiet"
              label={props.kind === "playbook" ? gt`Delete playbook` : gt`Delete note`}
              disabled={saving}
              onPress={confirmDelete}
            />
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
