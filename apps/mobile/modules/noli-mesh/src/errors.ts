/**
 * Error codes the native module rejects with. The first group maps one to
 * one onto Mesh Core's `NOLI_MESH_E_*` codes (`noli_mesh.h`); the rest are
 * the module's own.
 */
export const MESH_ERROR_CODES = [
  "invalid_argument",
  "handle",
  "busy",
  "state",
  "not_paired",
  "unavailable",
  "unsupported",
  "storage",
  "internal",
  "key_locked",
  "key_unavailable",
  "state_unreadable",
  "reset_incomplete",
  // The paired machine refused this phone (revoked there): a dial, an exchange
  // or a forwarded connection. Terminal until it is paired again.
  "denied",
  // The linked library speaks another mobile_c_abi than the header it was built against.
  "abi_mismatch",
  // A command before start() opened the node.
  "not_started",
  // Too many concurrent nextStatus calls (the bound on pending waiters).
  "too_many_waiters",
  // The JavaScript runtime that asked went away (reload), or the app went to
  // the background while the call was in flight (its result is discarded). For
  // a session exchange, also: a newer session's answer was applied first, or a
  // denial, forget or reset came after it was asked. In the foreground, ask
  // again; in the background, wait for the foreground.
  "cancelled",
  // exchange(): the method and path are not on the native allowlist.
  "not_allowed",
  // exchange(): the machine's answer is malformed or the stream closed early.
  "protocol",
  // exchange(): the machine's answer is larger than the module accepts.
  "too_large",
  // setForwarding(true): no fresh session grant with `forwardedGuard: true`
  // from this machine since the app came to the foreground.
  "no_guard",
  // setForwarding(true): the app is in the background.
  "background",
  // bindListener(): no loopback port could be bound. setForwarding(true): the
  // listener is unbound (port 0); bind it again first.
  "bind_failed",
] as const;
export type MeshErrorCode = (typeof MESH_ERROR_CODES)[number];

export class MeshError extends Error {
  constructor(
    readonly code: MeshErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MeshError";
  }
}

/** Converts a native rejection into a MeshError; anything unrecognised is `internal`. */
export function toMeshError(error: unknown): MeshError {
  if (error instanceof MeshError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  const known = (MESH_ERROR_CODES as readonly string[]).includes(code);
  return new MeshError(known ? (code as MeshErrorCode) : "internal", message);
}

/** Runs a native call and turns its rejection into a MeshError. */
export async function meshCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toMeshError(error);
  }
}
