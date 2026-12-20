/** A mode card's least width at text scale 1: its 56pt preview, padding and border, and a label. */
const MODE_CARD_MIN_WIDTH = 80;
export const MODE_CARD_GAP = 8;

/**
 * Four mode cards across when each gets its least width at the label's text scale (the app's text
 * size times the OS font scale), else two by two.
 */
export function modeCardColumns(rowWidth: number, textScale: number): 2 | 4 {
  const across = (rowWidth - 3 * MODE_CARD_GAP) / 4;
  return across >= MODE_CARD_MIN_WIDTH * Math.max(1, textScale) ? 4 : 2;
}
