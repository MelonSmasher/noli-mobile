import { useNavigation } from "@react-navigation/native";

import { IconButton } from "../ui/IconButton";

/**
 * Closes the sheet a nested stack lives in (Settings, New thread).
 *
 * Use it as `headerRight: () => <SheetCloseButton />`, never
 * `headerRight: SheetCloseButton`: native-stack calls `headerRight` as a plain
 * function in its scene, outside the screen's navigation context, so the hook
 * would get the sheet route's navigation in the root stack, whose parent is
 * undefined, and the tap would do nothing.
 */
export function SheetCloseButton() {
  const navigation = useNavigation();
  return (
    <IconButton
      icon="close"
      accessibilityLabel="Close"
      onPress={() => navigation.getParent()?.goBack()}
      testID="sheet.close"
    />
  );
}
