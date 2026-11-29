/**
 * The terminal's key bar and the bytes keys send. Arrows and Home/End
 * follow the terminal's DECCKM mode
 * (application cursor keys: SS3 forms), as xterm encodes them; Ctrl and Alt
 * are one-shot modifiers for the next key or typed character.
 */

export type Modifier = "ctrl" | "alt";

export type KeyName =
  "escape" | "tab" | "up" | "down" | "right" | "left" | "home" | "end" | "pageUp" | "pageDown";

export type KeyBarAction =
  | {
      readonly kind: "key";
      readonly key: KeyName;
      readonly label: string;
      readonly accessibilityLabel: string;
    }
  | { readonly kind: "text"; readonly text: string; readonly accessibilityLabel: string }
  | {
      readonly kind: "modifier";
      readonly modifier: Modifier;
      readonly label: string;
      readonly accessibilityLabel: string;
    }
  | { readonly kind: "paste"; readonly label: string; readonly accessibilityLabel: string }
  | { readonly kind: "interrupt"; readonly label: string; readonly accessibilityLabel: string };

/** The sticky bar above the keyboard, in order. */
export const KEY_BAR: readonly KeyBarAction[] = [
  { kind: "key", key: "escape", label: "esc", accessibilityLabel: "Escape" },
  { kind: "modifier", modifier: "ctrl", label: "ctrl", accessibilityLabel: "Control" },
  { kind: "modifier", modifier: "alt", label: "alt", accessibilityLabel: "Alt" },
  { kind: "key", key: "tab", label: "tab", accessibilityLabel: "Tab" },
  { kind: "interrupt", label: "^C", accessibilityLabel: "Interrupt" },
  { kind: "key", key: "up", label: "↑", accessibilityLabel: "Up arrow" },
  { kind: "key", key: "down", label: "↓", accessibilityLabel: "Down arrow" },
  { kind: "key", key: "left", label: "←", accessibilityLabel: "Left arrow" },
  { kind: "key", key: "right", label: "→", accessibilityLabel: "Right arrow" },
  { kind: "text", text: "|", accessibilityLabel: "Pipe" },
  { kind: "text", text: "~", accessibilityLabel: "Tilde" },
  { kind: "text", text: "/", accessibilityLabel: "Slash" },
  { kind: "text", text: "-", accessibilityLabel: "Dash" },
  { kind: "text", text: "_", accessibilityLabel: "Underscore" },
  { kind: "text", text: ":", accessibilityLabel: "Colon" },
  { kind: "key", key: "home", label: "home", accessibilityLabel: "Home" },
  { kind: "key", key: "end", label: "end", accessibilityLabel: "End" },
  { kind: "key", key: "pageUp", label: "pgup", accessibilityLabel: "Page up" },
  { kind: "key", key: "pageDown", label: "pgdn", accessibilityLabel: "Page down" },
  { kind: "paste", label: "paste", accessibilityLabel: "Paste" },
];

const CURSOR_FINAL: Readonly<Record<string, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
  home: "H",
  end: "F",
};

/** The bytes a key sends; `applicationCursor` is the terminal's DECCKM mode. */
export function keySequence(key: KeyName, applicationCursor: boolean): string {
  switch (key) {
    case "escape":
      return "\x1b";
    case "tab":
      return "\t";
    case "pageUp":
      return "\x1b[5~";
    case "pageDown":
      return "\x1b[6~";
    default:
      return `${applicationCursor ? "\x1bO" : "\x1b["}${CURSOR_FINAL[key]}`;
  }
}

/**
 * Ctrl applied to typed text: the control character of its first character
 * (`& 0x1f` for letters and @[\]^_, `?` → DEL), the rest unchanged. Text it
 * has no control character for is sent as typed.
 */
export function withCtrl(text: string): string {
  const first = text[0];
  if (first === undefined) return text;
  const code = first.toUpperCase().charCodeAt(0);
  if (code === 0x3f) return `\x7f${text.slice(1)}`;
  if (code >= 0x40 && code <= 0x5f) return `${String.fromCharCode(code & 0x1f)}${text.slice(1)}`;
  if (first === " ") return `\x00${text.slice(1)}`;
  return text;
}

/** Applies a pending one-shot modifier to typed text or a key's sequence. Alt is an ESC prefix. */
export function applyModifier(data: string, modifier: Modifier | null): string {
  if (modifier === "ctrl") return withCtrl(data);
  if (modifier === "alt") return `\x1b${data}`;
  return data;
}

/** ETX: Ctrl+C from the keyboard or the bar, which the controller turns into `terminal.interrupt`. */
export const INTERRUPT = "\x03";

/**
 * A key with a one-shot modifier, as xterm encodes it: cursor keys and
 * Home/End as `CSI 1 ; <m> <final>` (5 Ctrl, 3 Alt), PgUp/PgDn as
 * `CSI <n> ; <m> ~`, Escape and Tab with Alt as an ESC prefix; Ctrl does
 * nothing more to Escape and Tab.
 */
export function modifiedKey(
  key: KeyName,
  modifier: Modifier | null,
  applicationCursor: boolean,
): string {
  if (modifier === null) return keySequence(key, applicationCursor);
  const code = modifier === "ctrl" ? 5 : 3;
  const final = CURSOR_FINAL[key];
  if (final !== undefined) return `\x1b[1;${code}${final}`;
  if (key === "pageUp") return `\x1b[5;${code}~`;
  if (key === "pageDown") return `\x1b[6;${code}~`;
  return modifier === "alt"
    ? `\x1b${keySequence(key, applicationCursor)}`
    : keySequence(key, applicationCursor);
}
