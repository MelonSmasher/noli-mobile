/**
 * A squeezed segment's label shrinks to no less than this share of its size. Best effort: a lone
 * segment, or a label too long for two lines of a whole row, can still shrink below it on Android.
 */
export const SEGMENT_MIN_FONT_SCALE = 0.6;

/**
 * Horizontal padding inside a segment, which does not shrink with its label. Keep it equal to the
 * segments' `px-2` in SegmentedControl.shared.tsx.
 */
export const SEGMENT_PADDING = 16;

/**
 * Splits the track among the segments. Equal shares when every label fits one; otherwise each
 * label keeps its natural width plus an equal share of the slack. When they overflow, every label's
 * text shrinks by the same factor and the padding stays, so no label shrinks more than
 * {@link segmentsWrap} allows. Measured widths include the padding.
 */
export function computeSegmentWidths(
  innerWidth: number,
  optionCount: number,
  measuredWidths: ReadonlyArray<number> | null,
): number[] {
  if (optionCount === 0 || innerWidth <= 0) return [];
  const equalWidth = innerWidth / optionCount;
  if (!measuredWidths || measuredWidths.length !== optionCount) {
    return Array.from({ length: optionCount }, () => equalWidth);
  }
  const widest = Math.max(...measuredWidths);
  if (widest <= equalWidth) {
    return Array.from({ length: optionCount }, () => equalWidth);
  }
  const totalNatural = measuredWidths.reduce((sum, width) => sum + width, 0);
  if (totalNatural <= 0) {
    return Array.from({ length: optionCount }, () => equalWidth);
  }
  if (totalNatural <= innerWidth) {
    const slack = (innerWidth - totalNatural) / optionCount;
    return measuredWidths.map((width) => width + slack);
  }
  const padding = SEGMENT_PADDING * optionCount;
  const naturalText = totalNatural - padding;
  const textScale = naturalText > 0 ? Math.max(0, innerWidth - padding) / naturalText : 0;
  if (textScale <= 0) return measuredWidths.map((width) => (width / totalNatural) * innerWidth);
  return measuredWidths.map((width) => SEGMENT_PADDING + (width - SEGMENT_PADDING) * textScale);
}

/**
 * Whether the segments must wrap onto more rows: one row would shrink their labels below
 * {@link SEGMENT_MIN_FONT_SCALE}. Android sets no floor of its own, so a long translation or a
 * large text size would otherwise shrink to unreadable. Measured widths include the padding.
 */
export function segmentsWrap(
  innerWidth: number,
  measuredWidths: ReadonlyArray<number> | null,
): boolean {
  // A lone segment already has the row; there is nothing to wrap.
  if (!measuredWidths || measuredWidths.length <= 1 || innerWidth <= 0) return false;
  const padding = SEGMENT_PADDING * measuredWidths.length;
  const naturalText = measuredWidths.reduce((sum, width) => sum + width, 0) - padding;
  if (naturalText <= 0) return false;
  return innerWidth - padding < naturalText * SEGMENT_MIN_FONT_SCALE;
}
