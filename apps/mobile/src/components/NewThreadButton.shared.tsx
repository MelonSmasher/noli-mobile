import { T, useGT } from "gt-react-native";
import { Pressable, type StyleProp, type ViewStyle } from "react-native";

import { cn } from "../lib/cn";
import { AppText } from "./ui/AppText";
import { SymbolView } from "./ui/AppSymbol";
import { useFloatingShadow } from "../lib/useFloatingShadow";

export function NewThreadButton(props: {
  readonly onPress: () => void;
  readonly extended?: boolean;
  readonly expanded?: boolean;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const floatingShadow = useFloatingShadow();
  return (
    <Pressable
      accessibilityLabel={gt`New thread`}
      accessibilityRole="button"
      onPress={props.onPress}
      className={cn(
        "items-center justify-center bg-primary active:opacity-70",
        props.extended
          ? "h-[56px] flex-row gap-[8px] rounded-2xl px-[16px]"
          : "size-[80px] rounded-2xl",
        props.className,
      )}
      style={[floatingShadow, props.style]}
    >
      <SymbolView
        name="square.and.pencil"
        size={props.extended ? 24 : 28}
        tintColorClassName="accent-primary-foreground"
        type="monochrome"
      />
      {props.extended && props.expanded !== false ? (
        <AppText className="font-chrome-medium text-chrome-lg text-primary-foreground">
          <T>New thread</T>
        </AppText>
      ) : null}
    </Pressable>
  );
}
