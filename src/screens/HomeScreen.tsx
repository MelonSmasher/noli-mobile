import { useNavigation } from "@react-navigation/native";
import { useCallback, useRef, useState } from "react";
import {
  Platform,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useServers } from "../data";
import { FAB_EXPANDED, updateFabScroll } from "../features/inbox/fab-scroll";
import { homeControls } from "../features/inbox/home-controls";
import {
  bottomChromeClearance,
  HomeBottomBar,
  NewThreadFab,
} from "../features/inbox/HomeBottomBar";
import { InboxScreen } from "../features/inbox/InboxScreen";
import { RadioHeaderButton } from "../features/radio/RadioHeaderButton";
import { SharesBanner } from "../features/sharing/context";
import { ForgeApprovalsBanner } from "../features/tasks/ForgeApprovalsBanner";
import { IconButton } from "../ui/IconButton";
import { TOUCH_TARGET } from "../ui/metrics";

/**
 * The cross-machine inbox (src/features/inbox): Active,
 * Snoozed (n) and Settled (n) across every paired machine, with pull to
 * refresh. Until a machine is paired it says so. The forge-approval banner
 * heads the list, which insets itself below the
 * (transparent on iOS 26+) header.
 *
 * The bottom follows T3 per platform: on iOS a floating bar
 * with the filter menu, the search field and New thread, always there as
 * T3's toolbar is; on Android the list's search toolbar at the top and a New
 * thread button at the bottom right that folds while scrolling down, shown
 * once a machine is paired (T3 `AndroidHomeFab`: with a connection).
 */
export function HomeScreen() {
  const servers = useServers();
  const insets = useSafeAreaInsets();
  const [barHeight, setBarHeight] = useState(TOUCH_TARGET);
  const [fabExpanded, setFabExpanded] = useState(true);
  const fabScroll = useRef(FAB_EXPANDED);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      fabScroll.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    if (next.expanded !== fabScroll.current.expanded) setFabExpanded(next.expanded);
    fabScroll.current = next;
  }, []);
  const paired = servers.length > 0;
  const platform = Platform.OS === "ios" ? "ios" : "android";
  return (
    <View
      style={styles.fill}
      // Any touch on Home cancels a pending ⌘F refocus (home-controls).
      onTouchStartCapture={homeControls.userInteracted}
      testID="home.route"
    >
      <InboxScreen
        banner={
          <>
            <SharesBanner />
            <ForgeApprovalsBanner />
          </>
        }
        bottomInset={bottomChromeClearance(platform, barHeight, insets.bottom)}
        onScroll={platform === "android" ? onScroll : undefined}
      />
      {platform === "ios" ? (
        <HomeBottomBar onHeight={setBarHeight} />
      ) : paired ? (
        <NewThreadFab expanded={fabExpanded} />
      ) : null}
    </View>
  );
}

/**
 * Header trailing items: the radio button while the radio is on (with its
 * waveform while live), Settings, and Metrics where New thread was before it
 * moved to the bottom. Metrics opens as the sheet's only
 * screen, with a close button. Search, filters and New thread are at the
 * bottom.
 */
export function HomeHeaderActions() {
  const navigation = useNavigation();
  return (
    <View style={styles.buttons} testID="home.actions">
      <RadioHeaderButton />
      <IconButton
        icon="settings"
        accessibilityLabel="Settings"
        onPress={() => navigation.navigate("Settings")}
        testID="home.settings"
      />
      <IconButton
        icon="metrics"
        accessibilityLabel="Metrics"
        onPress={() => navigation.navigate("Settings", { screen: "Metrics" })}
        testID="home.metrics"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  buttons: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
});
