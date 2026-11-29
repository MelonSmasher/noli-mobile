import { ClientError, MeshError } from "../../../../modules/noli-runtime";

/**
 * Server errors as the data layer hands them over (`UiErrorLike`, src/data),
 * and the sentences Noli shows for them. Structural here so the inbox model
 * stays testable without the data layer.
 */
export interface ServerError {
  readonly class: string;
  readonly code: string;
  readonly message: string;
}

/** `conflict/revision.stale`: the target changed since the row was read. */
export function isStale(error: ServerError): boolean {
  return error.class === "conflict" && error.code === "revision.stale";
}

/**
 * The machine is not connected: the data layer refuses before anything is
 * journaled (`ClientError` with `unavailable/machine.offline`).
 */
export function isOffline(error: unknown): boolean {
  return error instanceof ClientError && error.error.code === "machine.offline";
}

/**
 * A rejection or failed outcome as a server error: the facade's UiError
 * (thrown `ClientError`, or `UiErrorLike` from a failed outcome), or a
 * native mesh error by its code.
 */
export function asServerError(error: unknown): ServerError | null {
  if (error instanceof ClientError) return error.error;
  if (error instanceof MeshError)
    return { class: "internal", code: error.code, message: error.message };
  if (
    typeof error === "object" &&
    error !== null &&
    "class" in error &&
    "code" in error &&
    typeof error.class === "string" &&
    typeof error.code === "string"
  ) {
    const message = "message" in error && typeof error.message === "string" ? error.message : "";
    return { class: error.class, code: error.code, message };
  }
  return null;
}

/**
 * One sentence naming what failed and on which machine (desktop
 * `store.#fail`): a stale target says the change was not applied, an offline
 * or removed machine says so, anything else keeps the server's message.
 */
export function failureSentence(action: string, machine: string, error: ServerError): string {
  if (isStale(error)) {
    return `${action}: this thread changed on ${machine}. Showing the latest; your change wasn't applied.`;
  }
  if (error.code === "command.result_expired") {
    return `${action} finished on ${machine}, but its result is no longer available.`;
  }
  if (error.code === "machine.offline") return `${action}: ${machine} is not connected.`;
  if (error.code === "machine.removed") return `${action}: ${machine} was removed.`;
  const detail = error.message.trim();
  return detail
    ? `${action} failed on ${machine}: ${detail}`
    : `${action} failed on ${machine} (${error.class}/${error.code}).`;
}
