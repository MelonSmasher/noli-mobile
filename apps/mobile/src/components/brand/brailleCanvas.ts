import { BRAILLE_CELL, ICON_DOT_RADIUS } from "@noli/shared/brand/braille";

/** The halo under a lit dot, in cell units. */
export const HALO_RADIUS = ICON_DOT_RADIUS * 1.9;

export interface BrailleCanvas {
  readonly width: number;
  readonly height: number;
  readonly viewBox: string;
  /** Gives back the room a halo's canvas adds, so the glyph's layout doesn't move. */
  readonly margin: number;
}

/**
 * The Svg for a cell `size` points tall. react-native-svg rounds its size down to whole points,
 * so a halo's canvas grows by whole points around the same box and scale the cell has without
 * one, and the halo reaches past the cell's edge without being clipped flat.
 */
export function brailleCanvas(size: number, halo: boolean): BrailleCanvas {
  const { width: cellWidth, height: cellHeight } = BRAILLE_CELL;
  const width = Math.trunc((size * cellWidth) / cellHeight);
  const height = Math.trunc(size);
  // A cell under two points has no box to scale a halo around.
  if (!halo || width === 0 || height === 0) {
    return { width, height, viewBox: `0 0 ${cellWidth} ${cellHeight}`, margin: 0 };
  }
  // The scale and centring `xMidYMid meet` gives the cell in its own box.
  const scale = Math.min(width / cellWidth, height / cellHeight);
  const left = (width - cellWidth * scale) / 2;
  const top = (height - cellHeight * scale) / 2;
  const { columns, rows } = BRAILLE_CELL;
  const edge = Math.min(columns[0], rows[0], cellWidth - columns[1], cellHeight - rows[3]);
  const reach = HALO_RADIUS - edge;
  // A quarter point more keeps the halo's anti-aliased rim off the canvas edge.
  const bleed = Math.ceil(reach * scale + 0.25);
  const canvasWidth = width + 2 * bleed;
  const canvasHeight = height + 2 * bleed;
  return {
    width: canvasWidth,
    height: canvasHeight,
    viewBox: `${-(left + bleed) / scale} ${-(top + bleed) / scale} ${canvasWidth / scale} ${canvasHeight / scale}`,
    margin: -bleed,
  };
}
