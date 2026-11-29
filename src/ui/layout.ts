import { useMemo } from "react";
import { useWindowDimensions } from "react-native";

/**
 * The only module that reads the window size (lint enforces it). v1 lays out
 * one column for a portrait phone; #8 adds tablet, foldable
 * and landscape splits here, so screens ask for a layout rather than measuring
 * the window or assuming a width or orientation.
 */
export interface WindowLayout {
  readonly width: number;
  readonly height: number;
  /** System text scale (iOS Dynamic Type / Android font scale). */
  readonly fontScale: number;
  readonly orientation: "portrait" | "landscape";
  /** v1 always lays out a single column; #8 introduces "split". */
  readonly columns: "single";
  /** Accessibility text sizes: rows stack trailing detail under the label. */
  readonly stackRowDetail: boolean;
}

/** fontScale at which row detail moves under the label (T3 `ListRowLayout`). */
const STACK_DETAIL_SCALE = 1.5;

export function layoutFor(width: number, height: number, fontScale: number): WindowLayout {
  return {
    width,
    height,
    fontScale,
    orientation: width > height ? "landscape" : "portrait",
    columns: "single",
    stackRowDetail: fontScale >= STACK_DETAIL_SCALE,
  };
}

export function useWindowLayout(): WindowLayout {
  const { width, height, fontScale } = useWindowDimensions();
  return useMemo(() => layoutFor(width, height, fontScale), [width, height, fontScale]);
}
