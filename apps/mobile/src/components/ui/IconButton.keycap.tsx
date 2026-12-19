import type { IconButtonProps } from "./IconButton.types";
import { cn } from "../../lib/cn";
import { Pressable } from "react-native";

import { SymbolView } from "./AppSymbol";
import { KEYCAP_LIP_SHADOW } from "../../lib/designLanguage";
import { FocusMark, useFocusMark } from "./FocusMark";

const VARIANT_CLASS_NAMES = {
  standard: ["", "accent-foreground"],
  primary: ["rounded-sm bg-primary", "accent-primary-foreground"],
  danger: ["rounded-sm bg-danger", "accent-danger-foreground"],
  tonal: ["rounded-sm bg-secondary", "accent-secondary-foreground"],
} as const;

export function IconButton(props: IconButtonProps) {
  const variant = props.variant ?? "standard";
  const [containerClassName, iconTintClassName] = VARIANT_CLASS_NAMES[variant];
  const focus = useFocusMark({});
  return (
    <Pressable
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
      style={({ pressed }) =>
        variant === "standard" || props.disabled || pressed
          ? undefined
          : { boxShadow: KEYCAP_LIP_SHADOW }
      }
      className={cn(
        "size-12 items-center justify-center",
        props.disabled && variant !== "standard"
          ? "rounded-sm bg-subtle-strong"
          : containerClassName,
      )}
    >
      <SymbolView
        name={props.icon}
        size={24}
        tintColorClassName={
          props.disabled
            ? "accent-icon-subtle"
            : variant === "standard"
              ? (props.tintColorClassName ?? iconTintClassName)
              : iconTintClassName
        }
      />
      <FocusMark visible={focus.focused} />
    </Pressable>
  );
}
