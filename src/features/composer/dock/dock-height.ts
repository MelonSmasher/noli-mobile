/** The docks above the editor take at most this share of the screen above the keyboard... */
export const DOCKS_SHARE = 0.4;
/** ...but always room for about two dock rows. */
export const DOCKS_MIN = 96;

/**
 * The tallest the stack of docks (errors, settling, queue, tasks, agent
 * question) may grow before it scrolls. Uncapped, an expanded settling list
 * pushed the editor and its Send bar off the screen and under the keyboard.
 */
export function docksMaxHeight(
  windowHeight: number,
  keyboardHeight: number,
  topInset: number,
): number {
  return Math.max(DOCKS_MIN, Math.round((windowHeight - keyboardHeight - topInset) * DOCKS_SHARE));
}
