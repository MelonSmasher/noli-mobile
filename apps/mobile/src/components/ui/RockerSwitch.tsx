import { useEffectEvent, useState } from "react";
import { I18nManager, Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

import { cn } from "../../lib/cn";
import { NOLI_RADIUS } from "../../lib/designLanguage";
import { FocusMark, useFocusMark } from "./FocusMark";
import { KeycapLip } from "./KeycapLip";
import type { ThemedSwitchProps } from "./NativeSwitch.types";

const THUMB = 24;
const TRACK_WIDTH = THUMB * 2 - 2;
const TRACK_HEIGHT = THUMB + 4;
// At least 48 tall to touch, as the platform switches were.
const HIT_SLOP = { top: 10, bottom: 10, left: 6, right: 6 };

/**
 * Noli's switch is a rocker (noli/docs/internals/11_design-language.md): a square track and a
 * square key that sits left when off and right, lit, when on. It jumps; it does not slide. A tap
 * flips it and a sideways drag sets it, as the platform switches did.
 */
export function RockerSwitch(props: ThemedSwitchProps) {
  const on = Boolean(props.value);
  const [pressed, setPressed] = useState(false);
  const focus = useFocusMark({});
  // A drag sets the switch by its direction from where the finger first touched (the pan's own
  // translation restarts when it activates), mirrored in RTL as the key is. The gesture is built
  // once (as upstream's drag handles are); its callbacks run on JS and reach the switch's latest
  // state through React state and an effect event, not a shared closure.
  const [dragStartX, setDragStartX] = useState(0);
  const onDragEnd = useEffectEvent((x: number) => {
    const displacementX = x - dragStartX;
    if (props.disabled || displacementX === 0) return;
    const next = I18nManager.isRTL ? displacementX < 0 : displacementX > 0;
    if (next !== on) props.onValueChange?.(next);
  });
  const [drag] = useState(() =>
    Gesture.Pan()
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12])
      .hitSlop(HIT_SLOP)
      .runOnJS(true)
      .onBegin((event) => setDragStartX(event.x))
      .onEnd((event, success) => {
        if (success) onDragEnd(event.x);
      }),
  );
  return (
    <GestureDetector gesture={drag}>
      <Pressable
        disabled={props.disabled}
        onPress={() => props.onValueChange?.(!on)}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.accessibilityHint}
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled: Boolean(props.disabled) }}
        hitSlop={HIT_SLOP}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        testID={props.testID}
        style={props.style}
      >
        <View
          className={cn(
            "justify-center border p-px",
            on ? "border-primary/60 bg-screen" : "border-input-border bg-subtle",
            props.disabled && "opacity-60",
          )}
          style={{ width: TRACK_WIDTH, height: TRACK_HEIGHT, borderRadius: NOLI_RADIUS.control }}
        >
          <View
            className={cn("overflow-hidden", on ? "bg-primary" : "bg-icon-muted")}
            style={{
              width: pressed ? THUMB + 3 : THUMB,
              height: THUMB,
              borderRadius: 1,
              alignSelf: on ? "flex-end" : "flex-start",
            }}
          >
            <KeycapLip />
          </View>
          <FocusMark visible={focus.focused} />
        </View>
      </Pressable>
    </GestureDetector>
  );
}
