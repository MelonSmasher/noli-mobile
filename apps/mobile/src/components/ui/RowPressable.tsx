import type { ComponentProps, ReactNode } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";

import { cn } from "../../lib/cn";
import { useHoverGesture } from "../../lib/useHoverGesture";
import { FocusMark, useFocusMark } from "./FocusMark";

export function RowPressable({
  children,
  className,
  interactionClassName = "bg-row-hover",
  interactionOpacity = 1,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly interactionClassName?: string;
  readonly interactionOpacity?: number;
}) {
  const { hovered, hoverGesture } = useHoverGesture(props.disabled ?? false);
  const focus = useFocusMark(props);
  return (
    <GestureDetector gesture={hoverGesture}>
      <Pressable
        {...props}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        className={cn("relative overflow-hidden", className)}
      >
        {() => (
          <>
            <View
              pointerEvents="none"
              className={cn("absolute inset-0", interactionClassName)}
              style={{ opacity: props.disabled || !hovered ? 0 : interactionOpacity }}
            />
            {children}
            <FocusMark visible={focus.focused} radius={0} />
          </>
        )}
      </Pressable>
    </GestureDetector>
  );
}
