import { useIsFocused, useNavigation } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";

import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { usePendingApprovals } from "./approvals-hooks";

/**
 * Home's forge-approval banner: shown only while forge
 * writes wait for approval on a paired machine; opens the queue. It heads
 * the inbox list, inset from the screen edges as the inbox's own notices.
 */
export function ForgeApprovalsBanner() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const pending = usePendingApprovals({ enabled: focused });
  if (!pending.length) return null;
  const count = pending.length;
  return (
    <View style={styles.inset}>
      <Notice
        tone="warn"
        title={
          count === 1
            ? "1 forge write is waiting for approval"
            : `${count} forge writes are waiting for approval`
        }
        detail="Review and approve or deny them."
        onPress={() => navigation.navigate("ForgeApprovals")}
        testID="home.forgeApprovals"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: SPACE.md },
});
