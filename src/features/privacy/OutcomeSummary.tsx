import { Notice } from "../../ui/Notice";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import type { PrivacyOutcome } from "./outcomes";

/**
 * An action's outcome as lists: erased, not touched, failed, still to do.
 * Every list that has entries is shown; none is folded into another.
 */
export function OutcomeSummary({
  outcome,
  testID,
}: {
  readonly outcome: PrivacyOutcome;
  readonly testID?: string;
}) {
  const groups = [
    { title: "Erased on this phone", items: outcome.erased, key: "erased" },
    { title: "Not touched", items: outcome.untouched, key: "untouched" },
    { title: "Did not work", items: outcome.failed, key: "failed" },
    { title: "Still to do", items: outcome.next, key: "next" },
  ].filter((group) => group.items.length > 0);
  return (
    <>
      <Notice
        tone={outcome.tone === "done" ? "info" : outcome.tone === "partial" ? "warn" : "bad"}
        title={outcome.title}
        testID={testID ? `${testID}.title` : undefined}
      />
      {groups.map((group) => (
        <ListSection
          key={group.key}
          title={group.title}
          testID={testID ? `${testID}.${group.key}` : undefined}
        >
          {group.items.map((item) => (
            <ListRow
              key={item}
              label={item}
              labelTone={group.key === "failed" ? "bad" : undefined}
            />
          ))}
        </ListSection>
      ))}
    </>
  );
}
