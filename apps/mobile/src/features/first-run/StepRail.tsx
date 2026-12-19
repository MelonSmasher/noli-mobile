import { useGT } from "gt-react-native";
import { Fragment } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { FIRST_RUN_STEPS, type FirstRunStep } from "./firstRunSteps";

export function useStepLabels(): Readonly<Record<FirstRunStep, string>> {
  const gt = useGT();
  return {
    welcome: gt`Welcome`,
    mesh: gt`Join Noli Mesh`,
    pick: gt`Pick a machine`,
    compare: gt`Compare emoji`,
    approve: gt`Approve on the machine`,
    confirm: gt`Confirm`,
  };
}

/**
 * The first run's progress, drawn as the desktop's step rail (FirstRunSteps.tsx): numbered square
 * keys joined by a rule, the current one lit, the ones behind it ticked. The desktop names only the
 * current step below its `sm` width; a phone names it in the heading under the rail instead, so
 * the rail fits the narrowest screen at any text size.
 */
export function StepRail(props: { readonly index: number }) {
  const gt = useGT();
  const labels = useStepLabels();
  const current = FIRST_RUN_STEPS[props.index];
  return (
    <View
      accessible
      // Read as one line by screen readers, but no stop for a hardware keyboard's focus.
      focusable={false}
      accessibilityRole="text"
      accessibilityLabel={
        current
          ? gt`Setup progress: step ${{ step: props.index + 1 }} of ${{ total: FIRST_RUN_STEPS.length }}, ${{ label: labels[current] }}`
          : gt`Setup progress: done`
      }
      className="flex-row items-center gap-1.5"
    >
      {FIRST_RUN_STEPS.map((step, i) => (
        <Fragment key={step}>
          {i > 0 ? <View className="h-px flex-1 bg-border" /> : null}
          <View
            className={cn(
              "size-6 items-center justify-center rounded-sm border",
              i === props.index
                ? "border-primary bg-primary"
                : i < props.index
                  ? "border-success"
                  : "border-border",
            )}
          >
            <Text
              className={cn(
                "font-chrome-medium text-chrome-xs",
                i === props.index
                  ? "text-primary-foreground"
                  : i < props.index
                    ? "text-success"
                    : "text-foreground-muted",
              )}
            >
              {i < props.index ? "✓" : String(i + 1)}
            </Text>
          </View>
        </Fragment>
      ))}
    </View>
  );
}
