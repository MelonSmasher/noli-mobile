import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";

import { MOTION } from "./motion";

export interface TouchableProps extends Omit<PressableProps, "style"> {
  readonly style?: StyleProp<ViewStyle>;
}

/** Pressable with the app's press feedback: opacity 0.7 while pressed, no ripple or scale. */
export function Touchable({ style, disabled, ...props }: TouchableProps) {
  return (
    <Pressable
      disabled={disabled}
      {...props}
      style={({ pressed }) => [style, pressed && !disabled && { opacity: MOTION.pressOpacity }]}
    />
  );
}
