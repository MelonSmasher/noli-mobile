import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { NoliDotMark } from "../../components/brand/NoliDotMark";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

/** Step 1 of the first run: the mark, what the phone does, and the way in. */
export function FirstRunWelcome(props: { readonly onStart: () => void }) {
  const gt = useGT();
  return (
    <ScrollView
      className="flex-1"
      contentContainerClassName="grow justify-between gap-8"
      showsVerticalScrollIndicator={false}
    >
      <View className="flex-1 items-center justify-center gap-6 pt-6">
        <NoliDotMark height={56} />
        <View className="items-center gap-3">
          <Text
            accessibilityRole="header"
            className="text-center text-3xl font-noli-bold text-foreground"
          >
            {gt`Welcome to Noli`}
          </Text>
          <Text className="text-center text-base text-foreground-muted">
            {gt`Follow and steer the coding agents on your machines from this phone. It reaches them over Noli Mesh, on your own tailnet.`}
          </Text>
        </View>
      </View>
      <Button label={gt`Get started`} tone="primary" fullWidth onPress={props.onStart} />
    </ScrollView>
  );
}
