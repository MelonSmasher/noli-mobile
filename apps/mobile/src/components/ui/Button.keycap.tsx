import { useState, type ReactNode } from "react";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { Platform, Pressable } from "react-native";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { cn } from "../../lib/cn";
import { FocusMark, useFocusMark } from "./FocusMark";
import { KeycapLip } from "./KeycapLip";
import { useAndroidControlSizing } from "./useAndroidControlSizing";

export interface ButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  /** A mark that is not a system symbol, such as a provider's logo; shown in place of `icon`. */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly accessibilityHint?: string;
  readonly loading?: boolean;
  readonly tone?: "primary" | "secondary" | "danger" | "text" | "contrast";
  readonly fullWidth?: boolean;
  readonly size?: "default" | "compact";
}

// Fill, label ink, icon tint and focus mark. On a filled key the focus colour can match the
// fill, so the mark takes the label's ink.
const TONE_CLASS_NAMES = {
  contrast: ["bg-foreground", "text-screen", "accent-screen", "border-screen"],
  primary: [
    "bg-primary",
    "text-primary-foreground",
    "accent-primary-foreground",
    "border-primary-foreground",
  ],
  secondary: [
    "bg-secondary",
    "text-secondary-foreground",
    "accent-secondary-foreground",
    "border-secondary-foreground",
  ],
  danger: [
    "bg-danger",
    "text-danger-foreground",
    "accent-danger-foreground",
    "border-danger-foreground",
  ],
  text: ["bg-transparent", "text-primary-text", "accent-primary-text", undefined],
} as const;

export function Button(props: ButtonProps) {
  const [pressed, setPressed] = useState(false);
  const [containerClassName, labelClassName, iconTintClassName, focusClassName] =
    TONE_CLASS_NAMES[props.tone ?? "secondary"];
  const { mediumIconSize } = useAndroidControlSizing();
  const disabled = Boolean(props.disabled || props.loading);
  const focus = useFocusMark({});
  return (
    <Pressable
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center justify-center gap-2 overflow-hidden rounded-sm active:opacity-70",
        props.size === "compact"
          ? "min-h-10 px-5 android:min-h-[48px]"
          : "min-h-[44px] px-6 android:min-h-[48px]",
        props.fullWidth ? "w-full" : "self-start",
        disabled ? "bg-subtle-strong" : containerClassName,
        props.disabled && "opacity-50",
      )}
    >
      {props.loading ? (
        <AppActivityIndicator colorClassName="accent-foreground-muted" />
      ) : props.leading && Platform.OS !== "android" ? (
        props.leading
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={Platform.OS === "android" ? mediumIconSize : 18}
          tintColorClassName={disabled ? "accent-foreground-muted" : iconTintClassName}
        />
      ) : null}
      <AppText
        className={cn(
          "min-w-0 shrink text-center font-chrome-medium text-chrome",
          disabled ? "text-foreground-muted" : labelClassName,
        )}
      >
        {props.label}
      </AppText>
      {/* A keycap: its lip shows at rest and drops while pressed (Noli's design language). */}
      <KeycapLip hidden={props.tone === "text" || disabled || pressed} />
      <FocusMark visible={focus.focused} className={focusClassName} />
    </Pressable>
  );
}
