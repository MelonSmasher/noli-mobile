import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { AppText, type TextTone } from "./AppText";
import { Icon } from "./Icon";
import { useWindowLayout } from "./layout";
import { ROW, TOUCH_TARGET } from "./metrics";
import { useTheme } from "./theme";
import { Touchable } from "./Touchable";

export interface ListRowContentProps {
  /** Leading icon or mark, laid out in a 24 pt slot. */
  readonly leading?: ReactNode;
  readonly label: string;
  readonly labelTone?: TextTone;
  readonly description?: string;
  /** Trailing value; moves under the label at accessibility text sizes and when mono. */
  readonly detail?: string;
  readonly detailMono?: boolean;
  readonly disabled?: boolean;
  /** testID of the detail text, so tests and flows read the value itself. */
  readonly detailTestID?: string;
}

/**
 * Shared row geometry (T3 `ListRowLayout`): min height 49, gutters 14, 10.5 pt
 * vertical padding. Controls own behaviour and accessibility.
 */
export function ListRowLayout({
  leading,
  label,
  labelTone = "text",
  description,
  detail,
  detailMono = false,
  disabled = false,
  detailTestID,
  accessory,
}: ListRowContentProps & { readonly accessory?: ReactNode }) {
  const { stackRowDetail } = useWindowLayout();
  // Mono values (hashes, paths) are shown whole under the label, never truncated.
  const stacked = stackRowDetail || detailMono;
  return (
    <View style={[styles.row, disabled && styles.disabled]}>
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.body}>
        <AppText tone={labelTone}>{label}</AppText>
        {description ? (
          <AppText variant="footnote" tone="muted">
            {description}
          </AppText>
        ) : null}
        {detail && stacked ? (
          <AppText
            variant="footnote"
            tone="muted"
            mono={detailMono}
            selectable
            testID={detailTestID}
          >
            {detail}
          </AppText>
        ) : null}
      </View>
      {detail && !stacked ? (
        <AppText
          variant="footnote"
          tone="muted"
          mono={detailMono}
          numberOfLines={1}
          ellipsizeMode="middle"
          selectable
          testID={detailTestID}
          style={styles.detail}
        >
          {detail}
        </AppText>
      ) : null}
      {accessory ? <View style={styles.accessory}>{accessory}</View> : null}
    </View>
  );
}

export interface ListRowProps extends ListRowContentProps {
  readonly onPress?: () => void;
  readonly accessory?: ReactNode;
  /**
   * Read as one element with this label, for rows whose text alone isn't
   * speakable (a file name such as `IMG_0001.HEIC`). Pressable rows already
   * read as one element.
   */
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

/** A row; pressable rows get a chevron and button semantics. */
export function ListRow({
  onPress,
  accessory,
  accessibilityLabel,
  testID,
  ...content
}: ListRowProps) {
  const { colors } = useTheme();
  if (!onPress) {
    return (
      <View
        testID={testID}
        {...(accessibilityLabel ? { accessible: true, accessibilityLabel } : {})}
      >
        <ListRowLayout {...content} accessory={accessory} />
      </View>
    );
  }
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? rowLabel(content)}
      accessibilityState={{ disabled: content.disabled === true }}
      disabled={content.disabled}
      onPress={onPress}
      testID={testID}
    >
      <ListRowLayout
        {...content}
        accessory={accessory ?? <Icon name="chevronRight" color={colors.muted} size={14} />}
      />
    </Touchable>
  );
}

function rowLabel({ label, detail, description }: ListRowContentProps): string {
  return [label, detail, description].filter(Boolean).join(", ");
}

const styles = StyleSheet.create({
  row: {
    minHeight: Math.max(ROW.minHeight, TOUCH_TARGET),
    flexDirection: "row",
    alignItems: "center",
    gap: ROW.gap,
    paddingHorizontal: ROW.paddingHorizontal,
    paddingVertical: ROW.paddingVertical,
  },
  disabled: { opacity: 0.45 },
  leading: { width: 24, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, minWidth: 0, gap: 2 },
  detail: { maxWidth: "45%", flexShrink: 1, textAlign: "right" },
  // Centres any accessory in the row: React Native's iOS Switch sets
  // `alignSelf: "flex-start"` on itself, which overrides the row's centring
  // and pins the switch to the row's top edge. Inside this
  // box it starts at the box's top, and the box is centred.
  accessory: { flexShrink: 0 },
});
