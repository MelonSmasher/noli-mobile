import { useNavigation } from "@react-navigation/native";
import { createContext, use, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import type { QueueState, ShareQueue } from "./share-queue";

/** The app's share queue; absent in tests and screens that don't take shares. */
export const ShareQueueContext = createContext<ShareQueue | null>(null);

const EMPTY: QueueState = { kind: "idle", shares: [] };
const NONE = () => () => undefined;

export function useShareQueue(): ShareQueue | null {
  return use(ShareQueueContext);
}

/** The queue's shares as they change. */
export function useShares(): QueueState {
  const queue = useShareQueue();
  return useSyncExternalStore(queue?.subscribe ?? NONE, queue?.get ?? (() => EMPTY));
}

/** Home: shares waiting for a draft, until the user finishes or discards them. */
export function SharesBanner() {
  const navigation = useNavigation();
  const count = useShares().shares.length;
  if (count === 0) return null;
  return (
    <View style={styles.inset}>
      <Notice
        tone="info"
        title={
          count === 1 ? "A share is waiting for a draft" : `${count} shares are waiting for a draft`
        }
        detail="Choose the machine and thread it goes to. Nothing is sent until you send it."
        onPress={() => navigation.navigate("Share")}
        testID="home.shares"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: SPACE.md },
});
