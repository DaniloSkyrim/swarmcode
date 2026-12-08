// Fork: shared Nitro UI building blocks for Swarm v2 and Bots x Swarm unification screens.
// Uses only nitro-ui-renderer and apps/mobile-nitro/src/ui/* with zero continuous GPU animations.
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import type { ReactNode } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../../ui/theme.ts";

export type SwarmTone = "neutral" | "primary" | "success" | "warning" | "danger" | "muted";

export function resolveSwarmToneColors(theme: Theme, tone: SwarmTone) {
  switch (tone) {
    case "primary":
      return {
        background: themeColorWithAlpha(theme.primary, 0.14),
        border: themeColorWithAlpha(theme.primary, 0.32),
        foreground: theme.primaryText,
      };
    case "success":
      return {
        background: themeColorWithAlpha(theme.done, 0.14),
        border: themeColorWithAlpha(theme.done, 0.3),
        foreground: theme.done,
      };
    case "warning":
      return {
        background: theme.warningBackground,
        border: theme.warningBorder,
        foreground: theme.warningForeground,
      };
    case "danger":
      return {
        background: theme.dangerBackground,
        border: theme.dangerBorder,
        foreground: theme.danger,
      };
    case "muted":
      return {
        background: theme.subtle,
        border: theme.borderSubtle,
        foreground: theme.secondary,
      };
    case "neutral":
      return {
        background: theme.cardAlt,
        border: theme.border,
        foreground: theme.foreground,
      };
  }
}

export function SwarmBadge(props: {
  readonly label: string;
  readonly tone?: SwarmTone;
  readonly icon?: string;
}) {
  const theme = useTheme();
  const colors = resolveSwarmToneColors(theme, props.tone ?? "muted");
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8,
        paddingRight: 8,
        paddingTop: 3,
        paddingBottom: 3,
        borderWidth: 1,
      }}
      style={{
        background: colors.background,
        borderColor: colors.border,
        cornerRadius: 8,
      }}
    >
      {props.icon ? <Icon name={props.icon} size={11} color={colors.foreground} /> : null}
      <Text fontSize={11} fontWeight="semibold" color={colors.foreground} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

export function SwarmCard(props: {
  readonly children: ReactNode;
  readonly tone?: "default" | "warning" | "danger" | "primary";
  readonly padding?: number;
  readonly gap?: number;
}) {
  const theme = useTheme();
  const padding = props.padding ?? 14;
  const gap = props.gap ?? 10;
  const style =
    props.tone === "warning"
      ? { background: theme.warningBackground, borderColor: theme.warningBorder, cornerRadius: 18 }
      : props.tone === "danger"
        ? { background: theme.dangerBackground, borderColor: theme.dangerBorder, cornerRadius: 18 }
        : props.tone === "primary"
          ? {
              background: themeColorWithAlpha(theme.primary, 0.08),
              borderColor: themeColorWithAlpha(theme.primary, 0.28),
              cornerRadius: 18,
            }
          : {
              background: theme.groupedCard,
              borderColor: theme.borderSubtle,
              cornerRadius: 18,
            };

  return (
    <View
      layout={{
        paddingLeft: padding,
        paddingRight: padding,
        paddingTop: padding,
        paddingBottom: padding,
        gap,
        borderWidth: 1,
      }}
      style={style}
    >
      {props.children}
    </View>
  );
}

export function SwarmChip(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly tone?: SwarmTone;
  readonly icon?: string;
}) {
  const theme = useTheme();
  const disabled = props.disabled === true;
  const selected = props.selected === true;
  const effectiveTone: SwarmTone = props.tone ?? (selected ? "primary" : "neutral");
  const colors = resolveSwarmToneColors(theme, effectiveTone);
  const background = disabled
    ? theme.subtle
    : selected && props.tone === undefined
      ? theme.primary
      : colors.background;
  const borderColor = disabled
    ? theme.borderSubtle
    : selected && props.tone === undefined
      ? theme.primary
      : colors.border;
  const foreground = disabled
    ? theme.tertiary
    : selected && props.tone === undefined
      ? theme.primaryForeground
      : colors.foreground;

  return (
    <Pressable
      onPress={() => {
        if (!disabled) props.onPress();
      }}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        minHeight: 32,
        paddingLeft: 11,
        paddingRight: 11,
        paddingTop: 5,
        paddingBottom: 5,
        borderWidth: 1,
      }}
      style={{
        background,
        borderColor,
        cornerRadius: 16,
      }}
    >
      {props.icon ? <Icon name={props.icon} size={13} color={foreground} /> : null}
      <Text fontSize={12} fontWeight="semibold" color={foreground} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  );
}

export function SwarmProgressBar(props: {
  readonly percent: number;
  readonly tone?: "primary" | "success" | "warning" | "danger";
  readonly height?: number;
}) {
  const theme = useTheme();
  const clamped = Math.max(0, Math.min(100, Math.round(props.percent)));
  const height = props.height ?? 6;
  const fillColor =
    props.tone === "danger"
      ? theme.danger
      : props.tone === "warning"
        ? theme.warning
        : props.tone === "success"
          ? theme.done
          : theme.primary;

  return (
    <View
      layout={{
        height,
        width: "100%",
        flexDirection: "row",
        overflow: "hidden",
      }}
      style={{
        background: theme.subtleStrong,
        cornerRadius: height / 2,
      }}
    >
      {clamped > 0 ? (
        <View
          layout={{
            flex: clamped,
            height,
          }}
          style={{
            background: fillColor,
            cornerRadius: height / 2,
          }}
        />
      ) : null}
      {clamped < 100 ? <View layout={{ flex: 100 - clamped, height }} /> : null}
    </View>
  );
}

export function SwarmField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  readonly minHeight?: number;
  readonly helperText?: string;
}) {
  const theme = useTheme();
  const multiline = props.multiline === true;
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
        {props.label}
      </Text>
      <View
        layout={{
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: multiline ? 8 : 0,
          paddingBottom: multiline ? 8 : 0,
          borderWidth: 1,
        }}
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 12,
        }}
      >
        <TextInput
          defaultValue={props.value}
          multiline={multiline}
          placeholder={props.placeholder ?? ""}
          onTextChanged={(event) => props.onChangeText(event.text)}
          layout={multiline ? { minHeight: props.minHeight ?? 84 } : { height: 42 }}
        />
      </View>
      {props.helperText ? (
        <Text fontSize={11} color={theme.muted} numberOfLines={0}>
          {props.helperText}
        </Text>
      ) : null}
    </View>
  );
}

export function SwarmSectionHeader(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly trailing?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text fontSize={15} fontWeight="bold" color={theme.foreground} numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.trailing}
    </View>
  );
}

export function SwarmEmptyState(props: {
  readonly icon: string;
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <SwarmCard padding={20} gap={8}>
      <View layout={{ alignItems: "center", gap: 8 }}>
        <Icon name={props.icon} size={24} color={theme.iconMuted} />
        <Text fontSize={15} fontWeight="semibold" color={theme.foreground} textAlign="center">
          {props.title}
        </Text>
        {props.description ? (
          <Text
            fontSize={13}
            lineHeight={18}
            color={theme.secondary}
            textAlign="center"
            numberOfLines={0}
          >
            {props.description}
          </Text>
        ) : null}
        {props.action}
      </View>
    </SwarmCard>
  );
}
