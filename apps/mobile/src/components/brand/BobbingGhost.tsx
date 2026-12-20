import type { ReactNode } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { SymbolView } from "../ui/AppSymbol";
import { brandClock } from "./clock";
import { useMotif } from "./useMotif";

/**
 * The ghost for running sub-agents: it bobs down and up on the brand clock while on screen, and
 * rests still off screen or under reduced motion, as web's does. Decoration: its parent names it.
 */
export function BobbingGhost(props: {
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const animate = useMotif();
  const ghost = (
    <SymbolView name="ghost" size={props.size} tintColorClassName={props.tintColorClassName} />
  );
  return animate ? (
    <Bobbing size={props.size}>{ghost}</Bobbing>
  ) : (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {ghost}
    </View>
  );
}

// Only a moving ghost has an animated style, so a still one costs nothing while the clock runs.
function Bobbing(props: { readonly size: number; readonly children: ReactNode }) {
  const { size } = props;
  // Reads only the ghost's stepped offset, so the mapper runs on a step, not every frame.
  const offset = brandClock.ghost;
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value * size }] }));
  return (
    <Animated.View
      style={style}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {props.children}
    </Animated.View>
  );
}
