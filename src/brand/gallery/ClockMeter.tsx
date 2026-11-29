import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { MONO_FONT_FAMILY } from "../../fonts";
import { useTheme } from "../../ui/theme";
import { useAppActive, useClockStatus, useScreenFocused } from "../clock/BrandClock";

const SAMPLE_MS = 1000;

/**
 * Diagnostics for the brand gallery: whether the shared clock runs, its
 * frame callbacks per second (one per UI frame while it runs) and the JS
 * thread's frame rate. Samples once a second on the JS thread, only while
 * its screen is focused and the app is in the foreground (the JS frame loop
 * is itself JS work); it adds no UI-thread frame callback of its own.
 */
export function ClockMeter() {
  const { colors } = useTheme();
  const { running, frames } = useClockStatus();
  const [sample, setSample] = useState({ total: 0, perSecond: 0, js: 0 });
  const focused = useScreenFocused();
  const appActive = useAppActive();
  const sampling = focused && appActive;

  useEffect(() => {
    if (!sampling) return undefined;
    let jsFrames = 0;
    let request = requestAnimationFrame(function count() {
      jsFrames += 1;
      request = requestAnimationFrame(count);
    });
    let last = frames.get();
    let lastAt = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const total = frames.get();
      const seconds = (now - lastAt) / 1000;
      setSample({
        total,
        perSecond: Math.round((total - last) / seconds),
        js: Math.round(jsFrames / seconds),
      });
      last = total;
      lastAt = now;
      jsFrames = 0;
    }, SAMPLE_MS);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(request);
    };
  }, [frames, sampling]);

  return (
    <View style={styles.meter} testID="brand.clockMeter">
      <Text style={[styles.text, { color: colors.muted }]} testID="brand.clockMeter.text">
        {`clock ${running ? "running" : "paused"} · ${sample.perSecond} cb/s · ${sample.total} total · JS ${sample.js} fps`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  meter: { paddingHorizontal: 16, paddingVertical: 8 },
  text: { fontFamily: MONO_FONT_FAMILY, fontSize: 12 },
});
