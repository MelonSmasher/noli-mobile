import type { ReactNode } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";

import { cn } from "../../lib/cn";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";

export interface ListRowContentProps {
  readonly icon?: AppSymbolName;
  /** Drawn in the icon column for marks a single symbol can't express. */
  readonly leading?: ReactNode;
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  /** Rich secondary content under the description, such as scores with emphasized values. */
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
}

export function ListRowLayout({
  icon,
  leading,
  label,
  description,
  detail,
  meta,
  disabled,
  accessory,
  tone = "default",
  onPressContent,
}: ListRowContentProps & {
  readonly accessory?: ReactNode;
  readonly tone?: "default" | "danger";
  /** Tapping the text does what the accessory does (a toggle's label); the accessory stays the control a screen reader meets. */
  readonly onPressContent?: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const stackDetail = fontScale >= 1.5;
  // A wide accessory (a menu pill) wraps under the text rather than squeezing it. A row with a
  // trailing detail keeps one line: the detail is bounded and ellipsized, and keeps its chevron.
  const wraps = !detail || stackDetail;
  const contentClassName = cn("flex-1 gap-1", wraps ? "min-w-[50%]" : "min-w-0");
  const content = (
    <>
      <AppText
        textRole="body"
        className={tone === "danger" ? "text-danger-foreground" : "text-foreground"}
      >
        {label}
      </AppText>
      {description ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          {description}
        </AppText>
      ) : null}
      {meta}
      {detail && stackDetail ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          {detail}
        </AppText>
      ) : null}
    </>
  );
  return (
    <View
      className={cn(
        "min-h-14 flex-row items-center gap-3 px-4 py-3",
        // Wrapped lines sit together in the middle of the row's minimum height, as one line did.
        wraps && "flex-wrap content-center",
        description && "min-h-18",
        disabled && "opacity-45",
      )}
    >
      {icon ? (
        <View className="size-6 items-center justify-center">
          <SymbolView
            name={icon}
            size={Platform.OS === "android" ? 24 : 22}
            tintColorClassName={tone === "danger" ? "accent-danger-foreground" : "accent-icon"}
            type="monochrome"
            weight="regular"
          />
        </View>
      ) : leading ? (
        <View className="size-6 items-center justify-center">{leading}</View>
      ) : null}
      {onPressContent ? (
        <Pressable
          accessible={false}
          // Android exposes a pressable view to TalkBack even when it is not accessible; its text still reads.
          importantForAccessibility="no"
          // Nor is it a second keyboard or D-pad stop beside the switch.
          focusable={false}
          disabled={disabled}
          onPress={onPressContent}
          className={contentClassName}
        >
          {content}
        </Pressable>
      ) : (
        <View className={contentClassName}>{content}</View>
      )}
      {detail && !stackDetail ? (
        <AppText
          textRole="footnote"
          className="max-w-[40%] shrink text-right text-foreground-muted"
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {detail}
        </AppText>
      ) : null}
      {/* One wrapper either way, so the accessory (an open menu) survives the row changing shape. */}
      {accessory ? (
        <View className={wraps ? "ml-auto max-w-full shrink" : undefined}>{accessory}</View>
      ) : null}
    </View>
  );
}
