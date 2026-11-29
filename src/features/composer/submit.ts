import { formatContextDelivery, noliCommand } from "@melonsmasher/noli-presentation/composer";

import type { ComposerDelivery } from "./delivery";
import type { ComposerPort, MutationOutcome } from "./port";
import { prepareThreadReferences } from "./references";

/*
 * One explicit send of the composer (desktop `Composer.send` + `store.send`).
 * There is no outbox: offline refuses before anything is journaled, and
 * a send that fails comes back as a recovered draft (`draft.recoveries`),
 * never resent on its own. The data layer moves the draft into the operation
 * journal at admission, so the composer clears while the outcome is open.
 */

export type SubmitResult =
  /** Nothing to send (empty), or the conversation changed underneath. */
  | { readonly kind: "none" }
  /** Refused before anything was sent; the draft is unchanged. */
  | { readonly kind: "refused"; readonly message: string }
  /** Accepted; `notice` reports live references sent as captured excerpts. */
  | { readonly kind: "sent"; readonly notice: string | null }
  /**
   * The server refused it. A message send is back as a recovery with this
   * reason; a local Noli command (`local`) has no recovery to show it.
   */
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly code: string;
      readonly local: boolean;
    }
  /** The result was lost; it settles through the operation journal. */
  | { readonly kind: "unresolved"; readonly message: string };

export interface SubmitInput {
  /** The draft's canonical source text (markdown with chips). */
  readonly source: string;
  readonly attachments: readonly number[];
  readonly delivery: ComposerDelivery;
  /** False once the composer moved to another conversation. */
  readonly current: () => boolean;
  /**
   * True while the draft still holds exactly what was submitted (its text and
   * attachments): edits typed during an async step are never sent or cleared.
   */
  readonly unchanged: () => boolean;
}

export const UNRESOLVED_MESSAGE =
  "The connection dropped before the machine confirmed this message. It is kept below; check the conversation before retrying.";

export const CHANGED_MESSAGE =
  "The draft changed while its references were prepared. Nothing was sent; send it again as it is now.";

/** A local Noli command (`/settle`, `/unsettle`, `/archive`) or an agent message. */
export async function submitDraft(port: ComposerPort, input: SubmitInput): Promise<SubmitResult> {
  if (!port.online)
    return {
      kind: "refused",
      message: `${port.machineLabel} is offline. Your draft is kept; send it once the machine reconnects.`,
    };
  const body = input.source.trim();
  if (!body && input.attachments.length === 0) return { kind: "none" };

  const local = noliCommand(body);
  if (local) {
    if (local.hasArguments || input.attachments.length > 0)
      return {
        kind: "refused",
        message: `/${local.name} takes no arguments or images. Your draft has been kept.`,
      };
    const outcome = await port.mutate({ command: local.command, thread_id: port.threadId });
    if (outcome.state === "succeeded") {
      if (input.current() && input.unchanged()) port.setText("");
      return { kind: "sent", notice: null };
    }
    return outcomeResult(outcome, true);
  }

  if (
    port.serverInfo?.agents.some((agent) => agent.id === "omp" && agent.state === "not_installed")
  )
    return {
      kind: "refused",
      message:
        "OMP is not installed on this machine. You can keep editing this draft, but agent messages cannot be sent.",
    };

  let prepared;
  try {
    prepared = await prepareThreadReferences(
      body,
      port.machineId,
      port.threadId,
      (machineId, command) => port.call(machineId, command),
      input.current,
    );
  } catch (error) {
    return { kind: "refused", message: error instanceof Error ? error.message : String(error) };
  }
  if (!input.current()) return { kind: "none" };
  // The data layer takes the draft as it is at admission: newer typing would be held as sent.
  if (!input.unchanged()) return { kind: "refused", message: CHANGED_MESSAGE };
  const delivered = formatContextDelivery(prepared.text);
  let outcome: MutationOutcome;
  try {
    outcome = await port.send({
      text: delivered,
      contextSource: delivered === prepared.text ? null : prepared.text,
      attachments: input.attachments,
      delivery: input.delivery,
    });
  } catch (error) {
    // Admission refused (offline, missing file): nothing was journaled.
    return { kind: "refused", message: error instanceof Error ? error.message : String(error) };
  }
  if (outcome.state !== "succeeded") return outcomeResult(outcome);
  return {
    kind: "sent",
    notice: prepared.capturedOnly.length
      ? `Live access unavailable—captured excerpt included: ${prepared.capturedOnly.join(", ")}`
      : null,
  };
}

export function outcomeResult(
  outcome: Exclude<MutationOutcome, { state: "succeeded" }>,
  local = false,
): SubmitResult {
  if (outcome.state === "failed")
    return {
      kind: "failed",
      message: outcome.error.message,
      code: `${outcome.error.class}/${outcome.error.code}`,
      local,
    };
  return { kind: "unresolved", message: UNRESOLVED_MESSAGE };
}
