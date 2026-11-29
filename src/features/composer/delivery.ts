import type { LiveState, ThreadSummary } from "@melonsmasher/noli-contracts";

/*
 * Send / steer / queue decisions of desktop `composer-queue.ts` and
 * `Composer.svelte`. Mobile defaults to steering a running turn; the
 * adjacent control (or ⌘/Ctrl+Enter on a hardware
 * keyboard) queues instead.
 */

export type FollowUpBehavior = "steer" | "queue";
export type ComposerDelivery = "prompt" | FollowUpBehavior;

export const DEFAULT_FOLLOW_UP: FollowUpBehavior = "steer";

/** Desktop `resolveDelivery`: what Send does now; `flipped` is the other choice. */
export function resolveDelivery(
  running: boolean,
  preference: FollowUpBehavior,
  flipped: boolean,
  canSteer: boolean,
): ComposerDelivery {
  if (!running) return "prompt";
  const action = flipped ? (preference === "steer" ? "queue" : "steer") : preference;
  return action === "steer" && !canSteer ? "queue" : action;
}

/**
 * Desktop `store.openRunning`: the live process is mid-turn. A settling thread
 * (turn done, background work pending) is not; new input is a normal prompt.
 */
export function threadRunning(thread: ThreadSummary | null, live: LiveState | null): boolean {
  const activity = thread?.activity;
  return (
    live?.process === "live" &&
    (activity === "needs_input" ||
      activity === "waiting" ||
      activity === "running" ||
      live.session?.activity === "running" ||
      live.session?.activity === "compacting")
  );
}

/** Desktop `store.can`: controls act on the live, current conversation of a connected machine. */
export function canThread(
  capability: string,
  thread: ThreadSummary | null,
  live: LiveState | null,
  online: boolean,
): boolean {
  if (!online || !thread || thread.state === "archived" || !live) return false;
  return (live.capabilities as readonly string[]).includes(capability);
}

export interface ComposerMode {
  readonly running: boolean;
  readonly editing: boolean;
  readonly sending: boolean;
  readonly empty: boolean;
  /** The server queue is held and nothing is typed. */
  readonly held: boolean;
  readonly delivery: ComposerDelivery;
}

/** Stop replaces Send while a turn runs and the composer is empty. */
export function showsStop(mode: ComposerMode): boolean {
  return !mode.editing && mode.running && !mode.sending && mode.empty;
}

/** Send resumes a held queue when nothing is typed and no turn runs. */
export function showsResume(mode: ComposerMode): boolean {
  return !mode.editing && !mode.running && mode.held && mode.empty;
}

/** Desktop `sendLabel`. */
export function sendLabel(mode: ComposerMode): string {
  if (mode.sending) return "Sending…";
  if (mode.editing) return "Save queued message";
  if (showsResume(mode)) return "Resume queue";
  if (!mode.running) return "Send message";
  return mode.delivery === "steer" ? "Steer the running turn" : "Queue for after this turn";
}

/** Desktop placeholder strings, by mode (input-dock prompts come first). */
export function composerPlaceholder(
  mode: Pick<ComposerMode, "editing" | "running" | "delivery">,
  prompt: { kind: string; custom?: boolean; placeholder?: string | null } | null,
): string {
  if (prompt?.kind === "select" && prompt.custom)
    return "Type your own answer, or leave blank to use the selected option";
  if (prompt?.kind === "text") return prompt.placeholder ?? "Type your answer";
  if (prompt?.kind === "editor") return "Write your answer";
  if (mode.editing) return "Edit queued message…";
  if (mode.running)
    return mode.delivery === "steer" ? "Steer the running turn…" : "Queue for after this turn…";
  return "Ask for changes, explore an idea, or attach images…";
}

/** A child conversation's placeholder (desktop `ChildComposer`). */
export function childPlaceholder(
  name: string,
  parked: boolean,
  delivery: "steer" | "follow_up",
): string {
  if (parked) return `Message ${name} to start a new turn…`;
  return delivery === "follow_up" ? `Follow up with ${name}…` : `Steer ${name}…`;
}
