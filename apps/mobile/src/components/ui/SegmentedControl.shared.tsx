import { useState } from "react";
import { I18nManager, Platform, Pressable, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";

import { cn } from "../../lib/cn";
import { segmentedControlColors } from "./segmentedControlColors";
import { computeSegmentWidths, SEGMENT_MIN_FONT_SCALE, segmentsWrap } from "./segmentLayout";
import { AppText } from "./AppText";
import { useControlTheme } from "./useControlTheme";
import type { SegmentedControlProps } from "./SegmentedControl.types";

export type { SegmentedControlProps } from "./SegmentedControl.types";

export function SegmentedControl<Value extends string | number>(
  props: SegmentedControlProps<Value>,
) {
  const { colorScheme, colors } = useControlTheme();
  // Only the width shapes the segments, so a height-only layout change doesn't render again.
  const [width, setWidth] = useState(0);
  const optionsKey = `${props.size ?? "default"}\0${props.options.map((option) => option.label).join("\0")}`;
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly widths: Readonly<Record<number, number>>;
  }>({ key: optionsKey, widths: {} });
  const innerWidth = Math.max(0, width - 6);
  const reduceMotion = useReducedMotion();
  const selectedIndex = props.options.findIndex((option) => option.value === props.selected);
  const activeWidths = measured.key === optionsKey ? measured.widths : {};
  const allMeasured =
    props.options.length > 0 &&
    props.options.every((_, index) => typeof activeWidths[index] === "number");
  const measuredWidths = allMeasured ? props.options.map((_, index) => activeWidths[index]!) : null;
  // Labels too long for one row even shrunk wrap onto more rows at their natural width.
  const wraps = segmentsWrap(innerWidth, measuredWidths);
  const segmentWidths = wraps
    ? []
    : computeSegmentWidths(innerWidth, props.options.length, measuredWidths);
  const segmentOffsets: number[] = [];
  let runningOffset = 0;
  for (const segmentWidth of segmentWidths) {
    segmentOffsets.push(runningOffset);
    runningOffset += segmentWidth;
  }
  const direction = I18nManager.isRTL ? -1 : 1;
  // The index animates, not the offset, so a resize moves the selection without sliding it.
  const selectedPosition = useDerivedValue(() =>
    withTiming(selectedIndex, { duration: reduceMotion ? 0 : 160 }),
  );
  const selectionStyle = useAnimatedStyle(() => {
    const count = segmentWidths.length;
    if (count === 0) {
      return { width: 0, transform: [{ translateX: 0 }] };
    }
    const clamped = Math.max(0, Math.min(count - 1, selectedPosition.value));
    const lower = Math.floor(clamped);
    const upper = Math.ceil(clamped);
    const progress = clamped - lower;
    const lowerOffset = segmentOffsets[lower] ?? 0;
    const upperOffset = segmentOffsets[upper] ?? lowerOffset;
    const lowerWidth = segmentWidths[lower] ?? 0;
    const upperWidth = segmentWidths[upper] ?? lowerWidth;
    return {
      width: lowerWidth + (upperWidth - lowerWidth) * progress,
      transform: [
        { translateX: (lowerOffset + (upperOffset - lowerOffset) * progress) * direction },
      ],
    };
  });
  const { trackColor, selectedColor, selectedTextColor, mutedColor } = segmentedControlColors(
    colors,
    colorScheme,
    props.variant,
    Platform.OS,
  );
  const minHeight = props.size === "compact" ? 32 : Platform.OS === "android" ? 40 : 36;

  return (
    <View collapsable={false} className={props.className}>
      {/* Measure natural single-line widths off-flow so long labels borrow slack from short ones. */}
      <View
        key={optionsKey}
        aria-hidden
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        className="absolute flex-row opacity-0"
        style={{ width: 10_000 }}
      >
        {props.options.map((option, index) => (
          <View
            key={`${typeof option.value}:${option.value}`}
            className="px-2 py-1"
            onLayout={(event) => {
              const nextWidth = Math.ceil(event.nativeEvent.layout.width) + 2;
              setMeasured((current) => {
                const base = current.key === optionsKey ? current.widths : {};
                if (base[index] === nextWidth) return current;
                return { key: optionsKey, widths: { ...base, [index]: nextWidth } };
              });
            }}
          >
            <AppText className="font-chrome-bold text-chrome" numberOfLines={1}>
              {option.label}
            </AppText>
          </View>
        ))}
      </View>
      <View
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        className={cn("flex-row rounded-sm p-[3px]", wraps && "flex-wrap")}
        style={{
          minHeight,
          backgroundColor: trackColor,
        }}
      >
        {selectedIndex >= 0 && width > 0 && !wraps ? (
          <Animated.View
            pointerEvents="none"
            className="absolute bottom-[3px] start-[3px] top-[3px] rounded-xs"
            style={[
              {
                backgroundColor: selectedColor,
              },
              selectionStyle,
            ]}
          />
        ) : null}
        {props.options.map((option, index) => {
          const selected = option.value === props.selected;
          const segmentWidth = segmentWidths[index];
          return (
            <Pressable
              key={`${typeof option.value}:${option.value}`}
              accessibilityRole={props.role ?? "button"}
              accessibilityLabel={option.accessibilityLabel ?? option.label}
              accessibilityState={{ selected }}
              onPress={() => props.onSelect(option.value)}
              // px-2 is SEGMENT_PADDING, which the width maths keeps unshrunk.
              className={cn(
                segmentWidth === undefined && !wraps && "flex-1",
                "items-center justify-center rounded-xs px-2 py-1",
                // A wrapped selected segment carries its own fill, which pressing mustn't dim.
                !(wraps && selected) && "active:opacity-70",
              )}
              style={{
                minHeight: minHeight - 6,
                ...(segmentWidth !== undefined ? { width: segmentWidth } : undefined),
                // A wrapped segment keeps its label's width and shares its row's slack; the
                // selection is drawn on it, since the sliding one moves along a single row.
                ...(wraps
                  ? {
                      flexGrow: 1,
                      flexShrink: 1,
                      minWidth: Math.min(measuredWidths?.[index] ?? 0, innerWidth),
                      maxWidth: innerWidth,
                      ...(selected ? { backgroundColor: selectedColor } : undefined),
                    }
                  : undefined),
              }}
            >
              <AppText
                className={cn(
                  "text-center text-chrome",
                  selected ? "font-chrome-bold" : "font-chrome-medium",
                )}
                style={{
                  color: selected ? selectedTextColor : mutedColor,
                }}
                // Squeezed segments shrink a long label rather than breaking it mid-word. A wrapped
                // segment already has its row, so a label wider than the track takes a second line
                // between words before it shrinks.
                numberOfLines={wraps ? 2 : 1}
                // Segment labels are words, not identifiers, so a long one is hyphenated on Android
                // rather than broken at any letter, although chrome text is not hyphenated.
                android_hyphenationFrequency={wraps ? "normal" : "none"}
                adjustsFontSizeToFit
                minimumFontScale={SEGMENT_MIN_FONT_SCALE}
              >
                {option.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
