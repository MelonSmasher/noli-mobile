import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { NoliDotMark } from "../../components/brand/NoliDotMark";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

/**
 * Step 1 of the first run: the mark, what the phone does, and the way in, or a quiet way past it
 * (the desktop's first run offers Skip). Kept to a readable width on a tablet.
 */
export function FirstRunWelcome(props: {
  readonly onStart: () => void;
  /** Set once a machine got paired from here after all: the way on instead of the way in. */
  readonly startLabel?: string;
  readonly onLater: () => void;
}) {
  const gt = useGT();
  return (
    <ScrollView
      className="flex-1"
      contentContainerClassName="w-full max-w-[560px] grow justify-between gap-8 self-center"
      showsVerticalScrollIndicator={false}
    >
      <View className="flex-1 items-center justify-center gap-6 pt-6">
        <NoliDotMark height={56} />
        <View className="items-center gap-3">
          <Text
            accessibilityRole="header"
            className="text-center text-3xl font-noli-semibold text-foreground"
          >
            {gt`Welcome to Noli`}
          </Text>
          <Text className="text-center text-base text-foreground-muted">
            {gt`Follow and steer the coding agents on your machines from this device. It reaches them over Noli Mesh, on your own tailnet.`}
          </Text>
        </View>
      </View>
      <View className="gap-2">
        <Button
          label={props.startLabel ?? gt`Get started`}
          tone="primary"
          fullWidth
          onPress={props.onStart}
        />
        {props.startLabel === undefined ? (
          <Button label={gt`Not now`} tone="text" fullWidth onPress={props.onLater} />
        ) : null}
      </View>
    </ScrollView>
  );
}
