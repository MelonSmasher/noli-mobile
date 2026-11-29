/**
 * The composer's hardware-keyboard commands (desktop Composer.svelte `onkeydown`):
 * Return sends, ⌘Return (Ctrl+Enter on Android) sends the other way and
 * ⇧⌘Return (Ctrl+Shift+Enter) steers the first queued message. Shift+Return
 * and the software keyboard's Return stay newlines and are never commands.
 */
export const KEY_COMMANDS = ["submit", "submitAlternate", "steerQueued"] as const;

export type KeyCommand = (typeof KEY_COMMANDS)[number];

export function isKeyCommand(value: unknown): value is KeyCommand {
  return KEY_COMMANDS.some((command) => command === value);
}

export interface KeyCommandContext {
  /** Whether a turn is running. */
  readonly running: boolean;
  /** Whether the running turn accepts a steer. */
  readonly canSteer: boolean;
  /** The id of the first message in the server queue, if any. */
  readonly firstQueuedId: string | null;
}

/**
 * What a key command asks of the composer. `send.modifier` is the desktop's
 * held platform modifier: the composer resolves the delivery from it
 * (`resolveDelivery(running, followUpBehavior, modifier, canSteer)`).
 */
export type KeyCommandAction =
  | { readonly kind: "send"; readonly modifier: boolean }
  | { readonly kind: "steerQueued"; readonly id: string }
  | { readonly kind: "none" };

export function keyCommandAction(
  command: KeyCommand,
  context: KeyCommandContext,
): KeyCommandAction {
  switch (command) {
    case "submit":
      return { kind: "send", modifier: false };
    case "submitAlternate":
      return { kind: "send", modifier: true };
    case "steerQueued":
      return context.running && context.canSteer && context.firstQueuedId !== null
        ? { kind: "steerQueued", id: context.firstQueuedId }
        : { kind: "none" };
  }
}
