import { LegendList, type ViewToken } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { useLayoutEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { TYPE_SCALE } from "../../ui/typography";
import { BrailleSpinner } from "../Braille";
import { ViewabilityStore, ViewableRow } from "../clock/visibility";
import { NoliIcon } from "../NoliIcon";
import { NoliMark } from "../NoliLogo";
import { ThreadStatusGlyph } from "../ThreadStatusGlyph";
import { ClockMeter } from "./ClockMeter";

export const STRESS_ROWS = 100;
/** Every fifth row (20 of 100) carries a spinner, a glowing status and a working mark. */
export const STRESS_MOTIF_EVERY = 5;
const ROW_HEIGHT = 56;

const ROWS = Array.from({ length: STRESS_ROWS }, (_, index) => ({
  key: `row-${index}`,
  index,
  motifs: index % STRESS_MOTIF_EVERY === 0,
}));
type StressRow = (typeof ROWS)[number];

function MotifRow({ row, motifs }: { readonly row: StressRow; readonly motifs: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const animated = motifs && row.motifs;
  return (
    <View style={styles.row} testID={`brand.stress.${row.key}`}>
      {animated ? (
        <>
          <BrailleSpinner />
          <ThreadStatusGlyph activity="idle" unread attention={false} settled={false} />
          <NoliMark working height={24} />
        </>
      ) : (
        <>
          <View style={styles.placeholder} />
          <NoliIcon name="chat" size={20} color={colors.faint} />
          <View style={styles.placeholder} />
        </>
      )}
      <Text style={styles.label} numberOfLines={1}>
        {`Thread ${row.index + 1}${row.motifs ? " · live" : ""}`}
      </Text>
    </View>
  );
}

/**
 * The brand motifs' performance check: 100 rows, 20 of them with a
 * spinner, a status glow and a working logo, all on the one shared clock.
 * "Motifs off" draws the same layout without motifs as the baseline. Rows
 * scrolled off screen pause through LegendList viewability.
 */
export function BrandStressScreen() {
  const navigation = useNavigation();
  const styles = useStyles();
  const [motifs, setMotifs] = useState(true);
  const [store] = useState(() => new ViewabilityStore());

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: motifs }}
          hitSlop={12}
          onPress={() => setMotifs((on) => !on)}
          testID="brand.stress.toggle"
        >
          <Text style={styles.toggle}>{motifs ? "Motifs on" : "Motifs off"}</Text>
        </Pressable>
      ),
    });
  }, [navigation, motifs, styles.toggle]);

  return (
    <View style={styles.screen}>
      <ClockMeter />
      <LegendList
        data={ROWS}
        keyExtractor={(row) => row.key}
        estimatedItemSize={ROW_HEIGHT}
        recycleItems
        onViewableItemsChanged={({ viewableItems }: { viewableItems: ViewToken<StressRow>[] }) =>
          store.update(viewableItems.map((token) => token.key))
        }
        renderItem={({ item }) => (
          <ViewableRow store={store} rowKey={item.key}>
            <MotifRow row={item} motifs={motifs} />
          </ViewableRow>
        )}
        extraData={motifs}
        testID="brand.stress.list"
      />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1 },
    row: {
      height: ROW_HEIGHT,
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
      paddingHorizontal: SPACE.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.separator,
    },
    placeholder: { width: 24, height: 24 },
    label: {
      flex: 1,
      fontSize: TYPE_SCALE.body.fontSize,
      lineHeight: TYPE_SCALE.body.lineHeight,
      color: colors.text,
    },
    toggle: { fontSize: TYPE_SCALE.body.fontSize, color: colors.accentText },
  }),
);
