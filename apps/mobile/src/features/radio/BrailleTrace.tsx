import { BRAILLE_CELL } from "@noli/shared/brand/braille";
import { memo } from "react";
import { Path, Svg } from "react-native-svg";

import { traceDotsPath } from "./trace";
import { TRACE_LAYER_OPACITY } from "./waveform";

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
            // oxlint-disable-next-line react/no-array-index-key -- layers are fixed slots, oldest to newest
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
