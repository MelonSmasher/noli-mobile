import type { UiCommandResult } from "@melonsmasher/noli-contracts";

import { asServerError, failureSentence, isOffline } from "../../inbox/model/errors";

/** The result payload of a succeeded command, narrowed by its name. */
export function resultOf<C extends UiCommandResult["command"]>(
  result: UiCommandResult,
  command: C,
): Extract<UiCommandResult, { command: C }> | null {
  return result.command === command ? (result as Extract<UiCommandResult, { command: C }>) : null;
}

/**
 * One sentence for a rejected or thrown action on a machine: an offline
 * machine says so, a server error keeps the server's words
 * (`failureSentence`), anything else its message.
 */
export function describeFailure(action: string, machine: string, error: unknown): string {
  if (isOffline(error)) return `${action}: ${machine} is not connected.`;
  const server = asServerError(error);
  if (server) return failureSentence(action, machine, server);
  const detail = error instanceof Error ? error.message.trim() : String(error ?? "").trim();
  return detail ? `${action} failed on ${machine}: ${detail}` : `${action} failed on ${machine}.`;
}

/** An admitted command whose result was lost: Noli settles it later (operations journal). */
export function unresolvedSentence(action: string, machine: string): string {
  return `${action} on ${machine}: the result is unknown. Noli is checking it and lists it under pending operations.`;
}
