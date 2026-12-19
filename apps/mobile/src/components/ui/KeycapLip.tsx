import { View } from "react-native";

import { KEYCAP_LIP } from "../../lib/designLanguage";

/**
 * A keycap's lip: a darker 2px edge inside the bottom of the key, gone while it is pressed. Drawn
 * as a view rather than an inset shadow, so it shows on every Android version the app supports.
 */
export function KeycapLip(props: { readonly hidden?: boolean }) {
  if (props.hidden) return null;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: KEYCAP_LIP.height,
        backgroundColor: `rgba(0, 0, 0, ${KEYCAP_LIP.shadeAlpha})`,
      }}
    />
  );
}
