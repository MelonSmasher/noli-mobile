/**
 * A server journal position (`Cursor` in the contract, a u64) as canonical
 * decimal text. The mobile facade sends 64-bit integers as decimal strings;
 * values that pass through a JavaScript number are accepted only while they
 * are exact (safe integers), so a position is never rounded.
 */
export type StreamPosition = string & { readonly __brand: "StreamPosition" };

const U64_MAX = 18446744073709551615n;
const CANONICAL = /^(?:0|[1-9][0-9]{0,19})$/;

export class PositionError extends Error {
  override readonly name = "PositionError";
}

export function toPosition(value: number | string | bigint): StreamPosition {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new PositionError(`Position ${value} is not an exact unsigned integer.`);
    }
    text = String(value);
  } else if (typeof value === "bigint") {
    text = value.toString();
  } else {
    text = value;
  }
  if (!CANONICAL.test(text) || BigInt(text) > U64_MAX) {
    throw new PositionError(`Position ${JSON.stringify(text)} is not a canonical u64.`);
  }
  return text as StreamPosition;
}

export function comparePositions(a: StreamPosition, b: StreamPosition): number {
  // Canonical text: a longer number is larger; equal lengths compare as text.
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The later of two positions; `null` means none yet. */
export function laterPosition(
  current: StreamPosition | null,
  next: StreamPosition | null,
): StreamPosition | null {
  if (current === null) return next;
  if (next === null) return current;
  return comparePositions(next, current) > 0 ? next : current;
}

/** SQL check for a column holding a canonical u64 (see `toPosition`). */
export function positionCheck(column: string): string {
  return (
    `(${column} = '0' OR (${column} GLOB '[1-9]*' AND ${column} NOT GLOB '*[^0-9]*'` +
    ` AND length(${column}) <= 20))`
  );
}
