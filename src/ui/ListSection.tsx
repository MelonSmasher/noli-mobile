import { Children, Fragment, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { AppText } from "./AppText";
import { CONTINUOUS_CORNERS, RADII, ROW, SPACE } from "./metrics";
import { makeStyles } from "./theme";

export interface ListSectionProps {
  readonly title?: string;
  /** Replaces the plain title, e.g. a collapsible SectionHeader. */
  readonly header?: ReactNode;
  readonly footer?: string;
  readonly children: ReactNode;
  readonly testID?: string;
}

/**
 * A grouped section: tonal fill instead of borders, 24 pt (iOS) / 28 dp
 * (Android) corners, 55 % separators inset to the row text.
 */
export function ListSection({ title, header, footer, children, testID }: ListSectionProps) {
  const styles = useStyles();
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <View style={styles.section} testID={testID}>
      {header ??
        (title ? (
          <AppText variant="footnote" tone="muted" weight="medium" style={styles.title}>
            {title}
          </AppText>
        ) : null)}
      {rows.length > 0 ? (
        <View style={styles.group}>
          {rows.map((row, index) => (
            <Fragment key={index}>
              {index > 0 ? <View style={styles.separator} /> : null}
              {row}
            </Fragment>
          ))}
        </View>
      ) : null}
      {footer ? (
        <AppText variant="footnote" tone="muted" style={styles.footer}>
          {footer}
        </AppText>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    section: { gap: SPACE.xs },
    title: { paddingHorizontal: Platform.OS === "android" ? SPACE.md : SPACE.xs },
    group: {
      overflow: "hidden",
      borderRadius: RADII.groupedSection,
      backgroundColor: colors.groupedSection,
      ...CONTINUOUS_CORNERS,
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      marginLeft: ROW.paddingHorizontal,
      backgroundColor: colors.separator,
    },
    footer: { paddingHorizontal: SPACE.md },
  }),
);
