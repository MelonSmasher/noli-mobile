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
// A press within this long of the touch ending is that touch's own press.
const TOUCH_PRESS_WINDOW_MS = 250;

/**
 * Noli's switch is a rocker (noli/docs/internals/11_design-language.md): a square track and a
 * square key that sits left when off and right, lit, when on. It jumps; it does not slide. A tap
 * flips it and a sideways drag sets it, as the platform switches did.
 */
export function RockerSwitch(props: ThemedSwitchProps) {
  const on = Boolean(props.value);
  const [pressed, setPressed] = useState(false);
  const focus = useFocusMark({});
  // A drag sets the switch by its direction from the touch-down point, since the pan's own
  // translation restarts when it activates; RTL mirrors it as it does the key. The gesture's
  // callbacks share one object so a quick flick reads it before any render, and a drag never also
  // counts as a tap where the platform does not cancel the press.
  const onDragEnd = useEffectEvent((displacementX: number) => {
    if (props.disabled || displacementX === 0) return;
    const next = I18nManager.isRTL ? displacementX < 0 : displacementX > 0;
    if (next !== on) props.onValueChange?.(next);
  });
  const [{ drag, endTouch, consumeDrag }] = useState(() => {
    const shared = { startX: 0, dragged: false, releasedAt: -Infinity };
    return {
      // Marks the end of a touch; a press straight after it comes from that touch.
      endTouch: () => {
        shared.releasedAt = Date.now();
      },
      // True for a press that ends a drag. A screen reader's or keyboard's activation follows no
      // touch, so it always counts.
      consumeDrag: () => {
        const dragged = shared.dragged;
        shared.dragged = false;
        return dragged && Date.now() - shared.releasedAt < TOUCH_PRESS_WINDOW_MS;
      },
      drag: Gesture.Pan()
        .activeOffsetX([-8, 8])
        .failOffsetY([-12, 12])
        .hitSlop(HIT_SLOP)
        .runOnJS(true)
        .onBegin((event) => {
          shared.startX = event.x;
          shared.dragged = false;
        })
        .onStart(() => {
          shared.dragged = true;
        })
        .onEnd((event, success) => {
          if (success) onDragEnd(event.x - shared.startX);
        }),
    };
  });
  return (
    <GestureDetector gesture={drag}>
      <Pressable
        disabled={props.disabled}
        onPress={() => {
          if (!consumeDrag()) props.onValueChange?.(!on);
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
          endTouch();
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
          </View>
          {/* The lit key is the focus colour's hue, so the mark takes the key's ink while on. */}
          <FocusMark
            visible={focus.focused}
            className={on ? "border-primary-foreground" : undefined}
          />
        </View>
      </Pressable>
    </GestureDetector>
  );
}
