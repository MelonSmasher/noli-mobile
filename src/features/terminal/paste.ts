/**
 * Clipboard text as terminal input: line breaks become CR
 * (a bare LF is Ctrl+J to a raw-mode program), and control characters other
 * than tab and line breaks become spaces, so a paste can't carry escape
 * sequences, a fake end-of-paste marker or a ^C. When the program enabled
 * bracketed paste (DEC 2004) the text is wrapped in its markers, so a shell
 * inserts it rather than running it line by line.
 *
 * The session splits input into 4 KiB frames of UTF-8 bytes, so a paste is
 * one input: accepted or refused whole (the 256 KiB queue), never split
 * mid-character or truncated.
 */

// The control characters a paste must not carry.
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

const BRACKET_START = "\x1b[200~";
const BRACKET_END = "\x1b[201~";

/** The session's local queue: larger input is refused, so a paste beyond it is refused up front. */
export const PASTE_LIMIT_BYTES = 256 * 1024;

export type PasteResult =
  | { readonly kind: "send"; readonly data: string; readonly bytes: Uint8Array }
  | { readonly kind: "empty" }
  | { readonly kind: "too_large"; readonly bytes: number };

export function encodePaste(text: string, bracketed: boolean): PasteResult {
  const cleaned = text.replace(/\r\n|\n/g, "\r").replace(UNSAFE, " ");
  if (cleaned === "") return { kind: "empty" };
  const data = bracketed ? `${BRACKET_START}${cleaned}${BRACKET_END}` : cleaned;
  const bytes = new TextEncoder().encode(data);
  if (bytes.length > PASTE_LIMIT_BYTES) return { kind: "too_large", bytes: bytes.length };
  return { kind: "send", data, bytes };
}
