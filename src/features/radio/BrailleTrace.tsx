import { BRAILLE_CELL, brailleDots } from "@melonsmasher/noli-presentation/brand";
import { memo } from "react";
import { Path, Svg } from "react-native-svg";

import { TRACE_LAYER_OPACITY } from "./waveform";

/**
 * One SVG path of round dots for a grid of braille cells (`brailleTrace`
 * output: row-major, `columns` cells wide), on the brand's 10 × 18 cell
 * (no braille font).
 */
export function traceDotsPath(cells: readonly string[], columns: number): string {
  let path = "";
  cells.forEach((cell, index) => {
    const x = (index % columns) * BRAILLE_CELL.width;
    const y = Math.floor(index / columns) * BRAILLE_CELL.height;
    for (const { cx, cy, r } of brailleDots(cell)) {
      path += `M${x + cx - r} ${y + cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
  });
  return path;
}

export interface BrailleTraceProps {
  /** Cell layers, oldest first; the last is drawn at full opacity. */
  readonly layers: readonly (readonly string[])[];
  readonly columns: number;
  readonly rows: number;
  /** Height of one cell row in points. */
  readonly rowHeight: number;
  readonly color: string;
  readonly testID?: string;
}

/** The radio's braille oscilloscope: current trace over the previous two, fading. */
export const BrailleTrace = memo(function BrailleTrace({
  layers,
  columns,
  rows,
  rowHeight,
  color,
  testID,
}: BrailleTraceProps) {
  const width = columns * BRAILLE_CELL.width;
  const height = rows * BRAILLE_CELL.height;
  const opacities = TRACE_LAYER_OPACITY.slice(TRACE_LAYER_OPACITY.length - layers.length);
  return (
    <Svg
      width={(rowHeight * rows * width) / height}
      height={rowHeight * rows}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      testID={testID}
    >
      {layers.map((cells, index) =>
        cells.length ? (
          <Path
            key={index}
            d={traceDotsPath(cells, columns)}
            fill={color}
            opacity={opacities[index]}
          />
        ) : null,
      )}
    </Svg>
  );
});
