import { Pressable, View } from "react-native";

import { cn } from "../../lib/cn";
import { KEYCAP_LIP_SHADOW, NOLI_RADIUS } from "../../lib/designLanguage";
import type { ThemedSwitchProps } from "./NativeSwitch.types";

const THUMB = 24;
const TRACK_WIDTH = THUMB * 2 - 2;

/**
 * Noli's switch is a rocker (noli/docs/internals/11_design-language.md): a square track and a
 * square key that sits left when off and right, lit, when on. It jumps; it does not slide.
 */
export function RockerSwitch(props: ThemedSwitchProps) {
  const on = Boolean(props.value);
  return (
    <Pressable
      disabled={props.disabled}
      onPress={() => props.onValueChange?.(!on)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: Boolean(props.disabled) }}
      hitSlop={8}
      testID={props.testID}
      style={props.style}
    >
      {({ pressed }) => (
        <View
          className={cn(
            "justify-center border p-px",
            on ? "border-primary bg-screen" : "border-input-border bg-subtle",
            props.disabled && "opacity-60",
          )}
          style={{
            width: TRACK_WIDTH,
            height: THUMB + 4,
            borderRadius: NOLI_RADIUS.control,
            boxShadow: [
              { offsetX: 0, offsetY: 1, blurRadius: 0, color: "rgba(0, 0, 0, 0.18)", inset: true },
            ],
          }}
        >
          <View
            className={on ? "bg-primary" : "bg-icon-muted"}
            style={{
              width: pressed ? THUMB + 3 : THUMB,
              height: THUMB,
              borderRadius: 1,
              alignSelf: on ? "flex-end" : "flex-start",
              boxShadow: KEYCAP_LIP_SHADOW,
            }}
          />
        </View>
      )}
    </Pressable>
  );
}
