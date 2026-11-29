import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import type { Problem } from "./problems";

/** A failed command: what failed and why, then the runtime's own words, never paraphrased away. */
export function ProblemNotice({ problem, testID }: { problem: Problem; testID?: string }) {
  return (
    <View style={styles.problem} testID={testID}>
      <Notice tone="bad" title={problem.title} detail={problem.detail} />
      <AppText
        variant="caption"
        tone="muted"
        mono
        selectable
        testID={testID ? `${testID}.raw` : undefined}
      >
        {problem.raw}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  problem: { gap: SPACE.xs },
});
