import { useEffectEvent, useState } from "react";
import { I18nManager, Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

import { cn } from "../../lib/cn";
import { NOLI_RADIUS } from "../../lib/designLanguage";
import { FocusMark, useFocusMark } from "./FocusMark";
import { KeycapLip } from "./KeycapLip";
import { createRockerTouch, rockerValueAfterDrag } from "./rockerTouch";
import type { ThemedSwitchProps } from "./ThemedSwitch.types";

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
  // A drag sets the switch by its direction from where the finger first touched, mirrored in RTL;
  // a press that ends a drag does not flip it back (rockerTouch.ts). The gesture is built once and
  // reaches the switch's latest state through an effect event.
  const onDragEnd = useEffectEvent((displacementX: number) => {
    const next = rockerValueAfterDrag(on, displacementX, I18nManager.isRTL);
    if (!props.disabled && next !== null) props.onValueChange?.(next);
  });
  const [touch] = useState(() => createRockerTouch());
  const [drag] = useState(() =>
    Gesture.Pan()
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12])
      .hitSlop(HIT_SLOP)
      .runOnJS(true)
      .onBegin((event) => touch.begin(event.x))
      .onStart(() => touch.start())
      .onEnd((event, success) => {
        if (success) onDragEnd(touch.displacement(event.x));
      }),
  );
  return (
    <GestureDetector gesture={drag}>
      <Pressable
        disabled={props.disabled}
        onPress={() => {
          if (!touch.consumeDrag()) props.onValueChange?.(!on);
        }}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.accessibilityHint}
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled: Boolean(props.disabled) }}
        hitSlop={HIT_SLOP}
        onPressIn={() => setPressed(true)}
        onPressOut={() => {
          setPressed(false);
          touch.endTouch();
        }}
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
            {/* The lit key is the focus colour's hue, so the key carries its own mark in its ink. */}
            {on ? (
              <FocusMark visible={focus.focused} radius={1} className="border-primary-foreground" />
            ) : null}
          </View>
          <FocusMark visible={focus.focused} />
        </View>
      </Pressable>
    </GestureDetector>
  );
}
