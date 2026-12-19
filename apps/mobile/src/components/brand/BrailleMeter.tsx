import { BRAILLE_CELL } from "@noli/shared/brand/braille";
import { meterColumnX, meterLitColumns, meterMarkColumn } from "@noli/shared/brand/meter";
import Svg, { Circle, G, Rect } from "react-native-svg";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

/**
 * A braille meter (noli/docs/internals/11_design-language.md): cells edge to edge across `width`,
 * whose dots light column by column for `percent`, the rest unlit. `markPercent` swaps the column
 * it falls in for a tall tick. Any use shows one column and short of full leaves the last dark.
 */
export function BrailleMeter(props: {
  readonly width: number;
  readonly height: number;
  readonly percent: number;
  readonly color?: string;
  readonly markPercent?: number | null;
  readonly markColor?: string;
}) {
  const { themeVariables } = useAppearancePreferences();
  const cellWidth = (props.height * BRAILLE_CELL.width) / BRAILLE_CELL.height;
  const cells = Math.max(1, Math.floor(props.width / cellWidth));
  const columns = cells * 2;
  const lit = meterLitColumns(props.percent, columns);
  const mark =
    props.markPercent === null || props.markPercent === undefined
      ? null
      : meterMarkColumn(props.markPercent, columns);
  const litColor = props.color ?? themeVariables["--color-instrument-lit"];
  const unlitColor = themeVariables["--color-instrument-unlit"];
  const column = (index: number) =>
    BRAILLE_CELL.rows.map((cy) => (
      <Circle key={`${index}:${cy}`} cx={meterColumnX(index)} cy={cy} r={BRAILLE_CELL.radius} />
    ));
  const indices = Array.from({ length: columns }, (_, index) => index).filter(
    (index) => index !== mark,
  );
  return (
    <Svg
      width={cells * cellWidth}
      height={props.height}
      viewBox={`0 0 ${cells * BRAILLE_CELL.width} ${BRAILLE_CELL.height}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <G fill={litColor}>{indices.filter((index) => index < lit).flatMap(column)}</G>
      <G fill={unlitColor}>{indices.filter((index) => index >= lit).flatMap(column)}</G>
      {mark === null ? null : (
        // The desktop meter's tick (apps/web/src/components/motion/BrailleMeter.tsx).
        <Rect
          x={meterColumnX(mark) - 0.75}
          y={0.5}
          width={1.5}
          height={BRAILLE_CELL.height - 1}
          fill={props.markColor ?? themeVariables["--color-foreground"]}
          fillOpacity={0.75}
        />
      )}
    </Svg>
  );
}
