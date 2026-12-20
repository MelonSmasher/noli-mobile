import { View } from "react-native";

/**
 * The open thread's lit rule on its leading edge (Noli's design language), left or right in RTL.
 * Drawn as a view rather than an inset shadow, so it shows on every Android version the app
 * supports. Its ends stay square; the row clips them to its rounded corners.
 */
export function OpenRowRule(props: { readonly color: string }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        start: 0,
        width: 2,
        backgroundColor: props.color,
      }}
    />
  );
}
