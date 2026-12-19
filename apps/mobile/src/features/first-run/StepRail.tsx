import { useGT } from "gt-react-native";
import { Fragment } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { FIRST_RUN_STEPS, railLit, type FirstRunStep } from "./firstRunSteps";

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
 * the rail fits the narrowest screen at any text size, and reads it out with the step's number.
 */
export function StepRail(props: { readonly index: number }) {
  const lit = railLit(props.index);
  const first = Math.min(...lit);
  return (
    <View
      // Decoration: the heading under it says the step and where it stands.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row items-center gap-1.5"
    >
      {FIRST_RUN_STEPS.map((step, i) => (
        <Fragment key={step}>
          {i > 0 ? <View className="h-px flex-1 bg-border" /> : null}
          <View
            className={cn(
              "size-6 items-center justify-center rounded-sm border",
              lit.includes(i) ? "border-primary bg-primary" : "border-border",
            )}
          >
            <Text
              // Decoration in a fixed key: the heading carries the step at any text size.
              allowFontScaling={false}
              className={cn(
                "font-chrome text-chrome-xs",
                lit.includes(i)
                  ? "text-primary-foreground"
                  : i < first
                    ? "text-success"
                    : "text-foreground-muted",
              )}
            >
              {i < first ? "✓" : String(i + 1)}
            </Text>
          </View>
        </Fragment>
      ))}
    </View>
  );
}
