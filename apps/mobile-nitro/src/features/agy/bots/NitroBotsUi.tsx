import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import type { ReactNode } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";

import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../../ui/theme.ts";
import { Switch } from "../../settings/controls.tsx";
import type { BotTone } from "./bots.logic.ts";

export function resolveToneColors(theme: Theme, tone: BotTone) {
  switch (tone) {
    case "working":
      return { fg: theme.working, bg: themeColorWithAlpha(theme.working, 0.14) };
    case "done":
      return { fg: theme.done, bg: themeColorWithAlpha(theme.done, 0.14) };
    case "warning":
      return { fg: theme.warning, bg: themeColorWithAlpha(theme.warning, 0.16) };
    case "danger":
      return { fg: theme.danger, bg: theme.dangerBackground };
    case "merged":
      return { fg: theme.merged, bg: themeColorWithAlpha(theme.merged, 0.14) };
    case "muted":
      return { fg: theme.secondary, bg: theme.subtle };
  }
}

export function StatusPill(props: {
  readonly label: string;
  readonly tone?: BotTone;
  readonly icon?: string;
}) {
  const theme = useTheme();
  const colors = resolveToneColors(theme, props.tone ?? "muted");
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingLeft: 9,
        paddingRight: 9,
        paddingTop: 4,
        paddingBottom: 4,
        alignSelf: "flex-start",
        maxWidth: "100%",
        minWidth: 0,
        flexShrink: 1,
      }}
      style={{ background: colors.bg, cornerRadius: 999 }}
    >
      {props.icon ? <Icon name={props.icon} size={12} color={colors.fg} /> : null}
      <Text
        fontSize={12}
        fontWeight="medium"
        color={colors.fg}
        layout={{ flexShrink: 1 }}
        numberOfLines={1}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function ActionChip(props: {
  readonly label: string;
  readonly icon?: string;
  readonly badge?: string;
  readonly selected?: boolean;
  readonly tone?: "default" | "primary" | "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const disabled = props.disabled === true;
  const selected = props.selected === true;
  const isDanger = props.tone === "danger";
  const isPrimary = selected || props.tone === "primary";
  const bg = disabled
    ? theme.subtleStrong
    : isDanger
      ? theme.dangerBackground
      : isPrimary
        ? theme.primary
        : theme.subtle;
  const fg = disabled
    ? theme.muted
    : isDanger
      ? theme.danger
      : isPrimary
        ? theme.primaryForeground
        : theme.foreground;
  const borderColor = disabled
    ? theme.borderSubtle
    : isDanger
      ? theme.dangerBorder
      : isPrimary
        ? theme.primary
        : theme.border;
  return (
    <Pressable
      onPress={() => {
        if (!disabled) props.onPress();
      }}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 34,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 6,
        paddingBottom: 6,
        borderWidth: 1,
        alignSelf: "flex-start",
      }}
      style={{ background: bg, borderColor, cornerRadius: 17 }}
    >
      {props.icon ? <Icon name={props.icon} size={14} color={fg} /> : null}
      <Text fontSize={13} fontWeight="medium" color={fg} numberOfLines={1}>
        {props.label}
      </Text>
      {props.badge ? (
        <View
          layout={{
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 1,
            paddingBottom: 1,
            minWidth: 18,
            alignItems: "center",
          }}
          style={{
            background: isPrimary
              ? themeColorWithAlpha(theme.primaryForeground, 0.22)
              : theme.primary,
            cornerRadius: 9,
          }}
        >
          <Text fontSize={11} fontWeight="bold" color={theme.primaryForeground} numberOfLines={1}>
            {props.badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function HorizontalChipStrip(props: { readonly children: ReactNode }) {
  return (
    <ScrollView layout={{ flex: undefined, flexDirection: "row", height: 42 }}>
      <ScrollViewContent
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 16,
          paddingRight: 16,
        }}
      >
        {props.children}
      </ScrollViewContent>
    </ScrollView>
  );
}

export function SectionCard(props: {
  readonly title?: string;
  readonly subtitle?: string;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        gap: 10,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 14,
        paddingBottom: 14,
        borderWidth: 1,
      }}
      style={{
        background: theme.groupedCard,
        borderColor: theme.borderSubtle,
        cornerRadius: 18,
      }}
    >
      {props.title !== undefined || props.trailing !== undefined ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            {props.title !== undefined ? (
              <Text fontSize={16} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
                {props.title}
              </Text>
            ) : null}
            {props.subtitle !== undefined ? (
              <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                {props.subtitle}
              </Text>
            ) : null}
          </View>
          {props.trailing}
        </View>
      ) : null}
      {props.children}
    </View>
  );
}

export function InlineField(props: {
  readonly label: string;
  readonly valueKey?: string;
  readonly defaultValue: string;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (text: string) => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
        {props.label}
      </Text>
      <View
        layout={{
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 8,
          paddingBottom: 8,
          borderWidth: 1,
        }}
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 12,
        }}
      >
        <TextInput
          key={props.valueKey}
          defaultValue={props.defaultValue}
          placeholder={props.placeholder ?? ""}
          multiline={props.multiline === true}
          onTextChanged={(change) => props.onChange(change.text)}
          onBeforeTextChange={(edit) => (props.disabled === true ? edit.text : edit.proposedText)}
          layout={props.multiline === true ? { minHeight: 84 } : { minHeight: 28 }}
        />
      </View>
    </View>
  );
}

export function SwitchRow(props: {
  readonly title: string;
  readonly description?: string;
  readonly value: boolean;
  readonly disabled?: boolean;
  readonly onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingTop: 4,
        paddingBottom: 4,
      }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
          {props.title}
        </Text>
        {props.description ? (
          <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
            {props.description}
          </Text>
        ) : null}
      </View>
      <Switch
        value={props.value}
        {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
        onChange={props.onChange}
      />
    </View>
  );
}

export function EmptyCard(props: {
  readonly icon: string;
  readonly title: string;
  readonly detail: string;
  readonly action?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        alignItems: "center",
        gap: 10,
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: 28,
        paddingBottom: 28,
        borderWidth: 1,
      }}
      style={{
        background: theme.groupedCard,
        borderColor: theme.borderSubtle,
        cornerRadius: 20,
      }}
    >
      <Icon name={props.icon} size={32} color={theme.iconMuted} />
      <Text fontSize={17} fontWeight="semibold" color={theme.foreground} textAlign="center">
        {props.title}
      </Text>
      <Text fontSize={14} color={theme.secondary} textAlign="center" numberOfLines={0}>
        {props.detail}
      </Text>
      {props.action}
    </View>
  );
}

export function InlineBanner(props: {
  readonly message: string;
  readonly tone?: "warning" | "danger" | "done" | "working";
}) {
  const theme = useTheme();
  const colors = resolveToneColors(theme, props.tone ?? "warning");
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
      }}
      style={{ background: colors.bg, cornerRadius: 12 }}
    >
      <Icon
        name={props.tone === "done" ? "checkmark.circle" : "exclamationmark.triangle"}
        size={16}
        color={colors.fg}
      />
      <Text fontSize={13} color={colors.fg} numberOfLines={0} layout={{ flex: 1 }}>
        {props.message}
      </Text>
    </View>
  );
}
