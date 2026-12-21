import { useState } from "react";
import { View, type NativeSyntheticEvent, type TargetedEvent } from "react-native";

import { FOCUS_MARK, NOLI_RADIUS } from "../../lib/designLanguage";
import { cn } from "../../lib/cn";

type FocusHandler = (event: NativeSyntheticEvent<TargetedEvent>) => void;

/** Tracks keyboard focus on a pressable, passing the events on to the caller's own handlers. */
export function useFocusMark(handlers: {
  readonly onFocus?: FocusHandler | null;
  readonly onBlur?: FocusHandler | null;
}) {
  const [focused, setFocused] = useState(false);
  return {
    focused,
    onFocus: (event: NativeSyntheticEvent<TargetedEvent>) => {
      setFocused(true);
      handlers.onFocus?.(event);
    },
    onBlur: (event: NativeSyntheticEvent<TargetedEvent>) => {
      setFocused(false);
      handlers.onBlur?.(event);
    },
  };
}

/** Focus is one mark: a 2px dotted rectangle inside the control (Noli's design language). */
export function FocusMark(props: {
  readonly visible: boolean;
  readonly radius?: number;
  /** A border colour class for the mark on a fill the focus colour would vanish into. */
  readonly className?: string;
}) {
  if (!props.visible) return null;
  return (
    <View
      pointerEvents="none"
      className={cn("absolute inset-0 border-instrument-focus", props.className)}
      style={{
        borderWidth: FOCUS_MARK.width,
        borderStyle: FOCUS_MARK.style,
        borderRadius: props.radius ?? NOLI_RADIUS.control,
      }}
    />
  );
}
