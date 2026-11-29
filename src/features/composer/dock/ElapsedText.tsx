import { useContext, useEffect, useReducer, useState } from "react";
import { StyleSheet } from "react-native";

import { AppText, type AppTextProps } from "../../../ui/AppText";
import { elapsedClock, ElapsedVisible, nextElapsedChange } from "./elapsed-clock";

export interface ElapsedTextProps extends Omit<AppTextProps, "children"> {
  /** The elapsed milliseconds at `now` (the elapsed clock's time), or null. */
  readonly elapsed: (now: number) => number | null;
  readonly children: (elapsed: number | null) => string;
  /**
   * Milliseconds until the text shows something else for an elapsed `ms`;
   * `nextElapsedChange` (seconds, then minutes after an hour) by default.
   */
  readonly nextChange?: (ms: number) => number;
}

/**
 * Text showing an elapsed time (desktop SettlingBanner.svelte's ticking
 * spans). Only this text re-renders, and only when what it shows changes
 * (`nextChange`), woken by the shared `elapsedClock` (one timer for
 * every elapsed text), never while the composer is covered or the app is in
 * the background. Digits are tabular so the width holds while it counts.
 */
export function ElapsedText({
  elapsed,
  children,
  nextChange = nextElapsedChange,
  style,
  ...text
}: ElapsedTextProps) {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const [key] = useState(() => ({}));
  const visible = useContext(ElapsedVisible);
  // Read on each render: the text is a function of the clock.
  const value = elapsed(elapsedClock.now());
  useEffect(() => {
    if (!visible || value === null) return;
    elapsedClock.wakeIn(key, nextChange(value), tick);
    return () => elapsedClock.cancel(key);
  });
  return (
    <AppText {...text} style={[styles.tabular, style]}>
      {children(value)}
    </AppText>
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ["tabular-nums"] },
});
