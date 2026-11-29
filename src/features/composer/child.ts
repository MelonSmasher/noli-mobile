import { formatContextDelivery } from "@melonsmasher/noli-presentation/composer";

import type { ComposerPort } from "./port";

/*
 * A child agent's composer (desktop `ChildComposer`, `subagents.svelte.ts`):
 * its own draft (`DraftKey.childId`), and delivery to that child only —
 * steer or follow up while it runs, a new turn once it is parked or idle.
 * Children have no server queue or native promotion, so the delivery choice
 * stays explicit.
 */

export type ChildDelivery = "steer" | "follow_up" | "turn";

/** What the sub-agent roster reports about the open child (supplied by the Agents feature). */
export interface ChildTarget {
  readonly agentId: string;
  readonly name: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly running: boolean;
  /** Parked or idle: a message starts a new turn. */
  readonly parked: boolean;
  /** Why the child cannot be controlled at all (terminated, unknown lifecycle, read-only). */
  readonly blocked: string | null;
  /** Why a delivery is unavailable (`agents.steer` / `agents.followUp` / `agents.turn` capability). */
  readonly unavailable: Readonly<Record<ChildDelivery, string | null>>;
  /** The agent definition a revived turn runs under. */
  readonly definition: string | null;
}

/** The delivery a send uses: a parked child always gets a turn. */
export function childDelivery(target: ChildTarget, chosen: "steer" | "follow_up"): ChildDelivery {
  return target.parked ? "turn" : chosen;
}

/** Why Send is unavailable, or `null` (desktop `sendReason`). */
export function childSendReason(
  target: ChildTarget,
  delivery: ChildDelivery,
  text: string,
): string | null {
  return (
    target.blocked ??
    target.unavailable[delivery] ??
    (text.trim() ? null : "Enter a message for this child.")
  );
}

/** Desktop send label for a child. */
export function childSendLabel(
  target: ChildTarget,
  delivery: ChildDelivery,
  sending: boolean,
): string {
  if (sending) return "Sending…";
  if (delivery === "turn") return "Run turn · revive child";
  return delivery === "follow_up" ? "Queue follow-up for child" : "Steer child";
}

export type ChildSendResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

/** Sends the draft to the child; the caller clears the draft on success. */
export async function sendToChild(
  port: ComposerPort,
  target: ChildTarget,
  delivery: ChildDelivery,
  source: string,
): Promise<ChildSendResult> {
  const reason = childSendReason(target, delivery, source);
  if (reason) return { ok: false, message: reason };
  if (!port.online)
    return { ok: false, message: `${port.machineLabel} is offline. Your draft is kept.` };
  let text: string;
  try {
    text = formatContextDelivery(source.trim());
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const base = { thread_id: port.threadId, agent_id: target.agentId, text };
  const outcome = await port.mutate(
    delivery === "turn"
      ? {
          command: "agents.turn",
          ...base,
          ...(target.definition ? { agent: target.definition } : {}),
        }
      : { command: delivery === "steer" ? "agents.steer" : "agents.follow_up", ...base },
  );
  if (outcome.state === "succeeded") return { ok: true };
  return {
    ok: false,
    message:
      outcome.state === "failed"
        ? outcome.error.message
        : "The machine did not confirm this message. Check the child's conversation before sending again.",
  };
}
