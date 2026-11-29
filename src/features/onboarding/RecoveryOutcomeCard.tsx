import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { SPACE } from "../../ui/metrics";
import type { RecoveryOutcome } from "./outcomes";
import { ProblemNotice } from "./ProblemNotice";

function Lines({
  title,
  lines,
  testID,
}: {
  title: string;
  lines: readonly string[];
  testID: string;
}) {
  if (lines.length === 0) return null;
  return (
    <View style={styles.lines} testID={testID}>
      <AppText variant="footnote" weight="semibold">
        {title}
      </AppText>
      {lines.map((line) => (
        <AppText key={line} variant="footnote" tone="text2">
          {`• ${line}`}
        </AppText>
      ))}
    </View>
  );
}

/** What a forget or reset did: removed here, left alone, still to do elsewhere. */
export function RecoveryOutcomeCard({
  outcome,
  onDismiss,
  testID,
}: {
  outcome: RecoveryOutcome;
  onDismiss: () => void;
  testID: string;
}) {
  return (
    <Card testID={testID}>
      <View style={styles.body}>
        <AppText
          variant="headline"
          weight="bold"
          tone={outcome.tone}
          accessibilityRole="header"
          testID={`${testID}.title`}
        >
          {outcome.title}
        </AppText>
        <Lines title="Removed from this phone" lines={outcome.erased} testID={`${testID}.erased`} />
        <Lines title="Not touched" lines={outcome.kept} testID={`${testID}.kept`} />
        <Lines title="Still to do" lines={outcome.next} testID={`${testID}.next`} />
        {outcome.problems.map((problem) => (
          <ProblemNotice key={problem.raw} problem={problem} />
        ))}
        <View style={styles.actions}>
          <Button label="Done" tone="neutral" onPress={onDismiss} testID={`${testID}.done`} />
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { gap: SPACE.sm },
  lines: { gap: SPACE.xxs },
  actions: { flexDirection: "row" },
});
