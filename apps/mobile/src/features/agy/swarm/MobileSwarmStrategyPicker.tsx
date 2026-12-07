// Fork: compact composer strategy picker pill + sheet for /swarm, /teamwork, and /boost prompts.
import {
  SWARM_STRATEGY_PRESETS,
  getSwarmStrategyPreset,
  type AgySwarmStrategyPreset,
} from "@t3tools/client-runtime/agy/selectors";
import {
  applySwarmStrategyToComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
} from "@t3tools/client-runtime/agyComposerCommands";
import type { AgySwarmKind, AgySwarmStrategyMode } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { IconButton } from "../../../components/ui/IconButton";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { cn } from "../../../lib/cn";

const KIND_LABELS = {
  swarm: msg({ context: "swarm kind badge" })`Swarm`,
  teamwork: msg({ context: "swarm kind badge" })`Teamwork`,
  boost: msg({ context: "swarm kind badge" })`Boost`,
} as const satisfies Record<AgySwarmKind, string | Msg>;

export interface MobileSwarmStrategyPickerProps {
  readonly draftText: string;
  readonly disabled?: boolean;
  readonly onChangeDraftText: (nextText: string) => void;
}

export function MobileSwarmStrategyPicker(props: MobileSwarmStrategyPickerProps) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const [sheetOpen, setSheetOpen] = useState(false);

  if (!isSwarmBoardComposerText(props.draftText)) {
    return null;
  }

  const activeMode = extractSwarmStrategyFromComposerText(props.draftText);
  const activePreset = activeMode === null ? null : getSwarmStrategyPreset(activeMode);

  const selectStrategy = (nextMode: AgySwarmStrategyMode | null) => {
    if (props.disabled) return;
    void Haptics.selectionAsync();
    const updated = applySwarmStrategyToComposerText(props.draftText, nextMode);
    props.onChangeDraftText(updated);
    setSheetOpen(false);
  };

  return (
    <View testID="mobile-swarm-strategy-picker" className="pb-1.5">
      <View className="flex-row items-center gap-1.5">
        <Pressable
          testID="mobile-swarm-strategy-trigger"
          accessibilityRole="button"
          accessibilityLabel={
            activePreset
              ? gt`Swarm strategy: ${{ label: resolve(activePreset.label) }}`
              : gt`Choose swarm strategy`
          }
          disabled={props.disabled}
          onPress={() => {
            void Haptics.selectionAsync();
            setSheetOpen(true);
          }}
          className={cn(
            "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-70",
            activePreset ? "border-primary/40 bg-primary/10" : "border-border bg-subtle",
            props.disabled && "opacity-45",
          )}
        >
          <SymbolView
            name="flowchart"
            size={13}
            tintColorClassName={activePreset ? "accent-primary" : "accent-foreground-muted"}
          />
          <Text
            numberOfLines={1}
            className={cn(
              "text-xs font-t3-medium",
              activePreset ? "text-primary" : "text-foreground-muted",
            )}
          >
            {activePreset
              ? gt`Strategy: ${{ label: resolve(activePreset.label) }}`
              : gt`Strategy: Auto`}
          </Text>
          <SymbolView
            name="chevron.down"
            size={11}
            tintColorClassName={activePreset ? "accent-primary" : "accent-foreground-muted"}
          />
        </Pressable>

        {activePreset !== null ? (
          <IconButton
            icon="xmark"
            accessibilityLabel={gt`Clear swarm strategy`}
            disabled={props.disabled}
            onPress={() => selectStrategy(null)}
          />
        ) : null}
      </View>

      <Modal
        visible={sheetOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSheetOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Swarm strategy`}
            subtitle={gt`Choose how workers coordinate`}
            onClose={() => setSheetOpen(false)}
          />
          <ScreenContent>
            <ScrollView
              nestedScrollEnabled
              className="flex-1"
              contentContainerClassName="gap-3 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
            >
              <Pressable
                testID="mobile-swarm-strategy-option-auto"
                accessibilityRole="button"
                accessibilityState={{ selected: activeMode === null }}
                onPress={() => selectStrategy(null)}
                className={cn(
                  "gap-1 rounded-2xl border p-3.5 active:opacity-75",
                  activeMode === null
                    ? "border-primary bg-primary/10"
                    : "border-border bg-subtle/70",
                )}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-sm font-t3-bold text-foreground">
                    <T>Auto (default)</T>
                  </Text>
                  {activeMode === null ? (
                    <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
                  ) : null}
                </View>
                <Text className="text-xs text-foreground-muted">
                  <T>Let the coordinator pick the orchestration topology automatically.</T>
                </Text>
              </Pressable>

              {SWARM_STRATEGY_PRESETS.map((preset: AgySwarmStrategyPreset) => {
                const selected = activeMode === preset.mode;
                return (
                  <Pressable
                    key={preset.mode}
                    testID={`mobile-swarm-strategy-option-${preset.mode}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => selectStrategy(preset.mode)}
                    className={cn(
                      "gap-2 rounded-2xl border p-3.5 active:opacity-75",
                      selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                    )}
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                        <Text className="text-sm font-t3-bold text-foreground">
                          {resolve(preset.label)}
                        </Text>
                        <View className="rounded-md bg-screen px-1.5 py-0.5">
                          <Text className="text-[11px] font-t3-medium text-foreground-muted">
                            {resolve(KIND_LABELS[preset.recommendedKind])}
                          </Text>
                        </View>
                      </View>
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      ) : null}
                    </View>
                    <Text className="text-xs text-foreground-muted">
                      {resolve(preset.shortDescription)}
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {preset.defaultStages.map((stage) => (
                        <View key={stage} className="rounded-md bg-screen px-2 py-0.5">
                          <Text className="font-mono text-[11px] text-foreground-muted">
                            {stage}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <Text className="text-[11px] text-foreground-muted">
                      {resolve(preset.providerDiversityHint)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </ScreenContent>
        </View>
      </Modal>
    </View>
  );
}
