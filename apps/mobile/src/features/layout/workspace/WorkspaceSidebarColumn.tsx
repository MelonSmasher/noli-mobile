import { useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { StandaloneStack } from "../nested-stacks";
import { pageRoute } from "../route-options";
import { getCompactBrandHeaderOptions } from "./brand-header-options";
import { NATIVE_HEADER_TITLE_STYLE } from "../../../lib/fontFamilies";

/** The iOS sidebar column hosts its own stack so it gets a native bar with the brand title. */
export function WorkspaceSidebarColumn(props: {
  readonly width: number;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const options = {
    ...pageRoute(),
    ...getCompactBrandHeaderOptions(NATIVE_HEADER_TITLE_STYLE, m),
  };
  return (
    <View
      testID="thread-navigation-sidebar"
      className="flex-1 border-border bg-drawer"
      style={{ borderRightWidth: StyleSheet.hairlineWidth, width: props.width }}
    >
      <StandaloneStack surface="sidebar" options={options}>
        {props.children}
      </StandaloneStack>
    </View>
  );
}
