// Fork: Swarm Bot's buttons: honey for the one thing to do next, quiet wax for the rest.
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useSwarmBotPalette } from "./swarm-bot-palette";

export function SwarmBotButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone?: "honey" | "quiet" | "danger";
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly flex?: boolean;
}) {
  const palette = useSwarmBotPalette();
  const tone = props.tone ?? "honey";
  const disabled = Boolean(props.disabled || props.loading);
  const text =
    tone === "honey" ? palette.onHoney : tone === "danger" ? palette.nectar : palette.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flex: props.flex ? 1 : undefined,
        minHeight: 46,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingHorizontal: 18,
        borderRadius: 999,
        borderWidth: tone === "honey" ? 0 : 1,
        borderColor: palette.wax,
        backgroundColor:
          tone === "honey" ? palette.honey : pressed ? palette.cellPressed : palette.cell,
        opacity: disabled ? 0.5 : pressed && tone === "honey" ? 0.8 : 1,
      })}
    >
      {props.loading ? <AppActivityIndicator size="small" color={text} /> : null}
      <Text className="font-t3-bold text-base" style={{ color: text }} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** A pick in a row of choices: honey when chosen. */
export function SwarmBotChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly role?: "radio" | "checkbox" | "tab";
  readonly leading?: ReactNode;
  readonly disabled?: boolean;
}) {
  const palette = useSwarmBotPalette();
  const role = props.role ?? "radio";
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={
        role === "checkbox"
          ? { checked: props.selected, disabled: Boolean(props.disabled) }
          : { selected: props.selected, disabled: Boolean(props.disabled) }
      }
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: props.selected ? palette.honey : palette.wax,
        backgroundColor: props.selected ? palette.honey : palette.cell,
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      {props.leading}
      <Text
        className="font-t3-medium text-sm"
        style={{ color: props.selected ? palette.onHoney : palette.ink }}
        numberOfLines={1}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
