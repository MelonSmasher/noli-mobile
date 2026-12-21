import { DOT_MARK } from "@noli/shared/brand/dotMark";
import Svg, { Path } from "react-native-svg";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

const [MIN_X, MIN_Y, VIEW_WIDTH, VIEW_HEIGHT] = DOT_MARK.viewBox.split(" ").map(Number) as [
  number,
  number,
  number,
  number,
];

/**
 * Noli's mark as a dot matrix (`@noli/shared/brand/dotMark`), as the desktop's NoliDotMark draws
 * it: the body in the text colour and the two trail dots lit, the far one dimmer. Decoration only.
 */
export function NoliDotMark(props: { readonly height: number }) {
  const { themeVariables } = useAppearancePreferences();
  const lit = themeVariables["--color-instrument-lit"];
  return (
    <Svg
      width={(props.height * VIEW_WIDTH) / VIEW_HEIGHT}
      height={props.height}
      viewBox={`${MIN_X} ${MIN_Y} ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path fill={lit} fillOpacity={0.55} d={DOT_MARK.far} />
      <Path fill={lit} d={DOT_MARK.near} />
      <Path fill={themeVariables["--color-foreground"]} d={DOT_MARK.body} />
    </Svg>
  );
}
