import { useNavigation } from "@react-navigation/native";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../ui/AppText";
import { GlassCapsule } from "../../ui/GlassCapsule";
import { Icon } from "../../ui/Icon";
import { IconButton } from "../../ui/IconButton";
import { RADII, SPACE } from "../../ui/metrics";
import { SearchField } from "../../ui/SearchField";
import { makeStyles } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { HomeFilterButton } from "./FilterMenu";
import { homeControls, useHomeControls, useSearchFocusTarget } from "./home-controls";

/** Space between the bar and the bottom safe area, or the keyboard while it is up. */
const BAR_GAP = SPACE.xs;

/**
 * iOS Home's bottom bar (T3 `HomeHeader.tsx`: the iOS 26 Mail-style toolbar,
 * `createNativeMailSearchToolbarItem`): the filter menu on the left, the
 * search field in the middle and New thread (`square.and.pencil`) on the
 * right, each on glass, floating over the list above the home indicator.
 * T3 draws it natively through its react-native-screens fork; this one is
 * drawn here on the app's glass capsule (Liquid Glass on iOS 26, a blur
 * before). It rides the keyboard while the search field has it.
 * `onHeight` reports the bar's own height (without the safe area) so the
 * list can end clear of it.
 */
export function HomeBottomBar({ onHeight }: { readonly onHeight: (height: number) => void }) {
  const navigation = useNavigation();
  const { filters } = useHomeControls();
  const searchInput = useSearchFocusTarget();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardStickyView
      style={styles.overlay}
      offset={{ closed: 0, opened: insets.bottom }}
      pointerEvents="box-none"
      testID="home.bottomBar.keyboard"
    >
      <View
        style={[styles.bar, { paddingBottom: insets.bottom + BAR_GAP }]}
        pointerEvents="box-none"
        testID="home.bottomBar"
      >
        <View
          style={styles.row}
          onLayout={(event: LayoutChangeEvent) => onHeight(event.nativeEvent.layout.height)}
          pointerEvents="box-none"
          testID="home.bottomBar.row"
        >
          <GlassCapsule testID="home.bottomBar.filter">
            <HomeFilterButton />
          </GlassCapsule>
          <GlassCapsule style={styles.search} testID="home.bottomBar.search">
            <View style={styles.searchField}>
              <SearchField
                value={filters.search}
                onChangeText={(search) => homeControls.setFilters({ search })}
                placeholder="Search"
                accessibilityLabel="Search threads"
                filled={false}
                inputRef={searchInput.ref}
                onBlur={searchInput.onBlur}
                onSubmitEditing={homeControls.userInteracted}
                testID="home.search"
              />
            </View>
          </GlassCapsule>
          <GlassCapsule testID="home.bottomBar.compose">
            <IconButton
              icon="compose"
              accessibilityLabel="New thread"
              onPress={() => navigation.navigate("NewThread")}
              testID="home.compose"
            />
          </GlassCapsule>
        </View>
      </View>
    </KeyboardStickyView>
  );
}

/**
 * Android Home's floating New thread button (T3 `AndroidHomeFab` and
 * `NewThreadButton`, Material 3 extended FAB): bottom right, beside the
 * list's search toolbar. It folds to its icon while the list scrolls down and
 * unfolds scrolling up or at the top (fab-scroll.ts); the spoken label stays.
 */
export function NewThreadFab({ expanded }: { readonly expanded: boolean }) {
  const navigation = useNavigation();
  const fab = useFabStyles();
  const insets = useSafeAreaInsets();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel="New thread"
      onPress={() => navigation.navigate("NewThread")}
      style={[
        fab.fab,
        expanded ? fab.extended : fab.folded,
        // T3 AndroidHomeFab: max(inset, 16) + 16 above the bottom edge.
        { bottom: Math.max(insets.bottom, FAB_MARGIN) + FAB_MARGIN },
      ]}
      testID="home.compose"
    >
      <Icon name="compose" color={fab.label.color} size={24} />
      {expanded ? (
        <AppText variant="body" weight="semibold" tone="onAccent">
          New thread
        </AppText>
      ) : null}
    </Touchable>
  );
}

/** Height of Android's FAB. */
const FAB_SIZE = 56;
const FAB_MARGIN = 16;

/**
 * How far the list's content must end above the bottom of the screen to clear
 * the bottom chrome, past the last row: iOS, the bar row (`barHeight`, as
 * reported by `onHeight`) and its gap, inside the safe area the list already
 * insets itself by; Android, the FAB and its margins, safe area included.
 */
export function bottomChromeClearance(
  platform: "ios" | "android",
  barHeight: number,
  safeBottom: number,
): number {
  return platform === "ios"
    ? barHeight + BAR_GAP + SPACE.md
    : Math.max(safeBottom, FAB_MARGIN) + FAB_MARGIN + FAB_SIZE + SPACE.md;
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: { paddingHorizontal: SPACE.md },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  search: { flex: 1 },
  searchField: { flex: 1 },
});

const useFabStyles = makeStyles((colors) => ({
  ...StyleSheet.create({
    fab: {
      position: "absolute",
      // T3 `right-5` (1.25 rem); `end` mirrors it under right-to-left.
      end: SPACE.md + SPACE.xxs,
      height: FAB_SIZE,
      minWidth: FAB_SIZE,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: SPACE.xs,
      borderRadius: RADII.input + 2,
      backgroundColor: colors.accent,
      elevation: 3,
    },
    extended: { paddingHorizontal: SPACE.md + 2 },
    folded: { width: FAB_SIZE },
  }),
  label: { color: colors.onAccent },
}));
