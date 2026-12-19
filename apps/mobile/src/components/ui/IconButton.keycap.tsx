import { useState } from "react";
import type { IconButtonProps } from "./IconButton.types";
import { cn } from "../../lib/cn";
import { Platform, Pressable } from "react-native";

import { SymbolView } from "./AppSymbol";
import { FocusMark, useFocusMark } from "./FocusMark";
import { KeycapLip } from "./KeycapLip";
import { useAndroidControlSizing } from "./useAndroidControlSizing";

// Fill, icon tint and focus mark; on a filled key the mark takes the icon's ink.
const VARIANT_CLASS_NAMES = {
  standard: ["", "accent-foreground", undefined],
  primary: ["rounded-sm bg-primary", "accent-primary-foreground", "border-primary-foreground"],
  danger: ["rounded-sm bg-danger", "accent-danger-foreground", "border-danger-foreground"],
  tonal: ["rounded-sm bg-secondary", "accent-secondary-foreground", "border-secondary-foreground"],
} as const;

export function IconButton(props: IconButtonProps) {
  const [pressed, setPressed] = useState(false);
  const variant = props.variant ?? "standard";
  const [containerClassName, iconTintClassName, focusClassName] = VARIANT_CLASS_NAMES[variant];
  const focus = useFocusMark({});
  const { iconSize, buttonSize } = useAndroidControlSizing();
  const android = Platform.OS === "android";
  return (
    <Pressable
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
      style={android ? { width: buttonSize, height: buttonSize } : undefined}
      className={cn(
        "size-12 items-center justify-center overflow-hidden active:opacity-70",
        props.disabled && variant !== "standard"
          ? "rounded-sm bg-subtle-strong"
          : containerClassName,
      )}
    >
      <SymbolView
        // Android's overflow action is the vertical ellipsis, as its Material button drew it.
        name={
          android && props.icon === "ellipsis"
            ? { ios: "ellipsis", android: "more_vert" }
            : props.icon
        }
        size={android ? iconSize * (props.iconScale ?? 1) : 24}
        tintColorClassName={
          props.disabled
            ? "accent-icon-subtle"
            : variant === "standard"
              ? (props.tintColorClassName ?? iconTintClassName)
              : iconTintClassName
        }
      />
      <KeycapLip hidden={variant === "standard" || props.disabled || pressed} />
      <FocusMark visible={focus.focused} className={focusClassName} />
    </Pressable>
  );
}
